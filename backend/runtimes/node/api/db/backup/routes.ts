import { z } from "zod";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { ndjsonResponse } from "../../../http/streamResponse.ts";
import { getRemoteAddress } from "../../../http/clientAddress.ts";
import { errorWithMessageSchema } from "../../../http/serverError.ts";
import type { ISqlStorage } from "../../../../../../shared/storage/src/sqlStorage.ts";
import type {
  BackupParams,
  BackupVendor,
  AzureBackupParams,
  OracleBackupParams,
  PostgresBackupParams,
  MaskedAzureBackupParams,
  MaskedBackupParams,
  MaskedOracleBackupParams,
  MaskedPostgresBackupParams,
} from "./params.ts";

export type { BackupParams, BackupVendor, MaskedBackupParams };

/** Raw vendor connection parameters accepted at the backup route boundary. 백업 라우트 경계에서 허용하는 원시 벤더 연결 파라미터. */
const rawBackupParamsSchema = z.strictObject({
  connectionString: z.string().optional(),
  server: z.string().optional(),
  database: z.string().optional(),
  user: z.string().optional(),
  password: z.string().optional(),
  tnsAlias: z.string().optional(),
  walletPath: z.string().optional(),
  walletPassword: z.string().optional(),
  port: z.union([z.number(), z.string()]).optional(),
  poolMax: z.union([z.number(), z.string()]).optional(),
});
type RawBackupParams = z.infer<typeof rawBackupParamsSchema>;

/** Raw backup mirroring section accepted at the route boundary. 라우트 경계에서 허용하는 원시 백업 미러링 섹션. */
const rawBackupMirroringSchema = z.strictObject({
  enabled: z.boolean().default(false),
});

/** Raw backup snapshot section accepted at the route boundary. 라우트 경계에서 허용하는 원시 백업 스냅샷 섹션. */
const rawBackupSnapshotSchema = z.strictObject({
  enabled: z.boolean().default(false),
  intervalMinutes: z.number().finite().default(60),
});

/** Raw backup configuration request accepted at the route boundary. 라우트 경계에서 허용하는 원시 백업 설정 요청. */
const backupRequestBodySchema = z.strictObject({
  vendor: z.string().optional(),
  params: rawBackupParamsSchema.default({}),
  mirroring: rawBackupMirroringSchema.default({ enabled: false }),
  snapshot: rawBackupSnapshotSchema.default({
    enabled: false,
    intervalMinutes: 60,
  }),
});
type BackupRequestBody = z.infer<typeof backupRequestBodySchema>;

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
  snapshot: { enabled: boolean; intervalMinutes: number };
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



function errorMessage(error: unknown, fallback: string): string {
  const parsed = errorWithMessageSchema.safeParse(error);
  return parsed.success ? parsed.data.message : fallback;
}

function supportedVendor(
  value: unknown,
  vendors: readonly BackupVendor[],
): BackupVendor | null {
  return vendors.find((vendor) => vendor === value) ?? null;
}

function maskPostgres(
  params: PostgresBackupParams,
  mask: (value: string) => string,
): MaskedPostgresBackupParams {
  const typed = params;
  return {
    connectionString: mask(typed.connectionString || ""),
    poolMax: typed.poolMax || 10,
  };
}

function maskOracle(params: OracleBackupParams): MaskedOracleBackupParams {
  const typed = params;
  return {
    user: typed.user || "",
    tnsAlias: typed.tnsAlias || "",
    walletPath: typed.walletPath || "",
    poolMax: typed.poolMax || 10,
    hasPassword: Boolean(typed.password),
    hasWalletPassword: Boolean(typed.walletPassword),
  };
}

function maskAzure(params: AzureBackupParams): MaskedAzureBackupParams {
  const typed = params;
  return {
    server: typed.server || "",
    database: typed.database || "",
    user: typed.user || "",
    port: typed.port || 1433,
    poolMax: typed.poolMax || 10,
    hasPassword: Boolean(typed.password),
  };
}

function maskBackupParams(
  vendor: BackupVendor,
  params: BackupParams = {},
  mask: (value: string) => string,
): MaskedBackupParams {
  if (vendor === "postgres") return maskPostgres(params, mask);
  if (vendor === "oracle") return maskOracle(params);
  return maskAzure(params);
}

async function storageRevision(storage: BackupStorage | null): Promise<number | null> {
  if (!storage) return null;
  try {
    const state = await storage.getState();
    return state.revision;
  } catch {
    return null;
  }
}

