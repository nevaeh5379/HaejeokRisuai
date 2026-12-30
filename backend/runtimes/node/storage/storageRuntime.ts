import { existsSync, readFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { z } from "zod";
import type {
  PrimaryStorageFailure,
  PrimaryStorageRuntime,
  ServerError,
  ServerSqlStorage,
  SqlVendor,
} from "../serverTypes.ts";
import {
  StoragePayloadError,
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
import {
  parseBooleanFlag,
  parseStoredDbConfig,
  parseVendor,
  parseVendorParams,
  SUPPORTED_VENDOR_NAMES,
  toRethrowableError,
  type StoredDbConfig,
  type VendorConnectionParams,
} from "./storageConfigParsing.ts";

/** Postgres-compatible connection settings kept for config endpoints. 설정 엔드포인트용 Postgres 호환 연결 설정. */
export interface PostgresServerConfig {
  enabled: boolean;
  connectionString: string;
  poolMax: number;
}

/** Shape returned by the legacy PostgreSQL config endpoint. 레거시 PostgreSQL 설정 엔드포인트 응답 형태. */
export interface PostgresConfigResponse {
  enabled: boolean;
  configured: boolean;
  managedByEnvironment: boolean;
  vendor: SqlVendor;
  connectionDisplay: string;
  poolMax: number;
  revision: number | null;
  initialized: boolean;
  runtime: PrimaryStorageRuntime;
}

/** Parameters accepted when replacing the PostgreSQL connection configuration. PostgreSQL 연결 설정 교체 시 받는 파라미터. */
export interface ReplacePostgresConfigParams {
  connectionString: string;
  poolMax: number;
}

/** Public storage configuration surface used by route dependency assembly. 라우트 의존성 조립이 사용하는 공개 저장소 설정 표면. */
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
  getPostgresConfigResponse(): Promise<PostgresConfigResponse>;
  persistPostgresServerConfig(config: PostgresServerConfig): Promise<void>;
  persistBootstrapConfiguration(): Promise<void>;
  replaceConfiguration(
    vendor: SqlVendor,
    params: VendorConnectionParams,
    options?: { migrate?: boolean },
  ): Promise<DbConfigResponse>;
  validatePostgresConnectionString(value: unknown): string;
  normalizePostgresPoolMax(value: unknown): number;
  maskPostgresConnectionString(value: string): string;
}

/**
 * Masked view of the stored vendor connection params where secrets are replaced
 * by presence booleans.
 * 비밀값을 존재 여부 boolean으로 대체한 저장 벤더 연결 파라미터의 마스킹 뷰.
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

/** Shape returned by the generic database config endpoint. 범용 데이터베이스 설정 엔드포인트 응답 형태. */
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

/** In-flight primary storage initialization attempt. 진행 중인 기본 저장소 초기화 시도. */
interface PrimaryStorageAttempt {
  storage: ServerSqlStorage;
  rawPromise: Promise<boolean>;
  guardedPromise: Promise<boolean>;
}

/** Startup settings snapshot shared by runtime stages. 런타임 단계가 공유하는 시작 설정 스냅샷. */
type StorageStartupSettings = ReturnType<typeof readStorageStartupSettings>;

/** Mutable state owned by a storage runtime facade. 저장소 런타임 파사드가 소유하는 가변 상태. */
interface StorageRuntimeState {
  savePath: string;
  postgresConfigPath: string;
  startup: StorageStartupSettings;
  dbVendor: SqlVendor;
  storageManagedByEnvironment: boolean;
  postgresServerConfig: PostgresServerConfig;
  postgresStorage: ServerSqlStorage;
  runtime: PrimaryStorageRuntime;
  attempt: PrimaryStorageAttempt | null;
  assetStorageInitialized: boolean;
}

/** Bootstrap hints needed to persist the initial PostgreSQL config. 최초 PostgreSQL 설정 저장에 필요한 부팅 힌트. */
interface BootstrapHints {
  managedByEnvironment: boolean;
  configExists: boolean;
  bootstrapUrl: string;
}

/** Stored legacy `__postgres_config.json` schema. 저장된 레거시 `__postgres_config.json` 스키마. */
const storedPostgresConfigSchema = z.strictObject({
  enabled: z.boolean().nullable().optional(),
  connectionString: z.string().nullable().optional(),
  poolMax: z.number().nullable().optional(),
});

/** Reads the legacy `__postgres_config.json` file. 레거시 `__postgres_config.json` 파일을 읽는다. */
function readStoredPostgresConfig(configPath: string): PostgresServerConfig {
  if (!existsSync(configPath)) {
    return { enabled: false, connectionString: "", poolMax: 10 };
  }
  try {
    const parsed = storedPostgresConfigSchema.safeParse(
      JSON.parse(readFileSync(configPath, "utf8")),
    );
    if (!parsed.success) {
      return { enabled: false, connectionString: "", poolMax: 10 };
    }
    const connectionString = parsed.data.connectionString;
    const poolMax = parsed.data.poolMax;
    return {
      enabled: parsed.data.enabled === true,
      connectionString: connectionString ?? "",
      poolMax:
        typeof poolMax === "number" &&
        Number.isSafeInteger(poolMax) &&
        poolMax > 0
          ? poolMax
          : 10,
    };
  } catch (error) {
    throw new Error(
      `Could not read PostgreSQL server configuration: ${toServerError(error).message}`,
      { cause: error },
    );
  }
}

/**
 * Resolves the initial PostgreSQL server config from environment, bootstrap
 * URL, and the stored legacy config.
 * 환경 변수, 부팅 URL, 저장된 레거시 설정에서 최초 PostgreSQL 서버 설정을 해석한다.
 */
function resolveInitialPostgresServerConfig(input: {
  managedByEnvironment: boolean;
  configExists: boolean;
  bootstrapUrl: string;
  storedConfig: PostgresServerConfig;
  poolMax: number;
}): PostgresServerConfig {
  if (input.managedByEnvironment) {
    return {
      enabled: process.env.HAEJEOK_POSTGRES_ENABLED !== "false",
      connectionString: process.env.DATABASE_URL || "",
      poolMax: input.poolMax,
    };
  }
  if (!input.configExists && input.bootstrapUrl) {
    return {
      enabled: true,
      connectionString: input.bootstrapUrl,
      poolMax: input.poolMax,
    };
  }
  return input.storedConfig;
}

/** Validates a PostgreSQL connection string payload. PostgreSQL 연결 문자열 페이로드를 검증한다. */
function validatePostgresConnectionString(value: unknown): string {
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
}

/** Identity mask kept for response parity. 응답 일관성용 항등 마스킹. */
function maskPostgresConnectionString(value: string): string {
  return value || "";
}

/** Validates a PostgreSQL pool size payload. PostgreSQL 풀 크기 페이로드를 검증한다. */
function normalizePostgresPoolMax(value: unknown): number {
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new StoragePayloadError(
      "PostgreSQL pool size must be an integer from 1 to 100",
    );
  }
  return parsed;
}

