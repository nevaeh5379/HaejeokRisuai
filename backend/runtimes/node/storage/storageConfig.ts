// Storage Driver abstraction layer: PostgreSQL/Oracle/Azure behind one interface.
// Storage Driver 추상화 레이어: PostgreSQL/Oracle/Azure를 동일한 인터페이스 뒤에서 제공합니다.
// server.cjs uses this factory to pick the implementation by vendor.
// server.cjs는 이 팩토리를 통해 벤더에 따른 구현체를 사용합니다.

import * as fs from "fs";
import * as path from "path";
import { SQL_DATABASE_VENDORS } from "../../../../shared/protocol/storageConfig.ts";
import { parseJsonObject } from "../../../../shared/protocol/jsonValue.ts";
import { objectProperty } from "../../../../shared/protocol/objectProperty.ts";
import {
  StorageRevisionConflictError,
  StoragePayloadError,
} from "../../../../drivers/common/storageErrors.ts";
import {
  describeThrownError,
  parseStoredDbConfig,
  parseVendor,
  parseVendorParams,
  type BackupSection,
  type StoredDbConfig,
  type VendorConnectionParams,
} from "./storageConfigParsing.ts";

const __dirname = import.meta.dirname;

// Supported vendor list. 지원되는 벤더 목록입니다.
const SUPPORTED_VENDORS: readonly string[] = [...SQL_DATABASE_VENDORS];

/** Typed shape of the Azure SQL settings read from environment variables. 환경 변수에서 읽은 Azure SQL 설정의 타입 지정 형태입니다. */
export interface AzureEnvConfig {
  server: string;
  database: string;
  user: string;
  password: string;
  port: number;
  poolMax: number;
}

/** Typed shape of the Oracle settings read from environment variables. 환경 변수에서 읽은 Oracle 설정의 타입 지정 형태입니다. */
export interface OracleEnvConfig {
  user: string;
  password: string;
  tnsAlias: string;
  walletPath: string;
  walletPassword: string;
  poolMax: number;
}

/** Config payload accepted by `writeStoredDbConfig`. `writeStoredDbConfig`가 받아들이는 설정 페이로드입니다. */
export interface StoredDbConfigInput {
  vendor?: string | null;
  enabled?: boolean;
  poolMax?: number;
  params?: VendorConnectionParams;
  backup?: BackupSection | null;
}

// Vendor resolution priority:
// 1. explicit options.vendor
// 2. environment variable DB_VENDOR
// 3. environment variables AZURE_HOST / AZURE_DATABASE present -> azure
// 4. environment variable ORACLE_TNS_ALIAS present -> oracle
// 5. environment variable DATABASE_URL present -> postgres
// 6. default postgres
// 벤더 결정 우선순위:
// 1. 명시적 options.vendor
// 2. 환경 변수 DB_VENDOR
// 3. 환경 변수 AZURE_HOST / AZURE_DATABASE 존재 시 azure
// 4. 환경 변수 ORACLE_TNS_ALIAS 존재 시 oracle
// 5. 환경 변수 DATABASE_URL 존재 시 postgres
// 6. 기본값 postgres
function resolveVendor(options: { vendor?: string } = {}): string {
  if (options.vendor && SUPPORTED_VENDORS.includes(options.vendor)) {
    return options.vendor;
  }

  if (
    process.env.DB_VENDOR &&
    SUPPORTED_VENDORS.includes(process.env.DB_VENDOR)
  ) {
    return process.env.DB_VENDOR;
  }

  if (process.env.AZURE_HOST || process.env.AZURE_DATABASE) return "azure";

  if (process.env.ORACLE_TNS_ALIAS) return "oracle";

  if (process.env.DATABASE_URL) return "postgres";

  return "postgres";
}

/**
 * Applies one env-file line to `process.env` when the key is unset.
 * 키가 설정되지 않은 경우 env 파일 한 줄을 `process.env`에 적용합니다.
 */
function applyEnvLine(line: string): void {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#")) return;
  const eqIdx = trimmed.indexOf("=");
  if (eqIdx <= 0) return;
  const key = trimmed.slice(0, eqIdx).trim();
  let value = trimmed.slice(eqIdx + 1).trim();
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1);
  }

  if (!(key in process.env)) process.env[key] = value;
}

