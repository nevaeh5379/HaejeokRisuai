import { z } from "zod";
import {
  SQL_DATABASE_VENDORS,
} from "../../../../shared/protocol/storageConfig.ts";
import type { SqlVendor } from "../serverTypes.ts";

/** Supported vendor names used for membership checks. 멤버십 검사에 사용하는 지원 벤더 이름 목록. */
export const SUPPORTED_VENDOR_NAMES: readonly string[] = [
  ...SQL_DATABASE_VENDORS,
];

/** Fallback snapshot interval when the stored section omits a valid value. 저장 섹션에 유효 값이 없을 때의 폴백 스냅샷 간격. */
const DEFAULT_BACKUP_INTERVAL_MINUTES = 60;

/** String parameter keys recognized for every vendor in stored configs. */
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

/** Positive safe-integer schema used by normalized settings. 정규화 설정에 사용하는 양의 안전 정수 스키마. */
const positiveSafeIntegerSchema = z
  .number()
  .refine((value) => Number.isSafeInteger(value) && value > 0, {
    message: "Expected a positive safe integer",
  });

/** Normalized per-vendor connection parameters. 벤더별 정규화 연결 파라미터. */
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
export type VendorConnectionParams = z.infer<
  typeof vendorConnectionParamsSchema
>;

/** Raw vendor connection parameter schema. 원시 벤더 연결 파라미터 스키마. */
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

/** Raw backup mirroring section schema. 원시 백업 미러링 섹션 스키마. */
const mirroringSectionRawSchema = z.strictObject({
  enabled: z.boolean().nullable().optional(),
});
type MirroringSectionRaw = z.infer<typeof mirroringSectionRawSchema>;

/** Raw backup snapshot section schema. 원시 백업 스냅샷 섹션 스키마. */
const snapshotSectionRawSchema = z.strictObject({
  enabled: z.boolean().nullable().optional(),
  intervalMinutes: z.number().nullable().optional(),
});
type SnapshotSectionRaw = z.infer<typeof snapshotSectionRawSchema>;

/** Normalized backup configuration section read from the config file. 설정 파일에서 읽은 정규화 백업 설정 섹션. */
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
export type BackupSection = z.infer<typeof backupSectionSchema>;

/** Raw backup configuration section schema. 원시 백업 설정 섹션 스키마. */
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
export type StoredDbConfig = z.infer<typeof storedDbConfigSchema>;

/** Raw stored DB config schema. 원시 저장 DB 설정 스키마. */
const storedDbConfigRawSchema = z.strictObject({
  vendor: z.string().nullable().optional(),
  enabled: z.boolean().nullable().optional(),
  poolMax: z.number().nullable().optional(),
  params: vendorParamsRawSchema.nullable().optional(),
  backup: backupSectionRawSchema.nullable().optional(),
});
type StoredDbConfigRaw = z.infer<typeof storedDbConfigRawSchema>;

/** Returns the value when it is a positive safe integer, otherwise undefined. 양의 안전 정수이면 값을 반환하고 그 외에는 undefined를 반환한다. */
function readOptionalPositiveInteger(
  value: number | null | undefined,
): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined;
}

/** Reads a positive safe integer, falling back when invalid. 양의 안전 정수를 읽고 유효하지 않으면 폴백한다. */
function readPositiveIntegerOrDefault(
  value: number | null | undefined,
  fallback: number,
): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : fallback;
}

/** Builds normalized vendor params from already parsed raw input. 이미 파싱된 원시 입력에서 정규화된 벤더 파라미터를 생성한다. */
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

/** Builds a normalized backup section from already parsed raw input. 이미 파싱된 원시 입력에서 정규화된 백업 섹션을 생성한다. */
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
    mirroring: {
      enabled: mirroring?.enabled === true,
    },
    snapshot: {
      enabled: snapshot?.enabled === true,
      intervalMinutes: readPositiveIntegerOrDefault(
        snapshot?.intervalMinutes,
        DEFAULT_BACKUP_INTERVAL_MINUTES,
      ),
    },
  };
}

/** Parses a runtime value into a supported SQL vendor, or null. 런타임 값을 지원 SQL 벤더로 파싱하고, 아니면 null을 반환한다. */
export function parseVendor(value: unknown): SqlVendor | null {
  if (typeof value !== "string") return null;
  return SQL_DATABASE_VENDORS.find((vendor) => vendor === value) ?? null;
}

/** Parses a runtime value into a strict boolean flag. 런타임 값을 엄격한 boolean 플래그로 파싱한다. */
export function parseBooleanFlag(value: unknown): boolean {
  return value === true;
}

/** Parses vendor connection parameters into a normalized record. 벤더 연결 파라미터를 정규화된 레코드로 파싱한다. */
export function parseVendorParams(value: unknown): VendorConnectionParams {
  const raw = vendorParamsRawSchema.safeParse(value);
  if (!raw.success) return {};
  return buildVendorParams(raw.data);
}

/** Parses a backup configuration section, returning null when invalid. 백업 설정 섹션을 파싱하고 유효하지 않으면 null을 반환한다. */
export function parseBackupSection(value: unknown): BackupSection | null {
  const raw = backupSectionRawSchema.safeParse(value);
  if (!raw.success) return null;
  return buildBackupSection(raw.data);
}

/** Parses the stored DB config payload. 저장된 DB 설정 페이로드를 파싱한다. */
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

/** Builds the stored DB config from already parsed raw input. 이미 파싱된 원시 입력에서 저장 DB 설정을 생성한다. */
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

/** Formats a thrown value as an error description string. 던져진 값을 오류 설명 문자열로 포맷한다. */
export function describeThrownError(error: unknown): string {
  if (error instanceof Error) return error.message || String(error);
  return String(error);
}

/** Converts a caught value into an Error instance. 캐치된 값을 Error 인스턴스로 변환한다. */
export function toRethrowableError(error: unknown): Error {
  if (error instanceof Error) return error;
  return new Error(String(error), { cause: error });
}