/** Builds the API failure record for a primary storage error. 기본 저장소 오류의 API 실패 레코드를 생성한다. */
function createPrimaryStorageFailure(
  error: ServerError,
): PrimaryStorageFailure {
  const rawCode = typeof error.code === "string" ? error.code : "";
  return {
    code: rawCode || "storage_connection_failed",
    message: sanitizeSensitiveText(
      toServerError(error).message || "Unknown database error",
    ),
    hint: startupErrorHint(error),
    operation: sanitizeSensitiveText(
      error.startupOperation || "initialize SQL storage",
    ),
    failedAt: new Date().toISOString(),
  };
}

/** Builds the masked params view for PostgreSQL. PostgreSQL 마스킹 파라미터 뷰를 생성한다. */
function maskStoredPostgresParams(
  params: VendorConnectionParams,
  fallback: PostgresServerConfig,
): MaskedDbParams {
  const connectionString =
    params.connectionString || fallback.connectionString || "";
  return {
    connectionString: maskPostgresConnectionString(connectionString),
    poolMax: params.poolMax || fallback.poolMax || 10,
  };
}

/** Builds the masked params view for Oracle. Oracle 마스킹 파라미터 뷰를 생성한다. */
function maskStoredOracleParams(
  params: VendorConnectionParams,
): MaskedDbParams {
  return {
    user: params.user || "",
    tnsAlias: params.tnsAlias || "",
    walletPath: params.walletPath || "",
    poolMax: params.poolMax || 10,
    hasPassword: Boolean(params.password),
    hasWalletPassword: Boolean(params.walletPassword),
  };
}

