import { z } from "zod";
export {
  storageSyncAssetChunkResultSchema,
  storageSyncAssetPlanSchema,
  storageSyncFinalizePreflightSchema,
  storageSyncFinalizeResultSchema,
  storageSyncSessionSchema,
  storageSyncSqlPlanSchema,
  storageSyncSqlValidationSchema,
  storageSyncSummarySchema,
} from "@risuai/protocol/domain/storageSyncSchemas.ts";

/**
 * The storage API protocol version this client speaks.
 *
 * (KO) 이 클라이언트가 사용하는 저장소 API 프로토콜 버전.
 */
export const CLIENT_STORAGE_API_VERSION = 1;

const optionalBoolean = z.boolean().optional();

export const nodeClientCapabilitiesSchema = z.strictObject({
  apiVersion: z.number(),
  features: z.strictObject({
    sqlStorage: z.literal(true),
    assetStorage: z.literal(true),
    dataChangeEvents: z.literal(true),
    storageSync: optionalBoolean,
    modelExecution: optionalBoolean,
    vectorSearch: optionalBoolean,
  }),
});