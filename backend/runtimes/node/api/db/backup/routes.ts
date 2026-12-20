import { Hono, type MiddlewareHandler } from "hono";
import { ndjsonResponse } from "../../../http/streamResponse.ts";
import { getRemoteAddress } from "../../../http/clientAddress.ts";
import type { ISqlStorage } from "../../../../../../shared/storage/src/sqlStorage.ts";
import type { JsonObject } from "../../../../../../shared/protocol/json.ts";
import type {
  BackupParams,
  BackupVendor,
  MaskedBackupParams,
} from "./params.ts";

export type { BackupParams, BackupVendor, MaskedBackupParams };

/** Raw vendor connection parameters straight off the JSON wire. JSON 와이어에서 받은 원시 벤더 연결 파라미터입니다. */
type RawBackupParams = JsonObject;

type BackupRequestBody = {
  vendor?: unknown;
  params?: unknown;
  mirroring?: unknown;
  snapshot?: unknown;
};

export type BackupConfig = {
  vendor: BackupVendor | null;
  enabled: boolean;
  poolMax: number;
  params: BackupParams;
  mirroring: { enabled: boolean };
  snapshot: { enabled: boolean; intervalMinutes: number };
};

export type BackupRuntime = {
  initialized: boolean;
  lastMirrorAt: string | null;
  lastMirrorError: string | null;
  lastSnapshotAt: string | null;
  lastSnapshotError: string | null;
  lastFullSyncAt: string | null;
  lastFullSyncError: string | null;
  inFlight: boolean;
};

/**
 * Storage handle the backup routes need.
 *
 * Every backend implements `ISqlStorage`, so the routes accept the contract
 * itself instead of a hand-written structural copy.
 * 백업 라우트가 필요로 하는 저장소 핸들입니다. 모든 백엔드가 `ISqlStorage`를
 * 구현하므로, 라우트는 손으로 만든 구조 타입 대신 계약 자체를 받습니다.
 */
export type BackupStorage = ISqlStorage;
export type BackupProgress = {
  stage: string;
  message?: string;
  percentage?: number;
  settingsCount?: number;
  charactersCount?: number;
  chatsCount?: number;
  messagesCount?: number;
  total?: number;
  success?: boolean;
};
export type BackupResult = {
  success?: boolean;
  skipped?: string;
  revision?: number;
  revisionId?: string;
  settingsCount?: number;
  charactersCount?: number;
  chatsCount?: number;
  messagesCount?: number;
};
type ConnectionTestResult = { success: boolean; error?: string };
type BackupConfigurationInput = {
  vendor: BackupVendor;
  params: BackupParams;
  mirroring: { enabled: boolean };
  snapshot: { enabled: boolean; intervalMinutes: unknown };
};
type AppliedBackupConfig = { backup: BackupConfig; storage: BackupStorage };

type BackupConfigResponse = {
  configured: boolean;
  enabled: boolean;
  vendor: BackupVendor | null;
  managedByEnvironment: false;
  mirroring: { enabled: boolean };
  snapshot: { enabled: boolean; intervalMinutes: number };
  params: MaskedBackupParams | null;
  primaryRevision: number | null;
  backupRevision: number | null;
  lag: number | null;
  backupInitialized: boolean;
  inFlight: boolean;
  lastMirrorAt: string | null;
  lastMirrorError: string | null;
  lastSnapshotAt: string | null;
  lastSnapshotError: string | null;
  lastFullSyncAt: string | null;
  lastFullSyncError: string | null;
};

export type BackupRouteDependencies = {
  limiter: MiddlewareHandler;
  requireAuth: MiddlewareHandler;
  isSecureConfigRequest: (request: Request, remoteAddress?: string) => boolean;
  getPrimaryStorage: () => BackupStorage;
  getBackupStorage: () => BackupStorage | null;
  setBackupStorage: (storage: BackupStorage | null) => void;
  getBackupConfig: () => BackupConfig;
  setBackupConfig: (config: BackupConfig) => void;
  runtime: BackupRuntime;
  savePath: string;
  maskPostgresConnectionString: (value: string) => string;
  supportedVendors: readonly BackupVendor[];
  testConnection: (
    vendor: BackupVendor,
    params: RawBackupParams,
  ) => Promise<ConnectionTestResult>;
  normalizeVendorParams: (
    vendor: BackupVendor,
    params: RawBackupParams,
  ) => BackupParams;
  isVendorConfigComplete: (
    vendor: BackupVendor,
    params: BackupParams,
  ) => boolean;
  applyBackupConfig: (
    savePath: string,
    config: BackupConfigurationInput,
  ) => AppliedBackupConfig | Promise<AppliedBackupConfig>;
  activateBackupStorage: (storage: BackupStorage) => Promise<void>;
  syncBackupSnapshotTimer: () => void;
  enqueueBackupWrite: <T>(
    task: () => Promise<T>,
    label: string,
  ) => Promise<T | null>;
  mirrorFullBackupToBackup: (
    onProgress?: (event: BackupProgress) => void,
  ) => Promise<BackupResult>;
  restoreBackupToMainDatabase: (
    onProgress?: (event: BackupProgress) => void,
  ) => Promise<BackupResult>;
  deactivateBackupStorage: () => Promise<void>;
  removeBackupConfig: (savePath: string) => void;
  StoragePayloadError: new (message: string) => Error;
};

