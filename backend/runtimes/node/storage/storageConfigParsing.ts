import { parseJsonObject } from "../../../../shared/protocol/jsonValue.ts";
import { objectProperty } from "../../../../shared/protocol/objectProperty.ts";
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

/** Reads a string property, returning undefined otherwise. 문자열 속성을 읽고 그 외에는 undefined를 반환한다. */
function readStringProperty(
  source: object,
  key: string,
): string | undefined {
  const value = objectProperty(source, key);
  return typeof value === "string" ? value : undefined;
}

/** Reads a positive safe-integer property, returning undefined otherwise. 양의 안전 정수 속성을 읽고 그 외에는 undefined를 반환한다. */
function readPositiveIntegerProperty(
  source: object,
  key: string,
): number | undefined {
  const value = objectProperty(source, key);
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
  const parsed = parseJsonObject(value);
  if (!parsed) return {};
  const params: VendorConnectionParams = {};
  for (const key of PARAM_STRING_KEYS) {
    const text = readStringProperty(parsed, key);
    if (text !== undefined) params[key] = text;
  }
  const port = readPositiveIntegerProperty(parsed, "port");
  if (port !== undefined) params.port = port;
  const poolMax = readPositiveIntegerProperty(parsed, "poolMax");
  if (poolMax !== undefined) params.poolMax = poolMax;
  return params;
}

/** Parses a backup configuration section, returning null when invalid. 백업 설정 섹션을 파싱하고 유효하지 않으면 null을 반환한다. */
export function parseBackupSection(value: unknown): BackupSection | null {
  const parsed = parseJsonObject(value);
  if (!parsed) return null;
  const vendor = parseVendor(objectProperty(parsed, "vendor"));
  if (!vendor) return null;
  const mirroring = parseJsonObject(objectProperty(parsed, "mirroring"));
  const snapshot = parseJsonObject(objectProperty(parsed, "snapshot"));
  return {
    vendor,
    enabled: objectProperty(parsed, "enabled") === true,
    poolMax: readPositiveIntegerOrDefault(
      objectProperty(parsed, "poolMax"),
      10,
    ),
    params: parseVendorParams(objectProperty(parsed, "params")),
    mirroring: {
      enabled:
        mirroring !== null && objectProperty(mirroring, "enabled") === true,
    },
    snapshot: {
      enabled:
        snapshot !== null && objectProperty(snapshot, "enabled") === true,
      intervalMinutes: readPositiveIntegerOrDefault(
        snapshot === null
          ? undefined
          : objectProperty(snapshot, "intervalMinutes"),
        DEFAULT_BACKUP_INTERVAL_MINUTES,
      ),
    },
  };
}

/** Parses the stored DB config payload. 저장된 DB 설정 페이로드를 파싱한다. */
export function parseStoredDbConfig(value: unknown): StoredDbConfig {
  const parsed = parseJsonObject(value);
  if (!parsed) {
    return {
      vendor: null,
      enabled: false,
      poolMax: 10,
      params: {},
      backup: null,
    };
  }
  const vendor = objectProperty(parsed, "vendor");
  return {
    vendor: typeof vendor === "string" ? vendor : null,
    enabled: objectProperty(parsed, "enabled") === true,
    poolMax: readPositiveIntegerOrDefault(objectProperty(parsed, "poolMax"), 10),
    params: parseVendorParams(objectProperty(parsed, "params")),
    backup: parseBackupSection(objectProperty(parsed, "backup")),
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