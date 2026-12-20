import { existsSync, readFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type {
  LegacyObject,
  PrimaryStorageFailure,
  PrimaryStorageRuntime,
  ServerError,
  ServerSqlStorage,
  SqlVendor,
} from "../serverTypes.ts";
import {
  StoragePayloadError,
  SUPPORTED_VENDORS,
  createServerStorage,
  instantiateVendorStorage,
  isStorageManagedByEnvironment,
  isVendorConfigComplete,
  normalizeVendorParams,
  readStoredDbConfig,
  writeStoredDbConfig,
} from "./storageDriver.ts";
import {
  describeStorageTarget,
  readStorageStartupSettings,
  runStartupStage,
  sanitizeSensitiveText,
  startupErrorHint,
} from "../http/startupDiagnostics.ts";
import { toServerError } from "../http/serverError.ts";

/** Postgres-compatible connection settings kept for legacy config endpoints. 레거시 설정 엔드포인트를 위해 유지하는 Postgres 호환 연결 설정입니다. */
export interface PostgresServerConfig {
  enabled: boolean;
  connectionString: string;
  poolMax: number;
}

/** Public storage configuration surface used by route dependency assembly. 라우트 의존성 조립이 사용하는 공개 저장소 설정 표면입니다. */
export interface StorageRuntime {
  readonly savePath: string;
  getStorage(): ServerSqlStorage;
  setStorage(storage: ServerSqlStorage): void;
  getVendor(): SqlVendor;
  isManagedByEnvironment(): boolean;
  getServerConfig(): PostgresServerConfig;
  isReady(): boolean;
  isAssetStorageInitialized(): boolean;
  markAssetStorageInitialized(): void;
  getRuntimeResponse(): PrimaryStorageRuntime;
  initialize(
    storage?: ServerSqlStorage,
    vendor?: SqlVendor,
    operation?: string,
  ): Promise<boolean>;
  createFailure(error: ServerError): PrimaryStorageFailure;
  getDbConfigResponse(): DbConfigResponse;
  getPostgresConfigResponse(): Promise<LegacyObject>;
  persistPostgresServerConfig(config: PostgresServerConfig): Promise<void>;
  persistBootstrapConfiguration(): Promise<void>;
  replaceConfiguration(
    vendor: SqlVendor,
    params: LegacyObject,
    options?: { migrate?: boolean },
  ): Promise<DbConfigResponse>;
  validatePostgresConnectionString(value: unknown): string;
  normalizePostgresPoolMax(value: unknown): number;
  maskPostgresConnectionString(value: string): string;
}

/**
 * Masked, response-safe view of the stored vendor connection params: secrets
 * are replaced by presence booleans. Mirrors `SqlVendorConnectionParams` from
 * shared/protocol/storageConfig.ts as a plain type alias so the response stays
 * assignable to `Record<string, unknown>` API contracts. 저장된 벤더 연결
 * 파라미터의 마스킹된 응답 안전 뷰이며, 비밀은 존재 여부 boolean으로 대체됩니다.
 */
type MaskedDbParams = {
  connectionString?: string;
  server?: string;
  database?: string;
  user?: string;
  password?: string;
  tnsAlias?: string;
  walletPath?: string;
  walletPassword?: string;
  port?: number | string;
  poolMax?: number | string;
  hasPassword?: boolean;
  hasWalletPassword?: boolean;
};

/** Shape returned by the generic database config endpoint. 범용 데이터베이스 설정 엔드포인트가 반환하는 형태입니다. */
export interface DbConfigResponse {
  vendor: SqlVendor;
  enabled: boolean;
  configured: boolean;
  managedByEnvironment: boolean;
  revision: number | null;
  initialized: boolean;
  params: MaskedDbParams;
  storedVendor: SqlVendor | null;
  runtime: PrimaryStorageRuntime;
}

function readStoredPostgresConfig(configPath: string) {
  if (!existsSync(configPath)) {
    return { enabled: false, connectionString: "", poolMax: 10 };
  }
  try {
    const parsed = JSON.parse(readFileSync(configPath, "utf8"));
    return {
      enabled: parsed.enabled === true,
      connectionString:
        typeof parsed.connectionString === "string"
          ? parsed.connectionString
          : "",
      poolMax:
        Number.isSafeInteger(parsed.poolMax) && parsed.poolMax > 0
          ? parsed.poolMax
          : 10,
    };
  } catch (error) {
    throw new Error(
      `Could not read PostgreSQL server configuration: ${toServerError(error).message}`,
    );
  }
}

/**
 * Creates and owns the primary SQL storage, its connection configuration, and
 * the startup/recovery state exposed to the API.
 * 기본 SQL 저장소와 연결 설정, API에 노출되는 시작/복구 상태를 생성하고
 * 소유합니다.
 *
 * @param savePath - Server data directory. 서버 데이터 디렉터리입니다.
 * @returns Storage runtime facade. 저장소 런타임 파사드입니다.
 */
export async function createStorageRuntime(
  savePath: string,
): Promise<StorageRuntime> {
  const storageStartupSettings = readStorageStartupSettings();
  const postgresConfigPath = path.join(savePath, "__postgres_config.json");
  const postgresManagedByEnvironment = Boolean(process.env.DATABASE_URL);
  let storageManagedByEnvironment = postgresManagedByEnvironment;
  const postgresConfigExists = existsSync(postgresConfigPath);
  const postgresBootstrapUrl = process.env.RISU_POSTGRES_BOOTSTRAP_URL || "";

  const validatePostgresConnectionString = (value: unknown): string => {
    if (
      typeof value !== "string" ||
      value.length === 0 ||
      value.length > 4096
    ) {
      throw new StoragePayloadError(
        "PostgreSQL connection string must contain 1 to 4096 characters",
      );
    }
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      throw new StoragePayloadError(
        "PostgreSQL connection string is not a valid URL",
      );
    }
    if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
      throw new StoragePayloadError(
        "PostgreSQL connection string must use postgres:// or postgresql://",
      );
    }
    if (!parsed.hostname || !parsed.pathname || parsed.pathname === "/") {
      throw new StoragePayloadError(
        "PostgreSQL connection string must include a host and database name",
      );
    }
    return value;
  };

  const maskPostgresConnectionString = (value: string): string => value || "";

  const normalizePostgresPoolMax = (value: unknown): number => {
    const parsed = Number.parseInt(String(value), 10);
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 100) {
      throw new StoragePayloadError(
        "PostgreSQL pool size must be an integer from 1 to 100",
      );
    }
    return parsed;
  };

  const storedPostgresConfig = readStoredPostgresConfig(postgresConfigPath);
  const environmentPoolMax = Number.parseInt(
    process.env.RISU_POSTGRES_POOL_MAX || "10",
    10,
  );
  const initialPoolMax =
    Number.isSafeInteger(environmentPoolMax) && environmentPoolMax > 0
      ? environmentPoolMax
      : 10;
  let postgresServerConfig = postgresManagedByEnvironment
    ? {
        enabled: process.env.RISU_POSTGRES_ENABLED !== "false",
        connectionString: process.env.DATABASE_URL,
        poolMax: initialPoolMax,
      }
    : !postgresConfigExists && postgresBootstrapUrl
      ? {
          enabled: true,
          connectionString: postgresBootstrapUrl,
          poolMax: initialPoolMax,
        }
      : storedPostgresConfig;

  let {
    storage: postgresStorage,
    vendor: dbVendor,
  }: { storage: ServerSqlStorage; vendor: SqlVendor } =
    await createServerStorage(savePath, {
      postgresConfig: postgresServerConfig,
    });
  storageManagedByEnvironment = isStorageManagedByEnvironment(dbVendor);

  const initialStoredConfig = readStoredDbConfig(savePath);
  const initiallyConfigured =
    postgresStorage.isEnabled() ||
    Boolean(postgresServerConfig.enabled && postgresServerConfig.connectionString) ||
    Boolean(initialStoredConfig.enabled && initialStoredConfig.vendor);

  let primaryStorageRuntime: PrimaryStorageRuntime = {
    status: initiallyConfigured ? "starting" : "unconfigured",
    vendor: dbVendor,
    error: null,
    attemptStartedAt: null,
    readyAt: null,
  };
  let primaryStorageAttempt: {
    storage: ServerSqlStorage;
    rawPromise: Promise<boolean>;
    guardedPromise: Promise<boolean>;
  } | null = null;
  let assetStorageInitialized = false;

  function createPrimaryStorageFailure(
    error: ServerError,
  ): PrimaryStorageFailure {
    const rawCode = typeof error?.code === "string" ? error.code : "";
    return {
      code: rawCode || "storage_connection_failed",
      message: sanitizeSensitiveText(
        toServerError(error).message || "Unknown database error",
      ),
      hint: startupErrorHint(error),
      operation: sanitizeSensitiveText(
        error?.startupOperation || "initialize SQL storage",
      ),
      failedAt: new Date().toISOString(),
    };
  }

  function setPrimaryStorageRuntime(
    status: PrimaryStorageRuntime["status"],
    error: PrimaryStorageFailure | null = null,
  ) {
    primaryStorageRuntime = {
      status,
      vendor: dbVendor,
      error,
      attemptStartedAt:
        status === "starting"
          ? new Date().toISOString()
          : primaryStorageRuntime.attemptStartedAt,
      readyAt:
        status === "ready"
          ? new Date().toISOString()
          : primaryStorageRuntime.readyAt,
    };
  }

  function getRuntimeResponse(): PrimaryStorageRuntime {
    return { ...primaryStorageRuntime };
  }

  async function initialize(
    storage: ServerSqlStorage = postgresStorage,
    vendor: SqlVendor = dbVendor,
    operation = `initialize ${vendor} storage`,
  ): Promise<boolean> {
    if (primaryStorageAttempt?.storage === storage) {
      return await primaryStorageAttempt.guardedPromise;
    }

    if (storage === postgresStorage) setPrimaryStorageRuntime("starting");
    const rawPromise = Promise.resolve().then(async () => {
      const ok = await storage.init();
      if (!ok) return false;
      if (storage === postgresStorage && assetStorageInitialized) {
        await postgresStorage.restore.abort();
      }
      return true;
    });
    const guardedPromise = runStartupStage(
      {
        scope: "Server startup",
        operation,
        detail: describeStorageTarget(vendor, storage),
        timeoutMs: storageStartupSettings.startupTimeoutMs,
        heartbeatMs: storageStartupSettings.heartbeatMs,
      },
      () => rawPromise,
    );
    const attempt = { storage, rawPromise, guardedPromise };
    primaryStorageAttempt = attempt;

    rawPromise
      .then(
        (ok) => {
          if (!ok) {
            if (storage === postgresStorage) {
              setPrimaryStorageRuntime("unconfigured");
            }
            return;
          }
          if (storage === postgresStorage) {
            setPrimaryStorageRuntime("ready");
            console.log(`[Server startup] ${vendor} storage became ready.`);
          } else if (typeof storage.close === "function") {
            void storage.close().catch(() => {});
          }
        },
        (error: ServerError) => {
          if (storage === postgresStorage) {
            setPrimaryStorageRuntime(
              "degraded",
              createPrimaryStorageFailure(toServerError(error)),
            );
          }
        },
      )
      .finally(() => {
        if (primaryStorageAttempt === attempt) primaryStorageAttempt = null;
      });

    try {
      return await guardedPromise;
    } catch (error) {
      if (storage === postgresStorage) {
        setPrimaryStorageRuntime(
          "degraded",
          createPrimaryStorageFailure(toServerError(error)),
        );
      }
      throw error;
    }
  }

  async function persistPostgresServerConfig(
    config: PostgresServerConfig,
  ): Promise<void> {
    const temporaryPath = `${postgresConfigPath}.tmp`;
    await fs.writeFile(temporaryPath, JSON.stringify(config, null, 2), {
      mode: 0o600,
    });
    await fs.chmod(temporaryPath, 0o600);
    await fs.rename(temporaryPath, postgresConfigPath);
  }

  function buildDbConfigResponse(): DbConfigResponse {
    const stored = readStoredDbConfig(savePath);
    const params: MaskedDbParams = stored.params ?? {};
    const maskedParams: MaskedDbParams = {};
    const effectiveVendor = stored.vendor || dbVendor;
    if (effectiveVendor === "postgres") {
      const connectionString =
        params.connectionString || postgresServerConfig.connectionString || "";
      maskedParams.connectionString =
        maskPostgresConnectionString(connectionString);
      maskedParams.poolMax =
        params.poolMax || postgresServerConfig.poolMax || 10;
    } else if (effectiveVendor === "oracle") {
      maskedParams.user = params.user || "";
      maskedParams.tnsAlias = params.tnsAlias || "";
      maskedParams.walletPath = params.walletPath || "";
      maskedParams.poolMax = params.poolMax || 10;
      maskedParams.hasPassword = Boolean(params.password);
      maskedParams.hasWalletPassword = Boolean(params.walletPassword);
    } else if (effectiveVendor === "azure") {
      maskedParams.server = params.server || "";
      maskedParams.database = params.database || "";
      maskedParams.user = params.user || "";
      maskedParams.port = params.port || 1433;
      maskedParams.poolMax = params.poolMax || 10;
      maskedParams.hasPassword = Boolean(params.password);
    }
    return {
      vendor: dbVendor,
      enabled: postgresStorage.isEnabled(),
      configured:
        isVendorConfigComplete(dbVendor, params) || postgresStorage.isEnabled(),
      managedByEnvironment: storageManagedByEnvironment,
      revision: null,
      initialized: false,
      params: maskedParams,
      storedVendor: (stored.vendor ?? null) as SqlVendor | null,
      runtime: getRuntimeResponse(),
    };
  }

  async function getPostgresConfigResponse(): Promise<LegacyObject> {
    let revision = null;
    let initialized = false;
    if (postgresStorage.isEnabled() && isReady()) {
      const state = await postgresStorage.getState();
      revision = state.revision;
      initialized = state.initialized;
    }
    return {
      enabled: postgresStorage.isEnabled(),
      configured: Boolean(postgresServerConfig.connectionString),
      managedByEnvironment: storageManagedByEnvironment,
      vendor: dbVendor,
      connectionDisplay: maskPostgresConnectionString(
        postgresServerConfig.connectionString,
      ),
      poolMax: postgresServerConfig.poolMax,
      revision,
      initialized,
      runtime: getRuntimeResponse(),
    };
  }

  function isReady(): boolean {
    return primaryStorageRuntime.status === "ready";
  }

  async function replaceConfiguration(
    vendor: SqlVendor,
    params: LegacyObject,
    { migrate = false } = {},
  ): Promise<DbConfigResponse> {
    if (!SUPPORTED_VENDORS.includes(vendor)) {
      throw new StoragePayloadError(`Unsupported vendor: ${vendor}`);
    }
    const normalized = normalizeVendorParams(vendor, params);
    if (!isVendorConfigComplete(vendor, normalized)) {
      throw new StoragePayloadError(
        "Required connection parameters are missing",
      );
    }

    const candidateStorage = await instantiateVendorStorage(
      vendor,
      normalized,
      {
        poolMax: normalized.poolMax || 10,
      },
    );
    const candidateInitPromise = Promise.resolve().then(() =>
      candidateStorage.init(),
    );
    try {
      await runStartupStage(
        {
          scope: "Database recovery",
          operation: `validate replacement ${vendor} storage`,
          detail: describeStorageTarget(vendor, candidateStorage),
          timeoutMs: storageStartupSettings.startupTimeoutMs,
          heartbeatMs: storageStartupSettings.heartbeatMs,
        },
        () => candidateInitPromise,
      );
    } catch (error) {
      void candidateInitPromise
        .finally(() => candidateStorage.close?.())
        .catch(() => {});
      throw error;
    }

    try {
      await candidateStorage.restore.abort();
    } catch (error) {
      await candidateStorage.close?.().catch(() => {});
      throw error;
    }

    const previousStored = readStoredDbConfig(savePath);
    const previousPostgresConfig = { ...postgresServerConfig };
    try {
      writeStoredDbConfig(savePath, {
        vendor,
        enabled: true,
        poolMax: normalized.poolMax || 10,
        params: normalized,
        backup: previousStored.backup,
      });
      if (vendor === "postgres") {
        postgresServerConfig = {
          enabled: true,
          connectionString: normalized.connectionString,
          poolMax: normalized.poolMax || 10,
        };
        await persistPostgresServerConfig(postgresServerConfig);
      }
    } catch (persistError) {
      writeStoredDbConfig(savePath, previousStored);
      postgresServerConfig = previousPostgresConfig;
      await candidateStorage.close?.().catch(() => {});
      throw persistError;
    }

    const previousStorage = postgresStorage;
    postgresStorage = candidateStorage;
    dbVendor = vendor;
    storageManagedByEnvironment = isStorageManagedByEnvironment(dbVendor);
    setPrimaryStorageRuntime("ready");
    if (typeof previousStorage.close === "function") {
      try {
        await previousStorage.close();
      } catch (error) {
        console.warn(
          "[db-config] Previous storage close failed:",
          sanitizeSensitiveText(toServerError(error).message),
        );
      }
    }

    if (migrate) {
      console.warn(
        "[db-config] Legacy database.bin migration is no longer available; restore a local backup instead.",
      );
    }

    const response = buildDbConfigResponse();
    try {
      const state = await postgresStorage.getState();
      response.revision = state.revision;
      response.initialized = state.initialized;
    } catch {}
    return response;
  }

  return {
    savePath,
    getStorage: () => postgresStorage,
    setStorage: (storage) => {
      postgresStorage = storage;
    },
    getVendor: () => dbVendor,
    isManagedByEnvironment: () => storageManagedByEnvironment,
    getServerConfig: () => ({ ...postgresServerConfig }),
    isReady,
    isAssetStorageInitialized: () => assetStorageInitialized,
    markAssetStorageInitialized: () => {
      assetStorageInitialized = true;
    },
    getRuntimeResponse,
    initialize,
    createFailure: createPrimaryStorageFailure,
    getDbConfigResponse: buildDbConfigResponse,
    getPostgresConfigResponse,
    persistPostgresServerConfig,
    persistBootstrapConfiguration: async () => {
      if (
        !postgresManagedByEnvironment &&
        !postgresConfigExists &&
        postgresBootstrapUrl
      ) {
        await persistPostgresServerConfig(postgresServerConfig);
      }
    },
    replaceConfiguration,
    validatePostgresConnectionString,
    normalizePostgresPoolMax,
    maskPostgresConnectionString,
  };
}
