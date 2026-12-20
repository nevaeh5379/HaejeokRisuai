import {
  isVendorConfigComplete,
  loadAzureEnvFile,
  loadOracleEnvFile,
  normalizeBackupConfigSection,
  normalizeVendorParams,
  readStoredDbConfig,
  resolveVendor,
  StoragePayloadError,
  writeStoredDbConfig,
} from "./storageConfig.ts";
import { readStorageStartupSettings } from "../http/startupDiagnostics.ts";
import {
  loadMssql,
  loadOracle,
  loadPostgres,
} from "../util/runtimeModules.ts";
import type { GetConnectionOptions } from "oracledb";
import type { ServerSqlStorage, SqlVendor } from "../serverTypes.ts";
import type { PostgresServerConfig } from "./storageRuntime.ts";
import {
  describeThrownError,
  parseBackupSection,
  parseBooleanFlag,
  parseStoredDbConfig,
  parseVendor,
  parseVendorParams,
  type BackupSection,
  type VendorConnectionParams,
} from "./storageConfigParsing.ts";

export * from "./storageConfig.ts";

/** Error raised when the Azure SQL driver is requested before migration. */
const AZURE_DRIVER_NOT_MIGRATED =
  "Azure SQL storage driver has not been migrated to ISqlStorage yet.";

/** Error raised when the Oracle driver is requested before migration. */
const ORACLE_DRIVER_NOT_MIGRATED =
  "Oracle storage driver has not been migrated to ISqlStorage yet.";

/** Result of one vendor connection test. 벤더 연결 테스트 한 번의 결과입니다. */
export interface ConnectionTestResult {
  success: boolean;
  error?: string;
}

/** Input accepted when applying a backup configuration. 백업 설정 적용 시 받는 입력입니다. */
export interface BackupConfigInput {
  vendor: SqlVendor;
  params: VendorConnectionParams;
  mirroring: { enabled: boolean };
  snapshot: { enabled: boolean; intervalMinutes: unknown };
}

/** Backup configuration applied together with its storage instance. 저장소 인스턴스와 함께 적용된 백업 설정입니다. */
export interface AppliedBackupConfig {
  backup: BackupSection;
  storage: ServerSqlStorage;
}

/** Options accepted by the server storage factory. 서버 저장소 팩토리가 받는 옵션입니다. */
export interface ServerStorageOptions {
  vendor?: string;
  postgresConfig?: PostgresServerConfig | null;
}

/** Storage instance and resolved vendor returned by the factory. 팩토리가 반환하는 저장소 인스턴스와 결정된 벤더입니다. */
export interface ServerStorageResult {
  vendor: SqlVendor;
  storage: ServerSqlStorage;
}

/** Options accepted by the generic storage driver factory. 범용 저장소 드라이버 팩토리가 받는 옵션입니다. */
export interface StorageDriverOptions {
  vendor?: string;
  connectionString?: string;
  poolMax?: number;
}

/** Input accepted when applying the primary DB configuration. 기본 DB 설정 적용 시 받는 입력입니다. */
export interface DbConfigInput {
  vendor?: string;
  params?: VendorConnectionParams;
  enabled?: boolean;
}

/**
 * Creates one vendor storage instance from explicit parameters (primary and
 * backup configurations share this path).
 * 명시적 파라미터로 벤더별 저장소 인스턴스를 생성합니다(기본/백업 설정 공용 경로).
 */
export async function instantiateVendorStorage(
  vendor?: SqlVendor,
  params: VendorConnectionParams = {},
  options: { poolMax?: number } = {},
): Promise<ServerSqlStorage> {
  const poolMax =
    typeof options.poolMax === "number" &&
    Number.isSafeInteger(options.poolMax) &&
    options.poolMax > 0
      ? options.poolMax
      : 10;
  if (vendor === "azure") {
    throw new Error(AZURE_DRIVER_NOT_MIGRATED);
  }
  if (vendor === "oracle") {
    throw new Error(ORACLE_DRIVER_NOT_MIGRATED);
  }
  const { PostgresStorage } = await import(
    "../../../../drivers/postgres/storage.ts"
  );
  const connectionString = params.connectionString || "";
  return new PostgresStorage(connectionString, poolMax);
}

