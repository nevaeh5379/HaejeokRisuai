import { z } from "zod";
import { positiveSafeIntegerSchema } from "../../../../../shared/protocol/domain/primitives.ts";
import {
  dbVendorSchema,
  sqlStorageRuntimeSchema,
  sqlVendorConnectionParamsSchema,
} from "../../../../../shared/protocol/domain/storageConfigSchemas.ts";

export { dbVendorSchema };

const poolMax = positiveSafeIntegerSchema;

const postgresParamsSchema = z.strictObject({
  connectionString: z.string(),
  poolMax,
});

const oracleParamsSchema = z.strictObject({
  user: z.string(),
  password: z.string(),
  tnsAlias: z.string(),
  walletPath: z.string().optional(),
  walletPassword: z.string().optional(),
  poolMax,
});

const azureParamsSchema = z.strictObject({
  server: z.string(),
  database: z.string(),
  user: z.string(),
  password: z.string(),
  port: positiveSafeIntegerSchema.default(1433),
  poolMax,
});

export const dbVendorConfigSchema = z.discriminatedUnion("vendor", [
  z.strictObject({ vendor: z.literal("postgres"), params: postgresParamsSchema }),
  z.strictObject({ vendor: z.literal("oracle"), params: oracleParamsSchema }),
  z.strictObject({ vendor: z.literal("azure"), params: azureParamsSchema }),
]);

const migrateSchema = z.boolean().optional().default(false);

export const dbConfigUpdateRequestSchema = z.discriminatedUnion("vendor", [
  z.strictObject({
    vendor: z.literal("postgres"),
    params: postgresParamsSchema,
    migrate: migrateSchema,
  }),
  z.strictObject({
    vendor: z.literal("oracle"),
    params: oracleParamsSchema,
    migrate: migrateSchema,
  }),
  z.strictObject({
    vendor: z.literal("azure"),
    params: azureParamsSchema,
    migrate: migrateSchema,
  }),
]);

export const dbConfigTestRequestSchema = dbVendorConfigSchema;

/**
 * Masked view of stored vendor connection parameters returned by `/api/db-config`.
 * `/api/db-config`가 반환하는 저장 벤더 연결 파라미터의 마스킹 뷰 스키마.
 */
export const maskedDbParamsSchema = sqlVendorConnectionParamsSchema.extend({
  hasPassword: z.boolean().optional(),
  hasWalletPassword: z.boolean().optional(),
});

export const dbConfigResponseSchema = z.strictObject({
  success: z.literal(true).optional(),
  vendor: dbVendorSchema,
  enabled: z.boolean(),
  configured: z.boolean(),
  managedByEnvironment: z.boolean(),
  revision: z.number().nullable(),
  initialized: z.boolean(),
  storedVendor: dbVendorSchema.nullable(),
  params: maskedDbParamsSchema,
  runtime: sqlStorageRuntimeSchema,
});

export type MaskedDbParams = z.infer<typeof maskedDbParamsSchema>;
export type DbVendorConfig = z.infer<typeof dbVendorConfigSchema>;
export type DbConfigUpdateRequest = z.infer<typeof dbConfigUpdateRequestSchema>;
export type DbConfigTestRequest = z.infer<typeof dbConfigTestRequestSchema>;
export type DbConfigResponse = z.infer<typeof dbConfigResponseSchema>;
