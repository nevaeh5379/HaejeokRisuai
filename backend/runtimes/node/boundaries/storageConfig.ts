import { z } from "zod";
import { SQL_DATABASE_VENDORS } from "../../../../shared/protocol/storageConfig.ts";
import { StoragePayloadError } from "../../../../drivers/common/storageErrors.ts";
import type { SqlVendor } from "../serverTypes.ts";

/** Supported vendor names used for membership checks. 멤버십 검사에 사용하는 지원 벤더 이름 목록. */
export const SUPPORTED_VENDOR_NAMES: readonly string[] = [
  ...SQL_DATABASE_VENDORS,
];

const DEFAULT_BACKUP_INTERVAL_MINUTES = 60;

const PARAM_STRING_KEYS = [
  "connectionString",
  "server",
  "database",
  "user",
  "password",
  "tnsAlias",
  "walletPath",
  "walletPassword",
] as const;

const positiveSafeIntegerSchema = z
  .number()
  .refine((value) => Number.isSafeInteger(value) && value > 0, {
    message: "Expected a positive safe integer",
  });

const vendorConnectionParamsSchema = z.strictObject({
  connectionString: z.string().optional(),
  server: z.string().optional(),
  database: z.string().optional(),
  user: z.string().optional(),
  password: z.string().optional(),
  tnsAlias: z.string().optional(),
  walletPath: z.string().optional(),
  walletPassword: z.string().optional(),
  port: positiveSafeIntegerSchema.optional(),
  poolMax: positiveSafeIntegerSchema.optional(),
});

/** Normalized per-vendor connection parameters. 벤더별 정규화 연결 파라미터. */
export type VendorConnectionParams = z.infer<
  typeof vendorConnectionParamsSchema
>;

const vendorParamsRawSchema = z.strictObject({
  connectionString: z.string().nullable().optional(),
  server: z.string().nullable().optional(),
  database: z.string().nullable().optional(),
  user: z.string().nullable().optional(),
  password: z.string().nullable().optional(),
  tnsAlias: z.string().nullable().optional(),
  walletPath: z.string().nullable().optional(),
  walletPassword: z.string().nullable().optional(),
  port: z.number().nullable().optional(),
  poolMax: z.number().nullable().optional(),
});
type VendorParamsRaw = z.infer<typeof vendorParamsRawSchema>;

const mirroringSectionRawSchema = z.strictObject({
  enabled: z.boolean().nullable().optional(),
});
type MirroringSectionRaw = z.infer<typeof mirroringSectionRawSchema>;

const snapshotSectionRawSchema = z.strictObject({
  enabled: z.boolean().nullable().optional(),
  intervalMinutes: z.number().nullable().optional(),
});
type SnapshotSectionRaw = z.infer<typeof snapshotSectionRawSchema>;

const backupSectionSchema = z.strictObject({
  vendor: z.enum(SQL_DATABASE_VENDORS),
  enabled: z.boolean(),
  poolMax: positiveSafeIntegerSchema,
  params: vendorConnectionParamsSchema,
  mirroring: z.strictObject({ enabled: z.boolean() }),
  snapshot: z.strictObject({
    enabled: z.boolean(),
    intervalMinutes: positiveSafeIntegerSchema,
  }),
});

/** Normalized backup configuration section read from the config file. 설정 파일에서 읽은 정규화 백업 설정 섹션. */
export type BackupSection = z.infer<typeof backupSectionSchema>;

const backupSectionRawSchema = z.strictObject({
  vendor: z.string().nullable().optional(),
  enabled: z.boolean().nullable().optional(),
  poolMax: z.number().nullable().optional(),
  params: vendorParamsRawSchema.nullable().optional(),
  mirroring: mirroringSectionRawSchema.nullable().optional(),
  snapshot: snapshotSectionRawSchema.nullable().optional(),
});
type BackupSectionRaw = z.infer<typeof backupSectionRawSchema>;

/** Stored `__db_config.json` payload schema. 저장된 `__db_config.json` 페이로드 스키마. */
export const storedDbConfigSchema = z.strictObject({
  vendor: z.string().nullable(),
  enabled: z.boolean(),
  poolMax: positiveSafeIntegerSchema,
  params: vendorConnectionParamsSchema,
  backup: backupSectionSchema.nullable(),
});

/** Stored `__db_config.json` payload type. 저장된 `__db_config.json` 페이로드 타입. */
export type StoredDbConfig = z.infer<typeof storedDbConfigSchema>;

const storedDbConfigRawSchema = z.strictObject({
  vendor: z.string().nullable().optional(),
  enabled: z.boolean().nullable().optional(),
  poolMax: z.number().nullable().optional(),
  params: vendorParamsRawSchema.nullable().optional(),
  backup: backupSectionRawSchema.nullable().optional(),
});
type StoredDbConfigRaw = z.infer<typeof storedDbConfigRawSchema>;

/**
 * Returns the value when it is a positive safe integer, otherwise `undefined`.
 * 양의 안전 정수이면 값을 반환하고 그 외에는 `undefined`를 반환한다.
 */
function readOptionalPositiveInteger(
  value: number | null | undefined,
): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined;
}

/**
 * Reads a positive safe integer, falling back when invalid.
 * 양의 안전 정수를 읽고 유효하지 않으면 폴백한다.
 */