/** Builds the masked params view for Azure. Azure 마스킹 파라미터 뷰를 생성한다. */
function maskStoredAzureParams(params: VendorConnectionParams): MaskedDbParams {
  return {
    server: params.server || "",
    database: params.database || "",
    user: params.user || "",
    port: params.port || 1433,
    poolMax: params.poolMax || 10,
    hasPassword: Boolean(params.password),
  };
}

/** Dispatches the masked params builder for the effective vendor. 유효 벤더의 마스킹 파라미터 생성기를 선택한다. */
function buildMaskedDbParams(
  effectiveVendor: string,
  params: VendorConnectionParams,
  postgresServerConfig: PostgresServerConfig,
): MaskedDbParams {
  if (effectiveVendor === "postgres") {
    return maskStoredPostgresParams(params, postgresServerConfig);
  }
  if (effectiveVendor === "oracle") {
    return maskStoredOracleParams(params);
  }
  if (effectiveVendor === "azure") {
    return maskStoredAzureParams(params);
  }
  return {};
}

/** Updates the exposed primary storage runtime state. 노출되는 기본 저장소 런타임 상태를 갱신한다. */
function setPrimaryStorageRuntime(
  state: StorageRuntimeState,
  status: PrimaryStorageRuntime["status"],
  error: PrimaryStorageFailure | null = null,
): void {
  state.runtime = {
    status,
    vendor: state.dbVendor,
    error,
    attemptStartedAt:
      status === "starting"
        ? new Date().toISOString()
        : state.runtime.attemptStartedAt,
    readyAt:
      status === "ready"
        ? new Date().toISOString()
        : state.runtime.readyAt,
  };
}

/** Returns a shallow copy of the runtime state. 런타임 상태 사본을 반환한다. */
function getRuntimeResponse(state: StorageRuntimeState): PrimaryStorageRuntime {
  return { ...state.runtime };
}

/** Reports whether the primary storage runtime is ready. 기본 저장소 런타임 준비 여부를 반환한다. */
function isStorageReady(state: StorageRuntimeState): boolean {
  return state.runtime.status === "ready";
}

/**
 * Runs storage initialization, aborting a stale restore for primary storage
 * once asset storage has been initialized.
 * 저장소 초기화를 수행하고, 자산 저장소 초기화 이후 기본 저장소의 오래된 복원을
 * 중단한다.
 */
async function runStorageInit(
  state: StorageRuntimeState,
  storage: ServerSqlStorage,
): Promise<boolean> {
  const ok = await storage.init();
  if (!ok) return false;
  if (storage === state.postgresStorage && state.assetStorageInitialized) {
    await state.postgresStorage.restore.abort();
  }
  return true;
}

/** Records the outcome of a settled initialization. 초기화 정산 결과를 기록한다. */
function recordInitializeSuccess(
  state: StorageRuntimeState,
  storage: ServerSqlStorage,
  vendor: SqlVendor,
  ok: boolean,
): void {
  if (!ok) {
    if (storage === state.postgresStorage) {
      setPrimaryStorageRuntime(state, "unconfigured");
    }
    return;
  }
  if (storage === state.postgresStorage) {
    setPrimaryStorageRuntime(state, "ready");
    console.log(`[Server startup] ${vendor} storage became ready.`);
    return;
  }
  void storage.close().catch(() => {});
}

/** Records a failed initialization for primary storage. 기본 저장소의 초기화 실패를 기록한다. */
function recordInitializeFailure(
  state: StorageRuntimeState,
  storage: ServerSqlStorage,
  error: unknown,
): void {
  if (storage !== state.postgresStorage) return;
  setPrimaryStorageRuntime(
    state,
    "degraded",
    createPrimaryStorageFailure(toServerError(error)),
  );
}

/**
 * Initializes storage behind the startup stage guard, reusing an in-flight
 * attempt for the same storage instance.
 * 시작 단계 가드 뒤에서 저장소를 초기화하며 동일 인스턴스의 진행 중 시도를 재사용한다.
 */