/**
 * Loads one vendor env file from the candidate paths, returning the path used.
 * 후보 경로에서 하나의 벤더 env 파일을 로드하고 사용된 경로를 반환합니다.
 */
function loadVendorEnvFile(
  filename: string,
  customPath?: string | null,
): string | null {
  const envCandidates: string[] = customPath
    ? [customPath]
    : [
        path.join(__dirname, filename),
        path.join(process.cwd(), filename),
        path.join(__dirname, "../..", filename),
      ];
  for (const envPath of envCandidates) {
    if (!fs.existsSync(envPath)) continue;
    const content = fs.readFileSync(envPath, "utf8");
    for (const line of content.split("\n")) {
      applyEnvLine(line);
    }
    return envPath;
  }
  return null;
}

// Load Azure SQL settings from the environment (.env.azure auto-loaded).
// 환경에서 Azure SQL 설정 로딩 (.env.azure 자동 로딩 포함).
function loadAzureEnvFile(customPath?: string | null): string | null {
  return loadVendorEnvFile(".env.azure", customPath);
}

// Build the Azure SQL settings object from environment variables.
// 환경 변수에서 Azure SQL 설정 객체를 생성합니다.
function readAzureConfigFromEnv(): AzureEnvConfig {
  return {
    server: process.env.AZURE_HOST || "",
    database: process.env.AZURE_DATABASE || "",
    user: process.env.AZURE_USERNAME || "",
    password: process.env.AZURE_PASSWORD || "",
    port: parseInt(process.env.AZURE_PORT || "1433", 10),
    poolMax: parseInt(process.env.AZURE_POOL_MAX || "10", 10),
  };
}

// Load Oracle settings from the environment (.env.oracle auto-loaded).
// 환경에서 Oracle 설정 로딩 (.env.oracle 자동 로딩 포함).
function loadOracleEnvFile(customPath?: string | null): string | null {
  return loadVendorEnvFile(".env.oracle", customPath);
}

// Build the Oracle settings object from environment variables.
// 환경 변수에서 Oracle 설정 객체를 생성합니다.
function readOracleConfigFromEnv(): OracleEnvConfig {
  return {
    user: process.env.ORACLE_USER || "",
    password: process.env.ORACLE_USER_PASSWORD || "",
    tnsAlias: process.env.ORACLE_TNS_ALIAS || "",
    walletPath: process.env.ORACLE_WALLET_PATH || "",
    walletPassword: process.env.ORACLE_WALLET_PASSWORD || "",
    poolMax: parseInt(process.env.ORACLE_POOL_MAX || "10", 10),
  };
}

// Stored config file path (per vendor). 저장소 설정 파일 경로 (벤더별).
function getDbConfigPath(savePath?: string): string {
  if (savePath === undefined) {
    throw new TypeError("Storage config path requires a save path");
  }
  return path.join(savePath, "__db_config.json");
}

// Read the stored config file (vendor + common settings + per-vendor connection
// parameters + optional backup settings). It holds secrets, so the file mode
// stays 0600.
// 저장소 설정 파일 읽기 (벤더 + 공통 설정 + 벤더별 연결 파라미터 + 선택적 백업
// 설정). 비밀번호 등 민감 정보를 포함하므로 파일 권한은 0600으로 유지합니다.
function readStoredDbConfig(savePath?: string): StoredDbConfig {
  const configPath = getDbConfigPath(savePath);
  if (!fs.existsSync(configPath)) {
    return {
      vendor: null,
      enabled: false,
      poolMax: 10,
      params: {},
      backup: null,
    };
  }

  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(configPath, "utf8"));
    return parseStoredDbConfig(parsed);
  } catch (error) {
    throw new Error(
      `Could not read DB server configuration: ${describeThrownError(error)}`,
      { cause: error },
    );
  }
}

// Write the stored config file (mode 0600 - it contains passwords).
// 저장소 설정 파일 쓰기 (0600 권한 - 비밀번호 포함).
function writeStoredDbConfig(
  savePath?: string,
  config: StoredDbConfigInput = {},
): void {
  const configPath = getDbConfigPath(savePath);
  const payload = {
    vendor: config.vendor || null,
    enabled: config.enabled === true,
    poolMax: config.poolMax || 10,
    params: config.params || {},
    ...(config.backup !== undefined ? { backup: config.backup ?? null } : {}),
  };
  fs.writeFileSync(configPath, JSON.stringify(payload), { mode: 0o600 });
  try {
    fs.chmodSync(configPath, 0o600);
  } catch {
    // Permission change failures are ignored (Windows etc.).
    // 권한 변경 실패는 무시합니다 (Windows 등).
  }
}