function readPositiveIntegerOrDefault(
  value: number | null | undefined,
  fallback: number,
): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : fallback;
}

function buildVendorParams(
  raw: VendorParamsRaw | null | undefined,
): VendorConnectionParams {
  if (!raw) return {};
  const params: VendorConnectionParams = {};
  for (const key of PARAM_STRING_KEYS) {
    const text = raw[key];
    if (typeof text === "string") params[key] = text;
  }
  const port = readOptionalPositiveInteger(raw.port);
  if (port !== undefined) params.port = port;
  const poolMax = readOptionalPositiveInteger(raw.poolMax);
  if (poolMax !== undefined) params.poolMax = poolMax;
  return params;
}

function buildBackupSection(raw: BackupSectionRaw): BackupSection | null {
  const vendor = parseVendor(raw.vendor);
  if (!vendor) return null;
  const mirroring: MirroringSectionRaw | null | undefined = raw.mirroring;
  const snapshot: SnapshotSectionRaw | null | undefined = raw.snapshot;
  return {
    vendor,
    enabled: raw.enabled === true,
    poolMax: readPositiveIntegerOrDefault(raw.poolMax, 10),
    params: buildVendorParams(raw.params),
    mirroring: { enabled: mirroring?.enabled === true },
    snapshot: {
      enabled: snapshot?.enabled === true,
      intervalMinutes: readPositiveIntegerOrDefault(
        snapshot?.intervalMinutes,
        DEFAULT_BACKUP_INTERVAL_MINUTES,
      ),
    },
  };
}

function buildStoredDbConfig(raw: StoredDbConfigRaw): StoredDbConfig {
  const vendor = raw.vendor;
  return {
    vendor: typeof vendor === "string" ? vendor : null,
    enabled: raw.enabled === true,
    poolMax: readPositiveIntegerOrDefault(raw.poolMax, 10),
    params: buildVendorParams(raw.params),
    backup: raw.backup ? buildBackupSection(raw.backup) : null,
  };
}

/**
 * Parses a runtime value into a supported SQL vendor, or `null`.
 * 런타임 값을 지원 SQL 벤더로 파싱하고, 아니면 `null`을 반환한다.
 *
 * @param value - Untrusted vendor candidate. 신뢰할 수 없는 벤더 후보.
 * @returns Supported SQL vendor or `null`. 지원 SQL 벤더 또는 `null`.
 */
export function parseVendor(value: unknown): SqlVendor | null {
  if (typeof value !== "string") return null;
  return SQL_DATABASE_VENDORS.find((vendor) => vendor === value) ?? null;
}

/**
 * Parses vendor connection parameters into a normalized record.
 * 벤더 연결 파라미터를 정규화된 레코드로 파싱한다.
 *
 * @param value - Untrusted params object. 신뢰할 수 없는 파라미터 객체.
 * @returns Normalized connection parameters. 정규화된 연결 파라미터.
 */
export function parseVendorParams(value: unknown): VendorConnectionParams {
  const raw = vendorParamsRawSchema.safeParse(value);
  if (!raw.success) return {};
  return buildVendorParams(raw.data);
}

/**
 * Parses a backup configuration section, returning `null` when invalid.
 * 백업 설정 섹션을 파싱하고 유효하지 않으면 `null`을 반환한다.
 *
 * @param value - Untrusted backup section. 신뢰할 수 없는 백업 섹션.
 * @returns Normalized backup section or `null`. 정규화된 백업 섹션 또는 `null`.
 */
export function parseBackupSection(value: unknown): BackupSection | null {
  const raw = backupSectionRawSchema.safeParse(value);
  if (!raw.success) return null;
  return buildBackupSection(raw.data);
}

/**
 * Parses the stored DB config payload.
 * 저장된 DB 설정 페이로드를 파싱한다.
 *
 * @param value - Untrusted config payload. 신뢰할 수 없는 설정 페이로드.
 * @returns Normalized stored DB config. 정규화된 저장 DB 설정.
 */
export function parseStoredDbConfig(value: unknown): StoredDbConfig {
  const raw = storedDbConfigRawSchema.safeParse(value);
  if (!raw.success) {
    return {
      vendor: null,
      enabled: false,
      poolMax: 10,
      params: {},
      backup: null,
    };
  }
  return buildStoredDbConfig(raw.data);
}

/**
 * Validates a PostgreSQL connection string payload.
 * PostgreSQL 연결 문자열 페이로드를 검증한다.
 *
 * @param value - Untrusted connection string candidate. 신뢰할 수 없는 연결 문자열 후보.
 * @returns Validated connection string. 검증된 연결 문자열.
 */
export function validatePostgresConnectionString(value: unknown): string {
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

/**
 * Validates a PostgreSQL pool size payload.
 * PostgreSQL 풀 크기 페이로드를 검증한다.
 *
 * @param value - Untrusted pool size candidate. 신뢰할 수 없는 풀 크기 후보.
 * @returns Validated integer pool size. 검증된 정수 풀 크기.
 */
export function normalizePostgresPoolMax(value: unknown): number {
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new StoragePayloadError(
      "PostgreSQL pool size must be an integer from 1 to 100",
    );
  }
  return parsed;
}