async function readBackupStates(deps: BackupRouteDependencies, active: boolean) {
  const primary = deps.getPrimaryStorage();
  const storage = deps.getBackupStorage();
  const primaryRevision = primary.isEnabled()
    ? await storageRevision(primary)
    : null;
  const backupRevision = active ? await storageRevision(storage) : null;
  let backupInitialized = false;
  if (active && storage) {
    try {
      backupInitialized = Boolean((await storage.getState()).initialized);
    } catch {
      backupInitialized = false;
    }
  }
  return { primaryRevision, backupRevision, backupInitialized };
}

async function getBackupConfigResponse(
  deps: BackupRouteDependencies,
): Promise<BackupConfigResponse> {
  const config = deps.getBackupConfig();
  const storage = deps.getBackupStorage();
  const configured = Boolean(config.vendor && config.enabled);
  const active = Boolean(storage?.isEnabled());
  const states = await readBackupStates(deps, active);
  return {
    configured,
    enabled: active,
    vendor: configured ? config.vendor : null,
    managedByEnvironment: false,
    mirroring: { enabled: Boolean(config.mirroring.enabled) },
    snapshot: {
      enabled: Boolean(config.snapshot.enabled),
      intervalMinutes: config.snapshot.intervalMinutes || 60,
    },
    params:
      configured && config.vendor
        ? maskBackupParams(
            config.vendor,
            config.params,
            deps.maskPostgresConnectionString,
          )
        : null,
    primaryRevision: states.primaryRevision,
    backupRevision: states.backupRevision,
    lag:
      states.primaryRevision !== null && states.backupRevision !== null
        ? Math.max(0, states.primaryRevision - states.backupRevision)
        : null,
    backupInitialized: states.backupInitialized,
    inFlight: deps.runtime.inFlight,
    lastMirrorAt: deps.runtime.lastMirrorAt,
    lastMirrorError: deps.runtime.lastMirrorError,
    lastSnapshotAt: deps.runtime.lastSnapshotAt,
    lastSnapshotError: deps.runtime.lastSnapshotError,
    lastFullSyncAt: deps.runtime.lastFullSyncAt,
    lastFullSyncError: deps.runtime.lastFullSyncError,
  };
}

function secure(
  deps: BackupRouteDependencies,
  c: Context,
): boolean {
  return deps.isSecureConfigRequest(c.req.raw, getRemoteAddress(c));
}

function registerTestRoute(app: Hono, deps: BackupRouteDependencies): void {
  app.post(
    "/api/db-backup/test",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      if (!secure(deps, c)) {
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
        const body = backupRequestBodySchema.parse(
          await c.req.json<unknown>().catch(() => null),
        );
        const vendor = supportedVendor(body.vendor, deps.supportedVendors);
        if (!vendor) {
          return c.json(
            { success: false, error: `Unsupported vendor: ${String(body.vendor)}` },
            400,
          );
        }
        return c.json(await deps.testConnection(vendor, body.params));
      } catch (error) {
        return c.json({
          success: false,
          error: errorMessage(error, String(error)),
        });
      }
    },
  );
}

async function closePreviousStorage(
  deps: BackupRouteDependencies,
): Promise<void> {
  const previousStorage = deps.getBackupStorage();
  if (!previousStorage) return;
  try {
    await previousStorage.close();
  } catch (error) {
    console.warn("[db-backup] Previous backup storage close failed:", error);
  }
}

function readConfigurationInput(body: BackupRequestBody): {
  mirroring: { enabled: boolean };
  snapshot: { enabled: boolean; intervalMinutes: number };
} {
  return {
    mirroring: { enabled: body.mirroring.enabled },
    snapshot: {
      enabled: body.snapshot.enabled,
      intervalMinutes: body.snapshot.intervalMinutes,
    },
  };
}

async function applyBackupConfiguration(
  deps: BackupRouteDependencies,
  c: Context,
): Promise<Response> {
  const body = backupRequestBodySchema.parse(
    await c.req.json<unknown>().catch(() => null),
  );
  const vendor = supportedVendor(body.vendor, deps.supportedVendors);
  if (!vendor) {
    throw new deps.StoragePayloadError(
      `Unsupported vendor: ${String(body.vendor)}`,
    );
  }
  const normalized = deps.normalizeVendorParams(vendor, body.params);
  if (!deps.isVendorConfigComplete(vendor, normalized)) {
    throw new deps.StoragePayloadError(
      "Required backup connection parameters are missing",
    );
  }
  const configuration = readConfigurationInput(body);
  await closePreviousStorage(deps);
  deps.setBackupStorage(null);
  deps.runtime.initialized = false;
  const applied = await deps.applyBackupConfig(deps.savePath, {
    vendor,
    params: normalized,
    ...configuration,
  });
  deps.setBackupConfig(applied.backup);
  await deps.activateBackupStorage(applied.storage);
  console.log(`[db-backup] Backup storage configured (vendor: ${vendor}).`);
  deps.syncBackupSnapshotTimer();
  void deps.enqueueBackupWrite(
    () =>
      deps.mirrorFullBackupToBackup().then((result) => {
        deps.runtime.lastFullSyncAt = new Date().toISOString();
        deps.runtime.lastFullSyncError = null;
        return result;
      }),
    "full",
  ).catch(() => {});
  const response = await getBackupConfigResponse(deps);
  return c.json({ success: true, ...response });
}

