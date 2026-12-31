// Storage Driver abstraction layer: PostgreSQL/Oracle/Azure behind one interface.
// Storage Driver 추상화 레이어: PostgreSQL/Oracle/Azure를 동일한 인터페이스 뒤에서 제공한다.
// server.cjs uses this factory to pick the implementation by vendor.
// server.cjs는 이 팩토리를 통해 벤더에 따른 구현체를 사용한다.

import * as fs from "fs";
import * as path from "path";
import { z } from "zod";
import { SQL_DATABASE_VENDORS } from "../../../../shared/protocol/storageConfig.ts";
import {
  StorageRevisionConflictError,
  StoragePayloadError,
} from "../../../../drivers/common/storageErrors.ts";
import { parseUntrustedJson } from "../boundaries/json.ts";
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

// Supported vendor list. 지원 벤더 목록.
const SUPPORTED_VENDORS: readonly string[] = [...SQL_DATABASE_VENDORS];

/** Azure SQL settings read from environment variables. 환경 변수에서 읽은 Azure SQL 설정. */
export interface AzureEnvConfig {
  server: string;
  database: string;
  user: string;
  password: string;
  port: number;
  poolMax: number;
}

/** Oracle settings read from environment variables. 환경 변수에서 읽은 Oracle 설정. */
export interface OracleEnvConfig {
  user: string;
  password: string;
  tnsAlias: string;
  walletPath: string;
  walletPassword: string;
  poolMax: number;
}

/** Config payload accepted by `writeStoredDbConfig`. `writeStoredDbConfig`가 허용하는 설정 페이로드. */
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
 * Applies an env-file line to `process.env` when the key is unset.
 * 키가 설정되지 않은 경우 env 파일 한 줄을 `process.env`에 적용한다.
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
 * Loads a vendor env file from candidate paths and returns the path used.
 * 후보 경로에서 벤더 env 파일을 로드하고 사용된 경로를 반환한다.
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
// 환경 변수에서 Azure SQL 설정 객체를 생성한다.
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
// 환경 변수에서 Oracle 설정 객체를 생성한다.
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

// Read the stored config file (vendor, common settings, per-vendor connection
// params, optional backup settings). Mode stays 0600 because it holds secrets.
// 저장소 설정 파일 읽기 (벤더, 공통 설정, 벤더별 연결 파라미터, 선택적 백업
// 설정). 민감 정보를 포함하므로 파일 권한은 0600으로 유지한다.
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
    const parsed = parseUntrustedJson(fs.readFileSync(configPath, "utf8"));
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
    // 권한 변경 실패는 무시한다 (Windows 등).
  }
}

// ── Backup database settings ── 백업 데이터베이스 설정 ──

const MIN_BACKUP_SNAPSHOT_INTERVAL_MINUTES = 5;
const MAX_BACKUP_SNAPSHOT_INTERVAL_MINUTES = 1440;
const DEFAULT_BACKUP_SNAPSHOT_INTERVAL_MINUTES = 60;

/** Clamps a snapshot interval candidate into the supported minute range. 스냅샷 간격 후보를 지원 범위(분)로 제한한다. */
function clampSnapshotIntervalMinutes(
  value: number | string | null | undefined,
): number {
  const parsed = Number.parseInt(String(value), 10);
  return Number.isFinite(parsed) && parsed > 0
    ? Math.min(
        MAX_BACKUP_SNAPSHOT_INTERVAL_MINUTES,
        Math.max(MIN_BACKUP_SNAPSHOT_INTERVAL_MINUTES, parsed),
      )
    : DEFAULT_BACKUP_SNAPSHOT_INTERVAL_MINUTES;
}

/** Reads a positive safe-integer pool size, defaulting to 10. 양의 안전 정수 풀 크기를 읽으며 기본값은 10이다. */
function readPoolMaxSetting(value: number | string | null | undefined): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : 10;
}

/** Raw backup mirroring section schema. 원시 백업 미러링 섹션 스키마. */
const mirroringSectionRawSchema = z.strictObject({
  enabled: z.boolean().nullable().optional(),
});

/** Raw backup snapshot section schema. 원시 백업 스냅샷 섹션 스키마. */
const snapshotSectionRawSchema = z.strictObject({
  enabled: z.boolean().nullable().optional(),
  intervalMinutes: z.union([z.number(), z.string()]).nullable().optional(),
});

/** Scalar value accepted for raw vendor connection parameters. 원시 벤더 연결 파라미터에 허용되는 스칼라 값. */
const rawParamScalarSchema = z
  .union([z.string(), z.number()])
  .nullable()
  .optional();

/** Raw vendor connection parameters schema. 원시 벤더 연결 파라미터 스키마. */
const vendorParamsRawSchema = z.strictObject({
  connectionString: rawParamScalarSchema,
  server: rawParamScalarSchema,
  database: rawParamScalarSchema,
  user: rawParamScalarSchema,
  password: rawParamScalarSchema,
  tnsAlias: rawParamScalarSchema,
  walletPath: rawParamScalarSchema,
  walletPassword: rawParamScalarSchema,
  port: rawParamScalarSchema,
  poolMax: rawParamScalarSchema,
});

/** Parsed raw vendor connection parameters. 파싱된 원시 벤더 연결 파라미터. */
type VendorParamsRaw = z.infer<typeof vendorParamsRawSchema>;