// ── Backup database settings ── 백업 데이터베이스 설정 ──

const MIN_BACKUP_SNAPSHOT_INTERVAL_MINUTES = 5;
const MAX_BACKUP_SNAPSHOT_INTERVAL_MINUTES = 1440;
const DEFAULT_BACKUP_SNAPSHOT_INTERVAL_MINUTES = 60;

/**
 * Clamps one snapshot interval candidate into the supported minute range.
 * 하나의 스냅샷 간격 후보를 지원되는 분 범위 내에 가둡니다.
 */
function clampSnapshotIntervalMinutes(value: unknown): number {
  const parsed = Number.parseInt(String(value), 10);
  return Number.isFinite(parsed) && parsed > 0
    ? Math.min(
        MAX_BACKUP_SNAPSHOT_INTERVAL_MINUTES,
        Math.max(MIN_BACKUP_SNAPSHOT_INTERVAL_MINUTES, parsed),
      )
    : DEFAULT_BACKUP_SNAPSHOT_INTERVAL_MINUTES;
}

/**
 * Reads one positive safe-integer pool size, defaulting to 10.
 * 하나의 양의 안전 정수 풀 크기를 읽고, 기본값은 10입니다.
 */
function readPoolMaxSetting(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : 10;
}

// Normalize the backup settings section (missing fields fall back to defaults).
// Returns null when the vendor is unsupported (inactive section).
// 백업 설정 섹션 정규화 (부족한 필드는 기본값으로 채움).
// 지원 벤더가 없으면 null (비활성 섹션).
function normalizeBackupConfigSection(raw?: unknown): BackupSection | null {
  if (!raw || typeof raw !== "object") return null;

  const vendor = parseVendor(objectProperty(raw, "vendor"));
  if (!vendor) return null;

  const snapshot = parseJsonObject(objectProperty(raw, "snapshot"));
  const mirroring = parseJsonObject(objectProperty(raw, "mirroring"));
  return {
    vendor,
    enabled: objectProperty(raw, "enabled") === true,
    poolMax: readPoolMaxSetting(objectProperty(raw, "poolMax")),
    params: parseVendorParams(objectProperty(raw, "params")),
    mirroring: {
      enabled: mirroring !== null && objectProperty(mirroring, "enabled") === true,
    },
    snapshot: {
      enabled: snapshot !== null && objectProperty(snapshot, "enabled") === true,
      intervalMinutes: clampSnapshotIntervalMinutes(
        snapshot === null
          ? undefined
          : objectProperty(snapshot, "intervalMinutes"),
      ),
    },
  };
}

/** String parameter keys trimmed per vendor. 벤더별로 트리밍되는 문자열 파라미터 키입니다. */
const ORACLE_PARAM_KEYS = [
  "user",
  "password",
  "tnsAlias",
  "walletPath",
  "walletPassword",
] as const;

/** String parameter keys trimmed for Azure. Azure를 위해 트리밍되는 문자열 파라미터 키입니다. */
const AZURE_PARAM_KEYS = ["server", "database", "user", "password"] as const;

/**
 * Reads one trimmed non-empty string parameter.
 * 하나의 트리밍된 비어 있지 않은 문자열 파라미터를 읽습니다.
 */
