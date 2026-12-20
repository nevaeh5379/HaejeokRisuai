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
import { parseJsonObject } from "../../../../shared/protocol/jsonValue.ts";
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

/** One in-flight primary storage initialization attempt. 진행 중인 기본 저장소 초기화 시도 하나입니다. */
interface PrimaryStorageAttempt {
  storage: ServerSqlStorage;
  rawPromise: Promise<boolean>;
  guardedPromise: Promise<boolean>;
}

/** Startup settings snapshot shared by every runtime stage. 모든 런타임 단계가 공유하는 시작 설정 스냅샷입니다. */
type StorageStartupSettings = ReturnType<typeof readStorageStartupSettings>;

/** Mutable state owned by one storage runtime facade. 하나의 저장소 런타임 파사드가 소유하는 가변 상태입니다. */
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

/** Bootstrap hints needed to persist the initial PostgreSQL config. 최초 PostgreSQL 설정을 저장하는 데 필요한 부팅 힌트입니다. */
interface BootstrapHints {
  managedByEnvironment: boolean;
  configExists: boolean;
  bootstrapUrl: string;
}

/**
 * Reads the legacy `__postgres_config.json` file into a typed config.
 * 레거시 `__postgres_config.json` 파일을 타입 지정 설정으로 읽습니다.
 */
function readStoredPostgresConfig(configPath: string): PostgresServerConfig {
  if (!existsSync(configPath)) {
    return { enabled: false, connectionString: "", poolMax: 10 };
  }
  try {
    const parsed = parseJsonObject(
      JSON.parse(readFileSync(configPath, "utf8")),
    );
    if (!parsed) {
      return { enabled: false, connectionString: "", poolMax: 10 };
    }
    const connectionString = parsed.connectionString;
    const poolMax = parsed.poolMax;
    return {
      enabled: parsed.enabled === true,
      connectionString:
        typeof connectionString === "string" ? connectionString : "",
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
 * 환경 변수, 부팅 URL, 저장된 레거시 설정에서 최초 PostgreSQL 서버 설정을
 * 해석합니다.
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
      enabled: process.env.RISU_POSTGRES_ENABLED !== "false",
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

/**
 * Validates a PostgreSQL connection string payload.
 * PostgreSQL 연결 문자열 페이로드를 검증합니다.
 */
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

/** Identity mask kept for legacy response parity. 레거시 응답 일관성을 위해 유지하는 항등 마스킹입니다. */
function maskPostgresConnectionString(value: string): string {
  return value || "";
}

/**
 * Validates a PostgreSQL pool size payload.
 * PostgreSQL 풀 크기 페이로드를 검증합니다.
 */
function normalizePostgresPoolMax(value: unknown): number {
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new StoragePayloadError(
      "PostgreSQL pool size must be an integer from 1 to 100",
    );
  }
  return parsed;
}

/**
 * Builds the API failure record for one primary storage error.
 * 하나의 기본 저장소 오류에 대한 API 실패 레코드를 만듭니다.
 */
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

/**
 * Builds the masked params view for the PostgreSQL vendor.
 * PostgreSQL 벤더에 대한 마스킹된 파라미터 뷰를 만듭니다.
 */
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

/**
 * Builds the masked params view for the Oracle vendor.
 * Oracle 벤더에 대한 마스킹된 파라미터 뷰를 만듭니다.
 */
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

/**
 * Builds the masked params view for the Azure vendor.
 * Azure 벤더에 대한 마스킹된 파라미터 뷰를 만듭니다.
 */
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

/**
 * Dispatches the masked params builder for the effective vendor.
 * 유효 벤더에 따라 마스킹된 파라미터 생성기를 분기합니다.
 */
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

/**
 * Updates the exposed primary storage runtime state.
 * 노출되는 기본 저장소 런타임 상태를 갱신합니다.
 */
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

/**
 * Returns a response-safe copy of the runtime state.
 * 런타임 상태의 응답 안전 사본을 반환합니다.
 */
function getRuntimeResponse(state: StorageRuntimeState): PrimaryStorageRuntime {
  return { ...state.runtime };
}

/**
 * Reports whether the primary storage runtime is ready.
 * 기본 저장소 런타임이 준비되었는지 보고합니다.
 */
function isStorageReady(state: StorageRuntimeState): boolean {
  return state.runtime.status === "ready";
}

/**
 * Runs one storage initialization, aborting a stale restore for the primary
 * storage once asset storage has been initialized.
 * 저장소 초기화 한 번을 수행하고, 자산 저장소 초기화 이후 기본 저장소의
 * 오래된 복원을 중단합니다.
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

/**
 * Records the outcome of a successful initialization settlement.
 * 성공한 초기화 정산의 결과를 기록합니다.
 */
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

/**
 * Records a failed initialization for the primary storage.
 * 기본 저장소의 실패한 초기화를 기록합니다.
 */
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
 * Initializes one storage behind the startup stage guard, reusing an
 * in-flight attempt for the same storage instance.
 * 시작 단계 가드 뒤에서 저장소 하나를 초기화하고, 동일한 저장소 인스턴스에
 * 대한 진행 중 시도를 재사용합니다.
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

/**
 * Atomically persists the legacy PostgreSQL server config file.
 * 레거시 PostgreSQL 서버 설정 파일을 원자적으로 저장합니다.
 */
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

/**
 * Builds the generic DB config response from stored and runtime state.
 * 저장된 상태와 런타임 상태로부터 범용 DB 설정 응답을 만듭니다.
 */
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

/**
 * Builds the legacy PostgreSQL config response.
 * 레거시 PostgreSQL 설정 응답을 만듭니다.
 */
async function getPostgresConfigResponse(
  state: StorageRuntimeState,
): Promise<LegacyObject> {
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
 * restore queue, closing the candidate when validation fails.
 * 시작 단계 안에서 교체 저장소를 검증하고 복원 큐를 중단하며, 검증 실패 시
 * 후보를 종료합니다.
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
 * Persists a replacement configuration, rolling back the stored config,
 * the PostgreSQL config, and the candidate storage on failure.
 * 교체 설정을 저장하고, 실패 시 저장된 설정, PostgreSQL 설정, 후보
 * 저장소를 롤백합니다.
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

/**
 * Closes the previous storage after a swap, warning without throwing.
 * 교체 후 이전 저장소를 종료하고, 던지지 않고 경고합니다.
 */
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
 * Replaces the active configuration after validating a candidate storage,
 * swapping state, and retiring the previous storage.
 * 후보 저장소를 검증하고 상태를 교체한 뒤 이전 저장소를 종료하여 활성
 * 설정을 교체합니다.
 */
async function replaceConfiguration(
  state: StorageRuntimeState,
  vendor: SqlVendor,
  params: LegacyObject,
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

/**
 * Assembles the public storage runtime facade over one state object.
 * 하나의 상태 객체 위에서 공개 저장소 런타임 파사드를 조립합니다.
 */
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
  const startup = readStorageStartupSettings();
  const postgresConfigPath = path.join(savePath, "__postgres_config.json");
  const managedByEnvironment = Boolean(process.env.DATABASE_URL);
  const configExists = existsSync(postgresConfigPath);
  const bootstrapUrl = process.env.RISU_POSTGRES_BOOTSTRAP_URL || "";
  const storedConfig = readStoredPostgresConfig(postgresConfigPath);
  const envPoolMax = Number.parseInt(
    process.env.RISU_POSTGRES_POOL_MAX || "10",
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