/**
 * Applies a backup configuration: records the backup section in the config
 * file, then returns a fresh backup storage instance. Callers (server.cjs)
 * run storage.initialize() together with the connection check.
 * 백업 설정을 적용합니다: 설정 파일에 backup 섹션을 기록한 뒤 새로운 백업
 * 저장소 인스턴스를 반환합니다. storage.initialize()는 호출자(server.cjs)가
 * 연결 확인과 함께 수행합니다.
 */
export async function applyBackupConfig(
  savePath: string,
  { vendor, params, mirroring, snapshot }: BackupConfigInput,
): Promise<AppliedBackupConfig> {
  const normalized = parseVendorParams(normalizeVendorParams(vendor, params));
  const complete = parseBooleanFlag(isVendorConfigComplete(vendor, normalized));
  const backupConfig = parseBackupSection(
    complete
      ? normalizeBackupConfigSection({
          vendor,
          enabled: true,
          poolMax: normalized.poolMax,
          params: normalized,
          mirroring,
          snapshot,
        })
      : null,
  );
  const stored = parseStoredDbConfig(readStoredDbConfig(savePath));
  writeStoredDbConfig(savePath, {
    vendor: stored.vendor,
    enabled: stored.enabled,
    poolMax: stored.poolMax,
    params: stored.params,
    backup: backupConfig,
  });
  if (!backupConfig) {
    throw new StoragePayloadError(
      "Required backup connection parameters are missing",
    );
  }
  const storage = await instantiateVendorStorage(vendor, normalized, {
    poolMax: backupConfig.poolMax,
  });
  return { backup: backupConfig, storage };
}

/**
 * Tests one PostgreSQL connection with a dedicated single-connection pool,
 * running only `SELECT 1` so schema creation is never triggered.
 * 전용 단일 연결 풀로 PostgreSQL 연결을 테스트하며, 스키마 생성을 유발하지
 * 않도록 `SELECT 1`만 수행합니다.
 */
async function testPostgresConnection(
  params: VendorConnectionParams,
  connectTimeoutMs: number,
): Promise<ConnectionTestResult> {
  const { Pool } = await loadPostgres();
  const pool = new Pool({
    connectionString: params.connectionString,
    max: 1,
    application_name: "risuai-test",
    connectionTimeoutMillis: connectTimeoutMs,
  });
  try {
    await pool.query("SELECT 1");
    return { success: true };
  } finally {
    await pool.end().catch(() => {});
  }
}

/** Oracle connection options including wallet fields beyond the driver typings. */
interface OracleTestConnectionOptions extends GetConnectionOptions {
  configDir?: string;
  walletLocation?: string;
  walletPassword?: string;
}

/**
 * Tests one Oracle connection with a temporary connection.
 * 임시 연결로 Oracle 연결 하나를 테스트합니다.
 */
async function testOracleConnection(
  params: VendorConnectionParams,
): Promise<ConnectionTestResult> {
  const oracledb = await loadOracle();
  const connectionOptions: OracleTestConnectionOptions = {
    user: params.user,
    password: params.password,
    connectString: params.tnsAlias,
    configDir: params.walletPath,
    walletLocation: params.walletPath,
    walletPassword: params.walletPassword,
  };
  const conn = await oracledb.getConnection(connectionOptions);
  try {
    await conn.execute("SELECT 1 FROM dual");
    return { success: true };
  } finally {
    try {
      await conn.close();
    } catch {
      /* Close failures are not surfaced; the test itself already ran. */
    }
  }
}

/**
 * Tests one Azure SQL connection with a temporary single-connection pool.
 * 임시 단일 연결 풀로 Azure SQL 연결 하나를 테스트합니다.
 */
async function testAzureConnection(
  params: VendorConnectionParams,
  connectTimeoutMs: number,
): Promise<ConnectionTestResult> {
  const sql = await loadMssql();
  const pool = new sql.ConnectionPool({
    server: params.server || "",
    port: params.port || 1433,
    database: params.database,
    user: params.user,
    password: params.password,
    connectionTimeout: connectTimeoutMs,
    requestTimeout: 10000,
    options: {
      encrypt: true,
      trustServerCertificate: true,
      enableArithAbort: true,
    },
    pool: { max: 1, min: 0, idleTimeoutMillis: 30000 },
  });
  try {
    await pool.connect();
    await pool.request().query("SELECT 1");
    return { success: true };
  } finally {
    try {
      await pool.close();
    } catch {
      /* Close failures are not surfaced; the test itself already ran. */
    }
  }
}