function readTrimmedParam(source: object, key: string): string | undefined {
  const value = objectProperty(source, key);
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Coerces one parameter into a positive safe integer, if possible.
 * 하나의 파라미터를 가능한 경우 양의 안전 정수로 변환합니다.
 */
function readCoercedIntegerParam(
  source: object,
  key: string,
  fallback: string,
): number | undefined {
  const value = objectProperty(source, key);
  const parsed = Number.parseInt(String(value || fallback), 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * Assigns the normalized pool size when it is valid.
 * 유효할 때 정규화된 풀 크기를 할당합니다.
 */
function assignPoolMaxParam(
  params: VendorConnectionParams,
  rawParams: object,
): void {
  const poolMax = readCoercedIntegerParam(rawParams, "poolMax", "10");
  if (poolMax !== undefined) params.poolMax = poolMax;
}

// Normalize per-vendor connection parameters (blank values removed).
// 벤더별 연결 파라미터 정규화 (빈 값 제거).
/**
 * Normalizes the postgres connection parameters.
 * postgres 연결 파라미터를 정규화합니다.
 */
function normalizePostgresParams(rawParams: object): VendorConnectionParams {
  const params: VendorConnectionParams = {};
  const connectionString = readTrimmedParam(rawParams, "connectionString");
  if (connectionString !== undefined) {
    params.connectionString = connectionString;
  }
  assignPoolMaxParam(params, rawParams);
  return params;
}

/**
 * Normalizes the oracle connection parameters.
 * oracle 연결 파라미터를 정규화합니다.
 */
function normalizeOracleParams(rawParams: object): VendorConnectionParams {
  const params: VendorConnectionParams = {};
  for (const key of ORACLE_PARAM_KEYS) {
    const value = readTrimmedParam(rawParams, key);
    if (value !== undefined) params[key] = value;
  }
  assignPoolMaxParam(params, rawParams);
  return params;
}

/**
 * Normalizes the azure connection parameters.
 * azure 연결 파라미터를 정규화합니다.
 */
function normalizeAzureParams(rawParams: object): VendorConnectionParams {
  const params: VendorConnectionParams = {};
  for (const key of AZURE_PARAM_KEYS) {
    const value = readTrimmedParam(rawParams, key);
    if (value !== undefined) params[key] = value;
  }
  const port = readCoercedIntegerParam(rawParams, "port", "1433");
  if (port !== undefined) params.port = port;
  assignPoolMaxParam(params, rawParams);
  return params;
}

function normalizeVendorParams(
  vendor?: string,
  rawParams: object = {},
): VendorConnectionParams {
  if (vendor === "postgres") return normalizePostgresParams(rawParams);
  if (vendor === "oracle") return normalizeOracleParams(rawParams);
  if (vendor === "azure") return normalizeAzureParams(rawParams);
  return {};
}

// Whether the vendor can be activated (all required parameters present).
// 벤더가 활성화 가능한지 (필수 파라미터 모두 존재).
function isVendorConfigComplete(
  vendor?: string,
  params: VendorConnectionParams = {},
): boolean {
  if (vendor === "postgres") return Boolean(params.connectionString);

  if (vendor === "oracle") {
    return Boolean(params.tnsAlias && params.user && params.password);
  }

  if (vendor === "azure") {
    return Boolean(
      params.server && params.database && params.user && params.password,
    );
  }

  return false;
}

// Whether the settings come from the environment (not changeable in the browser).
// Returns true when all three vendors are configured via environment variables.
// 환경 변수 기반 설정인지 (브라우저에서 변경 불가).
// 세 벤더 모두 환경 변수로 설정된 경우 true입니다.
function isStorageManagedByEnvironment(vendor?: string): boolean {
  if (vendor === "postgres") return Boolean(process.env.DATABASE_URL);

  if (vendor === "oracle") return Boolean(process.env.ORACLE_TNS_ALIAS);

  if (vendor === "azure") {
    return Boolean(process.env.AZURE_HOST || process.env.AZURE_DATABASE);
  }

  return false;
}

export {
  StorageRevisionConflictError,
  StoragePayloadError,
  SUPPORTED_VENDORS,
  resolveVendor,
  loadAzureEnvFile,
  readAzureConfigFromEnv,
  loadOracleEnvFile,
  readOracleConfigFromEnv,
  readStoredDbConfig,
  writeStoredDbConfig,
  getDbConfigPath,
  normalizeVendorParams,
  isVendorConfigComplete,
  isStorageManagedByEnvironment,
  normalizeBackupConfigSection,
  removeBackupConfig,
  MIN_BACKUP_SNAPSHOT_INTERVAL_MINUTES,
  MAX_BACKUP_SNAPSHOT_INTERVAL_MINUTES,
  DEFAULT_BACKUP_SNAPSHOT_INTERVAL_MINUTES,
};

/**
 * Removes the backup section from the stored config file.
 * 저장된 설정 파일에서 백업 섹션을 제거합니다.
 */
function removeBackupConfig(savePath?: string): void {
  const stored = readStoredDbConfig(savePath);
  writeStoredDbConfig(savePath, { ...stored, backup: null });
}