async function initializeStorage(
  state: StorageRuntimeState,
  storage: ServerSqlStorage = state.postgresStorage,
  vendor: SqlVendor = state.dbVendor,
  operation = `initialize ${vendor} storage`,
): Promise<boolean> {
  if (state.attempt?.storage === storage) {
    return await state.attempt.guardedPromise;
  }

  if (storage === state.postgresStorage) setPrimaryStorageRuntime(state, "starting");
  const rawPromise = Promise.resolve().then(() => runStorageInit(state, storage));
  const guardedPromise = runStartupStage(
    {
      scope: "Server startup",
      operation,
      detail: describeStorageTarget(vendor, storage),
      timeoutMs: state.startup.startupTimeoutMs,
      heartbeatMs: state.startup.heartbeatMs,
    },
    () => rawPromise,
  );
  const attempt = { storage, rawPromise, guardedPromise };
  state.attempt = attempt;

  void rawPromise
    .then(
      (ok) => {
        recordInitializeSuccess(state, storage, vendor, ok);
      },
      (error: unknown) => {
        recordInitializeFailure(state, storage, error);
      },
    )
    .finally(() => {
      if (state.attempt === attempt) state.attempt = null;
    });

  try {
    return await guardedPromise;
  } catch (error) {
    recordInitializeFailure(state, storage, error);
    throw toRethrowableError(error);
  }
}

/** Atomically persists the legacy PostgreSQL server config file. 레거시 PostgreSQL 서버 설정 파일을 원자적으로 저장한다. */
async function persistPostgresServerConfig(
  configPath: string,
  config: PostgresServerConfig,
): Promise<void> {
  const temporaryPath = `${configPath}.tmp`;
  await fs.writeFile(temporaryPath, JSON.stringify(config, null, 2), {
    mode: 0o600,
  });
  await fs.chmod(temporaryPath, 0o600);
  await fs.rename(temporaryPath, configPath);
}

/** Builds the generic DB config response from stored and runtime state. 저장 상태와 런타임 상태로 범용 DB 설정 응답을 생성한다. */
function buildDbConfigResponse(state: StorageRuntimeState): DbConfigResponse {
  const stored = parseStoredDbConfig(readStoredDbConfig(state.savePath));
  const effectiveVendor = stored.vendor || state.dbVendor;
  return {
    vendor: state.dbVendor,
    enabled: state.postgresStorage.isEnabled(),
    configured:
      parseBooleanFlag(isVendorConfigComplete(state.dbVendor, stored.params)) ||
      state.postgresStorage.isEnabled(),
    managedByEnvironment: state.storageManagedByEnvironment,
    revision: null,
    initialized: false,
    params: buildMaskedDbParams(
      effectiveVendor,
      stored.params,
      state.postgresServerConfig,
    ),
    storedVendor: parseVendor(stored.vendor),
    runtime: getRuntimeResponse(state),
  };
}

/** Builds the legacy PostgreSQL config response. 레거시 PostgreSQL 설정 응답을 생성한다. */
async function getPostgresConfigResponse(
  state: StorageRuntimeState,
): Promise<PostgresConfigResponse> {
  let revision: number | null = null;
  let initialized = false;
  if (state.postgresStorage.isEnabled() && isStorageReady(state)) {
    const snapshot = await state.postgresStorage.getState();
    revision = snapshot.revision;
    initialized = snapshot.initialized;
  }
  return {
    enabled: state.postgresStorage.isEnabled(),
    configured: Boolean(state.postgresServerConfig.connectionString),
    managedByEnvironment: state.storageManagedByEnvironment,
    vendor: state.dbVendor,
    connectionDisplay: maskPostgresConnectionString(
      state.postgresServerConfig.connectionString,
    ),
    poolMax: state.postgresServerConfig.poolMax,
    revision,
    initialized,
    runtime: getRuntimeResponse(state),
  };
}

/**
 * Validates a replacement storage inside the startup stage and aborts its
 * restore queue, closing the candidate on failure.
 * 시작 단계 안에서 교체 저장소를 검증하고 복원 큐를 중단하며 실패 시 후보를 종료한다.
 */
async function validateReplacementStorage(
  state: StorageRuntimeState,
  candidateStorage: ServerSqlStorage,
  vendor: SqlVendor,
): Promise<void> {
  const candidateInitPromise = Promise.resolve().then(() =>
    candidateStorage.init(),
  );
  try {
    await runStartupStage(
      {
        scope: "Database recovery",
        operation: `validate replacement ${vendor} storage`,
        detail: describeStorageTarget(vendor, candidateStorage),
        timeoutMs: state.startup.startupTimeoutMs,
        heartbeatMs: state.startup.heartbeatMs,
      },
      () => candidateInitPromise,
    );
  } catch (error) {
    void candidateInitPromise
      .finally(() => candidateStorage.close())
      .catch(() => {});
    throw toRethrowableError(error);
  }

  try {
    await candidateStorage.restore.abort();
  } catch (error) {
    await candidateStorage.close().catch(() => {});
    throw toRethrowableError(error);
  }
}