/**
 * Per-vendor connection test: builds a temporary instance and never throws;
 * failures are reported as `{ success, error }`.
 * 벤더별 연결 테스트: 임시 인스턴스를 만들어 시도하고, 던지지 않고
 * `{ success, error }` 형태로 실패를 보고합니다.
 */
export async function testConnection(
  vendor?: SqlVendor,
  rawParams: object = {},
): Promise<ConnectionTestResult> {
  const params = parseVendorParams(normalizeVendorParams(vendor, rawParams));
  const startupSettings = readStorageStartupSettings();
  if (!parseBooleanFlag(isVendorConfigComplete(vendor, params))) {
    return {
      success: false,
      error: "Required connection parameters are missing",
    };
  }
  try {
    if (vendor === "postgres") {
      return await testPostgresConnection(
        params,
        startupSettings.connectTimeoutMs,
      );
    }
    if (vendor === "oracle") {
      return await testOracleConnection(params);
    }
    if (vendor === "azure") {
      return await testAzureConnection(
        params,
        startupSettings.connectTimeoutMs,
      );
    }
    return { success: false, error: `Unsupported vendor: ${vendor}` };
  } catch (error) {
    return { success: false, error: describeThrownError(error) };
  }
}

/**
 * Mirrors normalized PostgreSQL parameters into environment variables.
 * 정규화된 PostgreSQL 파라미터를 환경 변수에 반영합니다.
 */
function applyPostgresEnvOverrides(normalized: VendorConnectionParams): void {
  if (normalized.connectionString) {
    process.env.DATABASE_URL = normalized.connectionString;
  }
}

/**
 * Mirrors normalized Oracle parameters into environment variables.
 * 정규화된 Oracle 파라미터를 환경 변수에 반영합니다.
 */
function applyOracleEnvOverrides(normalized: VendorConnectionParams): void {
  if (normalized.user) process.env.ORACLE_USER = normalized.user;
  if (normalized.password) {
    process.env.ORACLE_USER_PASSWORD = normalized.password;
  }
  if (normalized.tnsAlias) process.env.ORACLE_TNS_ALIAS = normalized.tnsAlias;
  if (normalized.walletPath) {
    process.env.ORACLE_WALLET_PATH = normalized.walletPath;
  }
  if (normalized.walletPassword) {
    process.env.ORACLE_WALLET_PASSWORD = normalized.walletPassword;
  }
  if (normalized.poolMax) {
    process.env.ORACLE_POOL_MAX = String(normalized.poolMax);
  }
}

/**
 * Mirrors normalized Azure parameters into environment variables.
 * 정규화된 Azure 파라미터를 환경 변수에 반영합니다.
 */
function applyAzureEnvOverrides(normalized: VendorConnectionParams): void {
  if (normalized.server) process.env.AZURE_HOST = normalized.server;
  if (normalized.database) process.env.AZURE_DATABASE = normalized.database;
  if (normalized.user) process.env.AZURE_USERNAME = normalized.user;
  if (normalized.password) process.env.AZURE_PASSWORD = normalized.password;
  if (normalized.port) process.env.AZURE_PORT = String(normalized.port);
  if (normalized.poolMax) {
    process.env.AZURE_POOL_MAX = String(normalized.poolMax);
  }
}

/**
 * Dispatches environment mirroring for the resolved vendor.
 * 결정된 벤더에 따라 환경 변수 반영을 분기합니다.
 */
function applyVendorEnvOverrides(
  vendor: string | undefined,
  normalized: VendorConnectionParams,
): void {
  if (vendor === "postgres") {
    applyPostgresEnvOverrides(normalized);
    return;
  }
  if (vendor === "oracle") {
    applyOracleEnvOverrides(normalized);
    return;
  }
  if (vendor === "azure") {
    applyAzureEnvOverrides(normalized);
  }
}