/** Raw backup config section schema. 원시 백업 설정 섹션 스키마. */
const backupConfigRawSchema = z.strictObject({
  vendor: z.string().nullable().optional(),
  enabled: z.boolean().nullable().optional(),
  poolMax: z.union([z.number(), z.string()]).nullable().optional(),
  params: vendorParamsRawSchema.nullable().optional(),
  snapshot: snapshotSectionRawSchema.nullable().optional(),
  mirroring: mirroringSectionRawSchema.nullable().optional(),
});

// Normalize the backup settings section (missing fields fall back to defaults).
// Returns null when the vendor is unsupported (inactive section).
// 백업 설정 섹션 정규화 (부족한 필드는 기본값으로 채움).
// 지원 벤더가 없으면 null (비활성 섹션).
function normalizeBackupConfigSection(raw?: object | null): BackupSection | null {
  const parsed = backupConfigRawSchema.safeParse(raw);
  if (!parsed.success) return null;

  const vendor = parseVendor(parsed.data.vendor);
  if (!vendor) return null;

  const snapshot = parsed.data.snapshot;
  const mirroring = parsed.data.mirroring;
  return {
    vendor,
    enabled: parsed.data.enabled === true,
    poolMax: readPoolMaxSetting(parsed.data.poolMax),
    params: parseVendorParams(parsed.data.params),
    mirroring: {
      enabled: mirroring?.enabled === true,
    },
    snapshot: {
      enabled: snapshot?.enabled === true,
      intervalMinutes: clampSnapshotIntervalMinutes(snapshot?.intervalMinutes),
    },
  };
}

/** String parameter keys trimmed for Oracle. Oracle용 트리밍 문자열 파라미터 키. */
const ORACLE_PARAM_KEYS = [
  "user",
  "password",
  "tnsAlias",
  "walletPath",
  "walletPassword",
] as const;

/** String parameter keys trimmed for Azure. Azure용 트리밍 문자열 파라미터 키. */
const AZURE_PARAM_KEYS = ["server", "database", "user", "password"] as const;

/** Reads a trimmed non-empty string value. 트리밍된 비어 있지 않은 문자열 값을 읽는다. */
function trimNonEmptyString(
  value: string | number | null | undefined,
): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

/** Coerces a value into a positive safe integer when possible. 가능한 경우 값을 양의 안전 정수로 변환한다. */
function coercePositiveInteger(
  value: string | number | null | undefined,
  fallback: string,
): number | undefined {
  const parsed = Number.parseInt(String(value || fallback), 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/** Assigns the normalized pool size when valid. 유효할 때 정규화된 풀 크기를 할당한다. */
function assignPoolMaxParam(
  params: VendorConnectionParams,
  rawParams: VendorParamsRaw,
): void {
  const poolMax = coercePositiveInteger(rawParams.poolMax, "10");
  if (poolMax !== undefined) params.poolMax = poolMax;
}

// Normalize per-vendor connection parameters (blank values removed).
// 벤더별 연결 파라미터 정규화 (빈 값 제거).
/** Normalizes postgres connection parameters. postgres 연결 파라미터를 정규화한다. */
function normalizePostgresParams(
  rawParams: VendorParamsRaw,
): VendorConnectionParams {
  const params: VendorConnectionParams = {};
  const connectionString = trimNonEmptyString(rawParams.connectionString);
  if (connectionString !== undefined) {
    params.connectionString = connectionString;
  }
  assignPoolMaxParam(params, rawParams);
  return params;
}

/** Normalizes oracle connection parameters. oracle 연결 파라미터를 정규화한다. */
function normalizeOracleParams(
  rawParams: VendorParamsRaw,
): VendorConnectionParams {
  const params: VendorConnectionParams = {};
  for (const key of ORACLE_PARAM_KEYS) {
    const value = trimNonEmptyString(rawParams[key]);
    if (value !== undefined) params[key] = value;
  }
  assignPoolMaxParam(params, rawParams);
  return params;
}

/** Normalizes azure connection parameters. azure 연결 파라미터를 정규화한다. */
function normalizeAzureParams(
  rawParams: VendorParamsRaw,
): VendorConnectionParams {
  const params: VendorConnectionParams = {};
  for (const key of AZURE_PARAM_KEYS) {
    const value = trimNonEmptyString(rawParams[key]);
    if (value !== undefined) params[key] = value;
  }
  const port = coercePositiveInteger(rawParams.port, "1433");
  if (port !== undefined) params.port = port;
  assignPoolMaxParam(params, rawParams);
  return params;
}

function normalizeVendorParams(
  vendor?: string,
  rawParams: object = {},
): VendorConnectionParams {
  const parsed = vendorParamsRawSchema.safeParse(rawParams);
  if (!parsed.success) return {};
  if (vendor === "postgres") return normalizePostgresParams(parsed.data);
  if (vendor === "oracle") return normalizeOracleParams(parsed.data);
  if (vendor === "azure") return normalizeAzureParams(parsed.data);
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

// Whether settings come from the environment (not changeable in browser).
// Returns true when configured via environment variables.
// 환경 변수 기반 설정인지 여부 (브라우저에서 변경 불가).
// 환경 변수로 설정된 경우 true.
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

/** Removes the backup section from the stored config file. 저장된 설정 파일에서 백업 섹션을 제거한다. */
function removeBackupConfig(savePath?: string): void {
  const stored = readStoredDbConfig(savePath);
  writeStoredDbConfig(savePath, { ...stored, backup: null });
}