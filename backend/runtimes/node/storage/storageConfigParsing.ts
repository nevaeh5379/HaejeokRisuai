import { z } from "zod";
import { parseJsonObject } from "../../../../shared/protocol/jsonValue.ts";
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

/** Normalized per-vendor connection parameters. 벤더별 정규화 연결 파라미터. */
export interface VendorConnectionParams {
  connectionString?: string;
  server?: string;
  database?: string;
  user?: string;
  password?: string;
  tnsAlias?: string;
  walletPath?: string;
  walletPassword?: string;
  port?: number;
  poolMax?: number;
}

/** Normalized backup configuration section read from the config file. 설정 파일에서 읽은 정규화 백업 설정 섹션. */
export interface BackupSection {
  vendor: SqlVendor;
  enabled: boolean;
  poolMax: number;
  params: VendorConnectionParams;
  mirroring: { enabled: boolean };
  snapshot: { enabled: boolean; intervalMinutes: number };
}

/** Stored `__db_config.json` payload shape. 저장된 `__db_config.json` 페이로드 형태. */
export interface StoredDbConfig {
  vendor: string | null;
  enabled: boolean;
  poolMax: number;
  params: VendorConnectionParams;
  backup: BackupSection | null;
}

/** Raw vendor connection parameter schema. 원시 벤더 연결 파라미터 스키마. */
const vendorParamsRawSchema = z.object({
  connectionString: z.unknown().optional(),
  server: z.unknown().optional(),
  database: z.unknown().optional(),
  user: z.unknown().optional(),
  password: z.unknown().optional(),
  tnsAlias: z.unknown().optional(),
  walletPath: z.unknown().optional(),
  walletPassword: z.unknown().optional(),
  port: z.unknown().optional(),
  poolMax: z.unknown().optional(),
});

/** Raw backup mirroring section schema. 원시 백업 미러링 섹션 스키마. */
const mirroringSectionRawSchema = z.object({
  enabled: z.unknown().optional(),
});

/** Raw backup snapshot section schema. 원시 백업 스냅샷 섹션 스키마. */
const snapshotSectionRawSchema = z.object({
  enabled: z.unknown().optional(),
  intervalMinutes: z.unknown().optional(),
});

/** Raw backup configuration section schema. 원시 백업 설정 섹션 스키마. */
const backupSectionRawSchema = z.object({
  vendor: z.unknown().optional(),
  enabled: z.unknown().optional(),
  poolMax: z.unknown().optional(),
  params: z.unknown().optional(),
  mirroring: z.unknown().optional(),
  snapshot: z.unknown().optional(),
});

/** Raw stored DB config schema. 원시 저장 DB 설정 스키마. */
const storedDbConfigRawSchema = z.object({
  vendor: z.unknown().optional(),
  enabled: z.unknown().optional(),
  poolMax: z.unknown().optional(),
  params: z.unknown().optional(),
  backup: z.unknown().optional(),
});

/** Returns the value when it is a positive safe integer, otherwise undefined. 양의 안전 정수이면 값을 반환하고 그 외에는 undefined를 반환한다. */
function readOptionalPositiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined;
}

/** Reads a positive safe integer, falling back when invalid. 양의 안전 정수를 읽고 유효하지 않으면 폴백한다. */
function readPositiveIntegerOrDefault(
  value: unknown,
  fallback: number,
): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : fallback;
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
  const raw = vendorParamsRawSchema.safeParse(parseJsonObject(value));
  if (!raw.success) return {};
  const params: VendorConnectionParams = {};
  for (const key of PARAM_STRING_KEYS) {
    const text = raw.data[key];
    if (typeof text === "string") params[key] = text;
  }
  const port = readOptionalPositiveInteger(raw.data.port);
  if (port !== undefined) params.port = port;
  const poolMax = readOptionalPositiveInteger(raw.data.poolMax);
  if (poolMax !== undefined) params.poolMax = poolMax;
  return params;
}

/** Parses a backup configuration section, returning null when invalid. 백업 설정 섹션을 파싱하고 유효하지 않으면 null을 반환한다. */
export function parseBackupSection(value: unknown): BackupSection | null {
  const raw = backupSectionRawSchema.safeParse(parseJsonObject(value));
  if (!raw.success) return null;
  const vendor = parseVendor(raw.data.vendor);
  if (!vendor) return null;
  const mirroring = mirroringSectionRawSchema.safeParse(
    parseJsonObject(raw.data.mirroring),
  );
  const snapshot = snapshotSectionRawSchema.safeParse(
    parseJsonObject(raw.data.snapshot),
  );
  return {
    vendor,
    enabled: raw.data.enabled === true,
    poolMax: readPositiveIntegerOrDefault(raw.data.poolMax, 10),
    params: parseVendorParams(raw.data.params),
    mirroring: {
      enabled: mirroring.success && mirroring.data.enabled === true,
    },
    snapshot: {
      enabled: snapshot.success && snapshot.data.enabled === true,
      intervalMinutes: readPositiveIntegerOrDefault(
        snapshot.success ? snapshot.data.intervalMinutes : undefined,
        DEFAULT_BACKUP_INTERVAL_MINUTES,
      ),
    },
  };
}

/** Parses the stored DB config payload. 저장된 DB 설정 페이로드를 파싱한다. */
export function parseStoredDbConfig(value: unknown): StoredDbConfig {
  const raw = storedDbConfigRawSchema.safeParse(parseJsonObject(value));
  if (!raw.success) {
    return {
      vendor: null,
      enabled: false,
      poolMax: 10,
      params: {},
      backup: null,
    };
  }
  const vendor = raw.data.vendor;
  return {
    vendor: typeof vendor === "string" ? vendor : null,
    enabled: raw.data.enabled === true,
    poolMax: readPositiveIntegerOrDefault(raw.data.poolMax, 10),
    params: parseVendorParams(raw.data.params),
    backup: parseBackupSection(raw.data.backup),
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