/**
 * Applies the primary DB configuration: persists it to the config file,
 * mirrors it into environment variables, and returns a fresh storage.
 * 기본 DB 설정을 적용합니다: 설정 파일에 저장하고 환경 변수에 반영한 뒤
 * 새로운 저장소 인스턴스를 반환합니다.
 */
export async function applyDbConfig(
  savePath: string,
  { vendor, params, enabled }: DbConfigInput,
): Promise<ServerStorageResult> {
  const normalized = parseVendorParams(normalizeVendorParams(vendor, params));
  const complete = parseBooleanFlag(isVendorConfigComplete(vendor, normalized));
  const finalEnabled = enabled !== false && complete;
  writeStoredDbConfig(savePath, {
    vendor,
    enabled: finalEnabled,
    poolMax: normalized.poolMax || 10,
    params: normalized,
  });
  // 환경 변수에도 반영 (createServerStorage가 환경 변수를 읽으므로)
  applyVendorEnvOverrides(vendor, normalized);
  // 신규 인스턴스 반환
  return createServerStorage(savePath, { vendor, postgresConfig: null });
}

/**
 * Factory: creates a storage instance for the resolved vendor.
 * 팩토리: 결정된 벤더에 따른 저장소 인스턴스를 생성합니다.
 */
export async function createStorageDriver(
  options: StorageDriverOptions = {},
): Promise<ServerSqlStorage> {
  const vendor = parseVendor(resolveVendor(options));
  if (vendor === "azure") {
    throw new Error(AZURE_DRIVER_NOT_MIGRATED);
  }
  if (vendor === "oracle") {
    throw new Error(ORACLE_DRIVER_NOT_MIGRATED);
  }
  const { PostgresStorage } = await import(
    "../../../../drivers/postgres/storage.ts"
  );
  const connectionString = options.connectionString || "";
  const poolMax = options.poolMax ?? 10;
  return new PostgresStorage(connectionString, poolMax);
}

/**
 * Resolves the startup branch that decides which vendor config wins.
 * 시작 시 어떤 벤더 설정이 우선이 되는지 결정하는 분기를 해석합니다.
 */
type StorageBranch = "azure" | "oracle" | "postgres" | "default";

/**
 * Detects Azure environment variables that imply an Azure-only deployment.
 * Azure 전용 배포를 암시하는 Azure 환경 변수를 감지합니다.
 */
function isAzureEnvDetected(): boolean {
  return Boolean(
    (process.env.AZURE_HOST || process.env.AZURE_DATABASE) &&
      !process.env.DATABASE_URL &&
      !process.env.ORACLE_TNS_ALIAS,
  );
}

/**
 * Detects Oracle environment variables that imply an Oracle-only deployment.
 * Oracle 전용 배포를 암시하는 Oracle 환경 변수를 감지합니다.
 */
function isOracleEnvDetected(): boolean {
  return Boolean(process.env.ORACLE_TNS_ALIAS && !process.env.DATABASE_URL);
}

/**
 * Detects any signal that requests the PostgreSQL branch.
 * PostgreSQL 분기를 요청하는 모든 신호를 감지합니다.
 */
function isPostgresConfigRequested(
  explicitVendor: string | undefined,
  postgresConfig: PostgresServerConfig | null,
  storedVendor: string | null,
  storedConnectionString: string | undefined,
): boolean {
  return Boolean(
    explicitVendor === "postgres" ||
      process.env.DATABASE_URL ||
      (postgresConfig !== null && postgresConfig.enabled) ||
      (storedVendor === "postgres" && storedConnectionString),
  );
}

/**
 * Resolves the startup branch from explicit vendor, stored config, and env.
 * 명시적 벤더, 저장된 설정, 환경 변수로부터 시작 분기를 해석합니다.
 */