/**
 * Persists a replacement configuration, rolling back stored config, PostgreSQL
 * config, and candidate storage on failure.
 * 교체 설정을 저장하고 실패 시 저장 설정, PostgreSQL 설정, 후보 저장소를 롤백한다.
 */
async function persistReplacementConfiguration(
  state: StorageRuntimeState,
  input: {
    vendor: SqlVendor;
    normalized: VendorConnectionParams;
    previousStored: StoredDbConfig;
    candidateStorage: ServerSqlStorage;
  },
): Promise<void> {
  const { vendor, normalized, previousStored, candidateStorage } = input;
  const previousPostgresConfig = { ...state.postgresServerConfig };
  try {
    writeStoredDbConfig(state.savePath, {
      vendor,
      enabled: true,
      poolMax: normalized.poolMax || 10,
      params: normalized,
      backup: previousStored.backup,
    });
    if (vendor === "postgres") {
      state.postgresServerConfig = {
        enabled: true,
        connectionString: normalized.connectionString ?? "",
        poolMax: normalized.poolMax || 10,
      };
      await persistPostgresServerConfig(
        state.postgresConfigPath,
        state.postgresServerConfig,
      );
    }
  } catch (persistError) {
    writeStoredDbConfig(state.savePath, previousStored);
    state.postgresServerConfig = previousPostgresConfig;
    await candidateStorage.close().catch(() => {});
    throw toRethrowableError(persistError);
  }
}

/** Closes the previous storage after a swap, warning without throwing. 교체 후 이전 저장소를 닫으며 예외 대신 경고를 남긴다. */
async function retirePreviousStorage(
  previousStorage: ServerSqlStorage,
): Promise<void> {
  try {
    await previousStorage.close();
  } catch (error) {
    console.warn(
      "[db-config] Previous storage close failed:",
      sanitizeSensitiveText(toServerError(error).message),
    );
  }
}

/**
 * Replaces the active configuration after validating candidate storage,
 * swapping state, and retiring previous storage.
 * 후보 저장소를 검증하고 상태를 교체한 뒤 이전 저장소를 종료해 활성 설정을 교체한다.
 */
async function replaceConfiguration(
  state: StorageRuntimeState,
  vendor: SqlVendor,
  params: VendorConnectionParams,
  options?: { migrate?: boolean },
): Promise<DbConfigResponse> {
  if (!SUPPORTED_VENDOR_NAMES.includes(vendor)) {
    throw new StoragePayloadError(`Unsupported vendor: ${vendor}`);
  }
  const normalized = parseVendorParams(normalizeVendorParams(vendor, params));
  if (!parseBooleanFlag(isVendorConfigComplete(vendor, normalized))) {
    throw new StoragePayloadError(
      "Required connection parameters are missing",
    );
  }

  const candidateStorage = await instantiateVendorStorage(vendor, normalized, {
    poolMax: normalized.poolMax || 10,
  });
  await validateReplacementStorage(state, candidateStorage, vendor);
  const previousStored = parseStoredDbConfig(readStoredDbConfig(state.savePath));
  await persistReplacementConfiguration(state, {
    vendor,
    normalized,
    previousStored,
    candidateStorage,
  });

  const previousStorage = state.postgresStorage;
  state.postgresStorage = candidateStorage;
  state.dbVendor = vendor;
  state.storageManagedByEnvironment = parseBooleanFlag(
    isStorageManagedByEnvironment(vendor),
  );
  setPrimaryStorageRuntime(state, "ready");
  await retirePreviousStorage(previousStorage);

  if (options?.migrate === true) {
    console.warn(
      "[db-config] Legacy database.bin migration is no longer available; restore a local backup instead.",
    );
  }

  const response = buildDbConfigResponse(state);
  try {
    const snapshot = await state.postgresStorage.getState();
    response.revision = snapshot.revision;
    response.initialized = snapshot.initialized;
  } catch {
    /* Storage metadata unavailable; keep the last known values. */
  }
  return response;
}