function asRecord(value: unknown): RawBackupParams {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as RawBackupParams)
    : {};
}

function errorMessage(error: unknown, fallback: string): string {
  if (typeof error === "object" && error !== null && "message" in error) {
    const message: unknown = error.message;
    if (message) return String(message);
  }
  return fallback;
}

/** Register the backup database API while sharing the server's live backup state. */
export function registerBackupRoutes(
  app: Hono,
  deps: BackupRouteDependencies,
): void {
  const {
    limiter: authenticatedRouteLimiter,
    requireAuth,
    isSecureConfigRequest: isSecurePostgresConfigRequest,
    runtime: backupRuntime,
    savePath,
    maskPostgresConnectionString,
    supportedVendors: SUPPORTED_VENDORS,
    testConnection,
    normalizeVendorParams,
    isVendorConfigComplete,
    applyBackupConfig,
    activateBackupStorage,
    syncBackupSnapshotTimer,
    enqueueBackupWrite,
    mirrorFullBackupToBackup,
    restoreBackupToMainDatabase,
    deactivateBackupStorage,
    removeBackupConfig,
    StoragePayloadError,
  } = deps;

  function isSupportedVendor(value: unknown): value is BackupVendor {
    return (
      typeof value === "string" &&
      SUPPORTED_VENDORS.some(
        (vendor: BackupVendor): boolean => vendor === value,
      )
    );
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // 백업 데이터베이스 API
  // /api/db-backup:         백업 설정 + 실시간 상태(revision lag, 마지막 미러/스냅샷)
  // /api/db-backup/test:    전달된 백업 연결 파라미터로 연결 테스트
  // /api/db-backup POST:    백업 설정 적용 + 초기화 + 최초 전체 백업
  // /api/db-backup/resync:  수동 전체 백업 (메인 전체 → 백업 replaceAll)
  // /api/db-backup DELETE:  백업 설정 해제
  // ─────────────────────────────────────────────────────────────────────────────

  /**
   * @description vendor별 연결 파라미터 중 민감하지 않은 필드만 노출하는 마스킹 매퍼.
   * @description A vendor-specific masking mapper that exposes only non-sensitive connection fields.
   *
   * @description 비밀번호(password/walletPassword)는 값을 반환하지 않고
   * 존재 여부(`hasPassword`/`hasWalletPassword`)만 boolean으로 노출하며,
   * postgres의 connectionString은 `maskPostgresConnectionString`으로 마스킹한다.
   * @description Passwords (password/walletPassword) are never returned; only their
   * presence (`hasPassword`/`hasWalletPassword`) is exposed as booleans, and the
   * postgres connectionString is masked via `maskPostgresConnectionString`.
   *
   * @param vendor - 마스킹할 vendor. / Vendor to mask for.
   * @param params - 저장된 원본 연결 파라미터. / Stored raw connection parameters.
   * @returns API 응답에 포함할 마스킹된 파라미터. / Masked parameters safe for API responses.
   */
  function maskBackupParams(
    vendor: "postgres",
    params?: BackupParams,
  ): MaskedBackupParams.Postgres;
  function maskBackupParams(
    vendor: "oracle",
    params?: BackupParams,
  ): MaskedBackupParams.Oracle;
  function maskBackupParams(
    vendor: "azure",
    params?: BackupParams,
  ): MaskedBackupParams.Azure;
  function maskBackupParams(
    vendor: BackupVendor,
    params?: BackupParams,
  ): MaskedBackupParams;
  function maskBackupParams(
    vendor: BackupVendor,
    params: BackupParams = {},
  ): MaskedBackupParams {
    switch (vendor) {
      case "postgres":
        return {
          connectionString: maskPostgresConnectionString(
            params.connectionString || "",
          ),
          poolMax: params.poolMax || 10,
        };
      case "oracle":
        return {
          user: params.user || "",
          tnsAlias: params.tnsAlias || "",
          walletPath: params.walletPath || "",
          poolMax: params.poolMax || 10,
          hasPassword: Boolean(params.password),
          hasWalletPassword: Boolean(params.walletPassword),
        };
      case "azure":
        return {
          server: params.server || "",
          database: params.database || "",
          user: params.user || "",
          port: params.port || 1433,
          poolMax: params.poolMax || 10,
          hasPassword: Boolean(params.password),
        };
      default:
        throw new Error(
          `maskBackupParams: unsupported vendor: ${String(vendor)}`,
        );
    }
  }

  async function getBackupConfigResponse(): Promise<BackupConfigResponse> {
    const config: BackupConfig = deps.getBackupConfig();
    const storage: BackupStorage | null = deps.getBackupStorage();
    const configured: boolean = Boolean(config.vendor && config.enabled);
    const active: boolean = Boolean(storage?.isEnabled());
    let primaryRevision: number | null = null;
    let backupRevision: number | null = null;
    let backupInitialized: boolean = false;
    try {
      const primaryStorage: ReturnType<typeof deps.getPrimaryStorage> =
        deps.getPrimaryStorage();
      if (primaryStorage.isEnabled()) {
        const primaryState = await primaryStorage.getState();
        primaryRevision = primaryState.revision ?? null;
      }
    } catch {
      // Keep status available when the primary database is unavailable.
    }
    if (active && storage) {
      try {
        const backupState = await storage.getState();
        backupRevision = backupState.revision ?? null;
        backupInitialized = Boolean(backupState.initialized);
      } catch {
        // Keep status available when the backup database is unavailable.
      }
    }

    return {
      configured,
      enabled: active,
      vendor: configured ? config.vendor : null,
      managedByEnvironment: false,
      mirroring: {
        enabled: Boolean(config.mirroring?.enabled),
      },
      snapshot: {
        enabled: Boolean(config.snapshot?.enabled),
        intervalMinutes: config.snapshot?.intervalMinutes || 60,
      },
      params:
        configured && config.vendor
          ? maskBackupParams(config.vendor, config.params)
          : null,
      primaryRevision,
      backupRevision,
      lag:
        primaryRevision !== null && backupRevision !== null
          ? Math.max(0, primaryRevision - backupRevision)
          : null,
      backupInitialized,
      inFlight: backupRuntime.inFlight,
      lastMirrorAt: backupRuntime.lastMirrorAt,
      lastMirrorError: backupRuntime.lastMirrorError,
      lastSnapshotAt: backupRuntime.lastSnapshotAt,
      lastSnapshotError: backupRuntime.lastSnapshotError,
      lastFullSyncAt: backupRuntime.lastFullSyncAt,
      lastFullSyncError: backupRuntime.lastFullSyncError,
    };
  }

  const secure = (request: Request, remoteAddress?: string): boolean =>
    isSecurePostgresConfigRequest(request, remoteAddress);

  app.get("/api/db-backup", authenticatedRouteLimiter, requireAuth, async (c) =>
    c.json(await getBackupConfigResponse()),
  );

  app.post(
    "/api/db-backup/test",
    authenticatedRouteLimiter,
    requireAuth,
    async (c) => {
      if (!secure(c.req.raw, getRemoteAddress(c))) {
        return c.json(
          {
            error:
              "Backup database connection test requires HTTPS or a localhost connection",
            code: "secure_transport_required",
          },
          403,
        );
      }
      try {
        const body = asRecord(await c.req.json().catch(() => undefined));
        const vendor = body.vendor;
        const params = asRecord(body.params);
        if (!isSupportedVendor(vendor)) {
          return c.json(
            { success: false, error: `Unsupported vendor: ${vendor}` },
            400,
          );
        }
        return c.json(await testConnection(vendor, params));
      } catch (error) {
        return c.json({
          success: false,
          error: errorMessage(error, String(error)),
        });
      }
    },
  );

  app.post(
    "/api/db-backup",
    authenticatedRouteLimiter,
    requireAuth,
    async (c) => {
      if (!secure(c.req.raw, getRemoteAddress(c))) {
        return c.json(
          {
            error:
              "Backup database configuration changes require HTTPS or a localhost connection",
            code: "secure_transport_required",
          },
          403,
        );
      }
      try {
        const body: BackupRequestBody = asRecord(
          await c.req.json().catch(() => undefined),
        );
        const vendor = body.vendor;
        const params = asRecord(body.params);
        if (!isSupportedVendor(vendor)) {
          throw new StoragePayloadError(`Unsupported vendor: ${vendor}`);
        }
        const normalized = normalizeVendorParams(vendor, params);
        if (!isVendorConfigComplete(vendor, normalized)) {
          throw new StoragePayloadError(
            "Required backup connection parameters are missing",
          );
        }
        const mirroringInput = asRecord(body.mirroring);
        const snapshotInput = asRecord(body.snapshot);
        const mirroring = { enabled: mirroringInput.enabled === true };
        const snapshot = {
          enabled: snapshotInput.enabled === true,
          intervalMinutes: snapshotInput.intervalMinutes,
        };

        const previousStorage = deps.getBackupStorage();
        if (previousStorage && typeof previousStorage.close === "function") {
          try {
            await previousStorage.close();
          } catch {}
        }
        deps.setBackupStorage(null);
        backupRuntime.initialized = false;

        const applied = await applyBackupConfig(savePath, {
          vendor,
          params: normalized,
          mirroring,
          snapshot,
        });
        deps.setBackupConfig(applied.backup);
        await activateBackupStorage(applied.storage);
        console.log(
          `[db-backup] Backup storage configured (vendor: ${vendor}).`,
        );
        syncBackupSnapshotTimer();

        void enqueueBackupWrite(
          () =>
            mirrorFullBackupToBackup().then((result) => {
              backupRuntime.lastFullSyncAt = new Date().toISOString();
              backupRuntime.lastFullSyncError = null;
              return result;
            }),
          "full",
        ).catch(() => {});

        const response = await getBackupConfigResponse();
        return c.json({ success: true, ...response });
      } catch (error) {
        if (error instanceof StoragePayloadError) {
          return c.json(
            {
              error: error.message,
              code: "invalid_backup_configuration",
            },
            400,
          );
        }
        throw error;
      }
    },
  );

  async function streamFullBackupOperation(
    operation: (
      sendProgress: (event: BackupProgress) => Promise<void>,
    ) => Promise<JsonObject | null>,
    fallbackError: string,
    errorCode: string,
  ): Promise<Response> {
    return ndjsonResponse(async (emit) => {
      try {
        const result = await enqueueBackupWrite(
          () =>
            operation(async (event) => {
              await emit({ type: "progress", ...event });
            }),
          "full",
        );
        await emit({ type: "done", success: true, ...result });
      } catch (error) {
        await emit({
          type: "error",
          success: false,
          error: errorMessage(error, fallbackError),
          code: errorCode,
        });
      }
    });
  }

  app.post(
    "/api/db-backup/resync",
    authenticatedRouteLimiter,
    requireAuth,
    async (c) => {
      if (!deps.getBackupStorage()?.isEnabled()) {
        return c.json(
          {
            error: "Backup database is not configured",
            code: "backup_disabled",
          },
          404,
        );
      }
      return await streamFullBackupOperation(
        async (sendProgress) => {
          const result = await mirrorFullBackupToBackup(sendProgress);
          backupRuntime.lastFullSyncAt = new Date().toISOString();
          backupRuntime.lastFullSyncError = null;
          return { ...result, lastFullSyncAt: backupRuntime.lastFullSyncAt };
        },
        "Backup full sync failed",
        "backup_sync_failed",
      );
    },
  );

  app.post(
    "/api/db-backup/restore",
    authenticatedRouteLimiter,
    requireAuth,
    async (c) => {
      if (!deps.getBackupStorage()?.isEnabled()) {
        return c.json(
          {
            error: "Backup database is not configured",
            code: "backup_disabled",
          },
          404,
        );
      }
      return await streamFullBackupOperation(
        async (sendProgress) => await restoreBackupToMainDatabase(sendProgress),
        "Backup restore to main failed",
        "backup_restore_failed",
      );
    },
  );

  app.delete(
    "/api/db-backup",
    authenticatedRouteLimiter,
    requireAuth,
    async (c) => {
      if (!secure(c.req.raw, getRemoteAddress(c))) {
        return c.json(
          {
            error:
              "Backup database removal requires HTTPS or a localhost connection",
            code: "secure_transport_required",
          },
          403,
        );
      }
      await deactivateBackupStorage();
      removeBackupConfig(savePath);
      return c.json({ success: true, ...(await getBackupConfigResponse()) });
    },
  );
}
