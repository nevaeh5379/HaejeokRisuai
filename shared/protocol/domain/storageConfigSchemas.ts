import { z } from "zod";
import {
  ASSET_STORAGE_TYPES,
  SQL_DATABASE_VENDORS,
  SQL_RUNTIME_STATUSES,
} from "../storageConfig.ts";
import { positiveSafeIntegerSchema } from "./primitives.ts";

/**
 * Supported SQL database vendor enum schema.
 * 지원하는 SQL 데이터베이스 벤더 열거형 스키마.
 */
export const dbVendorSchema = z.enum(SQL_DATABASE_VENDORS);

/**
 * SQL storage runtime lifecycle status enum schema.
 * SQL 스토리지 런타임 수명 주기 상태 열거형 스키마.
 */
export const sqlRuntimeStatusSchema = z.enum(SQL_RUNTIME_STATUSES);

/**
 * Supported asset storage backend enum schema.
 * 지원하는 에셋 스토리지 백엔드 열거형 스키마.
 */
export const assetStorageTypeSchema = z.enum(ASSET_STORAGE_TYPES);

const vendorConnectionStringFields = {
  connectionString: z.string().optional(),
  server: z.string().optional(),
  database: z.string().optional(),
  user: z.string().optional(),
  password: z.string().optional(),
  tnsAlias: z.string().optional(),
  walletPath: z.string().optional(),
  walletPassword: z.string().optional(),
};

/**
 * Per-vendor SQL connection parameters accepted at UI/API boundaries, where
 * numeric fields may arrive as either numbers or numeric strings.
 * UI/API 경계에서 허용하는 벤더별 SQL 연결 파라미터 스키마(숫자 필드는 숫자 또는 문자열 허용).
 */
export const sqlVendorConnectionParamsSchema = z.strictObject({
  ...vendorConnectionStringFields,
  port: z.union([z.number(), z.string()]).optional(),
  poolMax: z.union([z.number(), z.string()]).optional(),
});

/**
 * Normalized per-vendor SQL connection parameters with validated positive safe
 * integer `port` and `poolMax` values.
 * 검증된 양의 안전 정수 `port` 및 `poolMax` 값을 가지는 정규화 벤더별 SQL 연결 파라미터 스키마.
 */
export const vendorConnectionParamsSchema = z.strictObject({
  ...vendorConnectionStringFields,
  port: positiveSafeIntegerSchema.optional(),
  poolMax: positiveSafeIntegerSchema.optional(),
});

/**
 * Normalized per-vendor connection parameters type.
 * 정규화된 벤더별 연결 파라미터 타입.
 */
export type VendorConnectionParams = z.infer<
  typeof vendorConnectionParamsSchema
>;

/**
 * Runtime failure payload reported for SQL storage initialization or health errors.
 * SQL 스토리지 초기화 또는 상태 오류 시 보고되는 런타임 실패 페이로드 스키마.
 */
export const sqlStorageRuntimeErrorSchema = z.strictObject({
  code: z.string(),
  message: z.string(),
  hint: z.string().nullable(),
  operation: z.string(),
  failedAt: z.string(),
});

/**
 * Current SQL storage runtime state shared across server and client admin APIs.
 * 서버 및 클라이언트 관리 API가 공유하는 현재 SQL 스토리지 런타임 상태 스키마.
 */
export const sqlStorageRuntimeSchema = z.strictObject({
  status: sqlRuntimeStatusSchema,
  vendor: dbVendorSchema,
  error: sqlStorageRuntimeErrorSchema.nullable(),
  attemptStartedAt: z.string().nullable(),
  readyAt: z.string().nullable(),
});