/** Assembles the public storage runtime facade over a state object. 상태 객체 위에 공개 저장소 런타임 파사드를 조립한다. */
function createRuntimeFacade(
  state: StorageRuntimeState,
  bootstrap: BootstrapHints,
): StorageRuntime {
  return {
    savePath: state.savePath,
    getStorage: () => state.postgresStorage,
    setStorage: (storage) => {
      state.postgresStorage = storage;
    },
    getVendor: () => state.dbVendor,
    isManagedByEnvironment: () => state.storageManagedByEnvironment,
    getServerConfig: () => ({ ...state.postgresServerConfig }),
    isReady: () => isStorageReady(state),
    isAssetStorageInitialized: () => state.assetStorageInitialized,
    markAssetStorageInitialized: () => {
      state.assetStorageInitialized = true;
    },
    getRuntimeResponse: () => getRuntimeResponse(state),
    initialize: (storage, vendor, operation) =>
      initializeStorage(state, storage, vendor, operation),
    createFailure: createPrimaryStorageFailure,
    getDbConfigResponse: () => buildDbConfigResponse(state),
    getPostgresConfigResponse: () => getPostgresConfigResponse(state),
    persistPostgresServerConfig: (config) =>
      persistPostgresServerConfig(state.postgresConfigPath, config),
    persistBootstrapConfiguration: async () => {
      if (!bootstrap.managedByEnvironment && !bootstrap.configExists && bootstrap.bootstrapUrl) {
        await persistPostgresServerConfig(
          state.postgresConfigPath,
          state.postgresServerConfig,
        );
      }
    },
    replaceConfiguration: (vendor, params, options) =>
      replaceConfiguration(state, vendor, params, options),
    validatePostgresConnectionString,
    normalizePostgresPoolMax,
    maskPostgresConnectionString,
  };
}

/**
 * Creates and owns primary SQL storage, its connection configuration, and the
 * startup/recovery state exposed to the API.
 * 기본 SQL 저장소, 연결 설정, API에 노출되는 시작/복구 상태를 생성하고 소유한다.
 *
 * @param savePath - Server data directory. 서버 데이터 디렉터리.
 * @returns Storage runtime facade. 저장소 런타임 파사드.
 */
export async function createStorageRuntime(
  savePath: string,
): Promise<StorageRuntime> {
  const startup = readStorageStartupSettings();
  const postgresConfigPath = path.join(savePath, "__postgres_config.json");
  const managedByEnvironment = Boolean(process.env.DATABASE_URL);
  const configExists = existsSync(postgresConfigPath);
  const bootstrapUrl = process.env.HAEJEOK_POSTGRES_BOOTSTRAP_URL || "";
  const storedConfig = readStoredPostgresConfig(postgresConfigPath);
  const envPoolMax = Number.parseInt(
    process.env.HAEJEOK_POSTGRES_POOL_MAX || "10",
    10,
  );
  const poolMax =
    Number.isSafeInteger(envPoolMax) && envPoolMax > 0 ? envPoolMax : 10;
  const postgresServerConfig = resolveInitialPostgresServerConfig({
    managedByEnvironment,
    configExists,
    bootstrapUrl,
    storedConfig,
    poolMax,
  });
  const created = await createServerStorage(savePath, {
    postgresConfig: postgresServerConfig,
  });
  const initialStoredConfig = parseStoredDbConfig(readStoredDbConfig(savePath));
  const initiallyConfigured =
    created.storage.isEnabled() ||
    Boolean(
      postgresServerConfig.enabled && postgresServerConfig.connectionString,
    ) ||
    Boolean(initialStoredConfig.enabled && initialStoredConfig.vendor);
  const state: StorageRuntimeState = {
    savePath,
    postgresConfigPath,
    startup,
    dbVendor: created.vendor,
    storageManagedByEnvironment: parseBooleanFlag(
      isStorageManagedByEnvironment(created.vendor),
    ),
    postgresServerConfig,
    postgresStorage: created.storage,
    runtime: {
      status: initiallyConfigured ? "starting" : "unconfigured",
      vendor: created.vendor,
      error: null,
      attemptStartedAt: null,
      readyAt: null,
    },
    attempt: null,
    assetStorageInitialized: false,
  };
  return createRuntimeFacade(state, {
    managedByEnvironment,
    configExists,
    bootstrapUrl,
  });
}