function resolveStorageBranch(
  explicitVendor: string | undefined,
  stored: { vendor: string | null; params: VendorConnectionParams },
  postgresConfig: PostgresServerConfig | null,
): StorageBranch {
  if (
    explicitVendor === "azure" ||
    (!explicitVendor && isAzureEnvDetected())
  ) {
    return "azure";
  }
  if (
    explicitVendor === "oracle" ||
    (!explicitVendor && isOracleEnvDetected())
  ) {
    return "oracle";
  }
  if (
    isPostgresConfigRequested(
      explicitVendor,
      postgresConfig,
      stored.vendor,
      stored.params.connectionString,
    )
  ) {
    return "postgres";
  }
  if (stored.vendor === "azure") return "azure";
  if (stored.vendor === "oracle") return "oracle";
  return "default";
}

/**
 * Reads the default PostgreSQL pool size from the environment.
 * 환경 변수에서 기본 PostgreSQL 풀 크기를 읽습니다.
 */
function readDefaultPoolMax(): number {
  const parsed = Number.parseInt(
    process.env.RISU_POSTGRES_POOL_MAX || "10",
    10,
  );
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 10;
}

/**
 * Resolves the PostgreSQL pool size for the chosen startup branch.
 * 선택된 시작 분기에 대한 PostgreSQL 풀 크기를 해석합니다.
 */
function resolvePostgresPoolMax(
  branch: StorageBranch,
  stored: { vendor: string | null; params: VendorConnectionParams },
  postgresConfig: PostgresServerConfig | null,
): number {
  const envPoolMax = readDefaultPoolMax();
  if (branch !== "postgres") {
    return postgresConfig ? postgresConfig.poolMax : envPoolMax;
  }
  if (postgresConfig && postgresConfig.enabled) {
    return postgresConfig.poolMax || envPoolMax;
  }
  if (stored.vendor === "postgres" && stored.params.connectionString) {
    return stored.params.poolMax || envPoolMax;
  }
  return envPoolMax;
}

/**
 * Resolves the PostgreSQL connection string with the legacy priority:
 * postgresConfig > stored params > environment.
 * 레거시 우선순위(postgresConfig > 저장된 파라미터 > 환경 변수)로
 * PostgreSQL 연결 문자열을 해석합니다.
 */
function resolvePostgresConnectionString(
  postgresConfig: PostgresServerConfig | null,
  stored: { vendor: string | null; params: VendorConnectionParams },
): string {
  if (postgresConfig && postgresConfig.enabled) {
    return postgresConfig.connectionString;
  }
  if (stored.vendor === "postgres" && stored.params.connectionString) {
    return stored.params.connectionString;
  }
  return process.env.DATABASE_URL || "";
}

/**
 * Picks the not-migrated error message for the resolved vendor branch.
 * 결정된 벤더 분기에 대한 미마이그레이션 오류 메시지를 선택합니다.
 */
function vendorNotMigratedMessage(branch: "azure" | "oracle"): string {
  return branch === "azure"
    ? AZURE_DRIVER_NOT_MIGRATED
    : ORACLE_DRIVER_NOT_MIGRATED;
}

/**
 * Creates the primary storage instance at server boot (called from
 * server.cjs). Priority: explicit options.vendor > __db_config.json >
 * environment detection > default postgres.
 * 서버 부팅 시 기본 저장소 인스턴스를 생성합니다(server.cjs에서 호출).
 * 우선순위: 명시적 options.vendor > __db_config.json > 환경 변수 감지 > 기본 postgres.
 */
export async function createServerStorage(
  savePath?: string,
  options: ServerStorageOptions = {},
): Promise<ServerStorageResult> {
  // 환경 파일 로딩
  loadAzureEnvFile();
  loadOracleEnvFile();

  const stored = parseStoredDbConfig(readStoredDbConfig(savePath));
  const explicitVendor =
    options.vendor || process.env.DB_VENDOR || stored.vendor || undefined;
  const postgresConfig = options.postgresConfig ?? null;
  const branch = resolveStorageBranch(explicitVendor, stored, postgresConfig);
  if (branch === "azure" || branch === "oracle") {
    throw new Error(vendorNotMigratedMessage(branch));
  }
  const poolMax = resolvePostgresPoolMax(branch, stored, postgresConfig);
  const { PostgresStorage } = await import(
    "../../../../drivers/postgres/storage.ts"
  );
  const connectionString = resolvePostgresConnectionString(
    postgresConfig,
    stored,
  );
  return {
    vendor: "postgres",
    storage: new PostgresStorage(connectionString, poolMax),
  };
}