function configureFailure(
  deps: BackupRouteDependencies,
  c: Context,
  error: unknown,
): Response {
  if (error instanceof z.ZodError) {
    return c.json(
      { error: z.prettifyError(error), code: "invalid_backup_configuration" },
      400,
    );
  }
  if (error instanceof deps.StoragePayloadError) {
    return c.json(
      { error: error.message, code: "invalid_backup_configuration" },
      400,
    );
  }
  throw error;
}

function registerConfigureRoute(app: Hono, deps: BackupRouteDependencies): void {
  app.post(
    "/api/db-backup",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      if (!secure(deps, c)) {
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
        return await applyBackupConfiguration(deps, c);
      } catch (error) {
        return configureFailure(deps, c, error);
      }
    },
  );
}

function streamFullBackupOperation(
  operation: (
    sendProgress: (event: BackupProgress) => void,
  ) => Promise<BackupResult | null>,
  enqueue: <T>(task: () => Promise<T>, label: string) => Promise<T | null>,
  fallbackError: string,
  errorCode: string,
): Response {
  return ndjsonResponse(async (emit) => {
    try {
      const result = await enqueue(
        () =>
          operation((event) => {
            void emit({ type: "progress", ...event });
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

function registerOperationRoutes(app: Hono, deps: BackupRouteDependencies): void {
  const requireBackup = (c: { json(body: unknown, status: number): Response }) =>
    deps.getBackupStorage()?.isEnabled()
      ? null
      : c.json(
          { error: "Backup database is not configured", code: "backup_disabled" },
          404,
        );
  app.post(
    "/api/db-backup/resync",
    deps.limiter,
    deps.requireAuth,
    (c) => {
      const unavailable = requireBackup(c);
      if (unavailable) return unavailable;
      return streamFullBackupOperation(
        (sendProgress) =>
          deps.mirrorFullBackupToBackup(sendProgress).then((result) => {
            deps.runtime.lastFullSyncAt = new Date().toISOString();
            deps.runtime.lastFullSyncError = null;
            return { ...result, lastFullSyncAt: deps.runtime.lastFullSyncAt };
          }),
        deps.enqueueBackupWrite,
        "Backup full sync failed",
        "backup_sync_failed",
      );
    },
  );
  app.post(
    "/api/db-backup/restore",
    deps.limiter,
    deps.requireAuth,
    (c) => {
      const unavailable = requireBackup(c);
      if (unavailable) return unavailable;
      return streamFullBackupOperation(
        (sendProgress) => deps.restoreBackupToMainDatabase(sendProgress),
        deps.enqueueBackupWrite,
        "Backup restore to main failed",
        "backup_restore_failed",
      );
    },
  );
}

function registerDeleteRoute(app: Hono, deps: BackupRouteDependencies): void {
  app.delete(
    "/api/db-backup",
    deps.limiter,
    deps.requireAuth,
    async (c) => {
      if (!secure(deps, c)) {
        return c.json(
          {
            error:
              "Backup database removal requires HTTPS or a localhost connection",
            code: "secure_transport_required",
          },
          403,
        );
      }
      await deps.deactivateBackupStorage();
      deps.removeBackupConfig(deps.savePath);
      return c.json({ success: true, ...(await getBackupConfigResponse(deps)) });
    },
  );
}

/** Register the backup database API while sharing the server's live backup state. */
export function registerBackupRoutes(
  app: Hono,
  deps: BackupRouteDependencies,
): void {
  app.get("/api/db-backup", deps.limiter, deps.requireAuth, async (c) =>
    c.json(await getBackupConfigResponse(deps)),
  );
  registerTestRoute(app, deps);
  registerConfigureRoute(app, deps);
  registerOperationRoutes(app, deps);
  registerDeleteRoute(app, deps);
}
