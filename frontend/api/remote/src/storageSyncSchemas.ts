import { z } from "zod";
import {
  nonNegativeSafeIntegerSchema,
  sha256HexSchema,
} from "@risuai/protocol/domain/primitives.ts";

/**
 * The storage API protocol version this client speaks.
 *
 * (KO) 이 클라이언트가 사용하는 저장소 API 프로토콜 버전.
 */
export const CLIENT_STORAGE_API_VERSION = 1;

const sha256Hex = sha256HexSchema;
const nonNegativeCount = nonNegativeSafeIntegerSchema;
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

export const storageSyncSummarySchema = z.strictObject({
  protocolVersion: z.literal(1),
  supportsPluginRecords: optionalBoolean,
  revision: nonNegativeCount,
  initialized: z.boolean(),
  records: z.strictObject({
    settings: nonNegativeCount,
    characters: nonNegativeCount,
    chats: nonNegativeCount,
    messages: nonNegativeCount,
    total: nonNegativeCount,
  }),
  assets: z.strictObject({ count: nonNegativeCount, sizeBytes: nonNegativeCount }),
});

const sessionStatuses = [
  "created",
  "planning-assets",
  "receiving-assets",
  "assets-ready",
  "receiving-sql",
  "sql-ready",
  "finalized",
] as const;

const assetStates = ["skipped", "pending", "receiving", "ready"] as const;

export const storageSyncFinalizeResultSchema = z.strictObject({
  status: z.literal("completed"),
  revision: nonNegativeCount,
  revisionId: z.union([z.string(), nonNegativeCount]),
  targetRevisionBefore: nonNegativeCount,
  sourceRevision: nonNegativeCount,
  recordCount: nonNegativeCount,
  assetsApplied: nonNegativeCount,
  recoveryId: z.string().min(1),
  recoveryPromoted: z.boolean(),
  recoveryWarning: z.union([z.string(), z.null()]),
  cleanupWarning: z.union([z.string(), z.null()]).optional(),
});

export const storageSyncSessionSchema = z.strictObject({
  id: z.string().min(1),
  direction: z.enum(["local-to-remote", "remote-to-local"]),
  role: z.enum(["source", "target"]),
  status: z.enum(sessionStatuses),
  serverRevision: nonNegativeCount,
  peerRevision: nonNegativeCount.nullable(),
  summary: storageSyncSummarySchema,
  createdAt: nonNegativeCount,
  expiresAt: nonNegativeCount,
  chunkSizeBytes: nonNegativeCount,
  maxConcurrency: nonNegativeCount,
  finalizedResult: storageSyncFinalizeResultSchema.optional(),
});

export const storageSyncAssetPlanSchema = z
  .strictObject({
    status: z.enum(["receiving-assets", "assets-ready"]),
    assets: z.array(
      z.strictObject({
        key: z.string().min(1),
        size: nonNegativeCount,
        sha256: sha256Hex,
        id: sha256Hex,
        offset: nonNegativeCount,
        state: z.enum(assetStates),
      }),
    ),
    skippedCount: nonNegativeCount,
    missingCount: nonNegativeCount,
    totalBytes: nonNegativeCount,
    remainingBytes: nonNegativeCount,
  })
  .refine((plan) => plan.assets.every((asset) => asset.offset <= asset.size));

export const storageSyncAssetChunkResultSchema = z.strictObject({
  id: sha256Hex,
  offset: nonNegativeCount,
  state: z.enum(assetStates),
  status: z.enum(["receiving-assets", "assets-ready"]),
});

export const storageSyncSqlPlanSchema = z.strictObject({
  formatVersion: z.literal(1),
  size: nonNegativeCount,
  recordCount: nonNegativeCount,
  sha256: sha256Hex,
  offset: nonNegativeCount,
  state: z.enum(["pending", "receiving", "ready"]),
  status: z.enum(["receiving-sql", "sql-ready"]),
});

export const storageSyncSqlValidationSchema = z.strictObject({
  recordCount: nonNegativeCount,
  sourceRevision: nonNegativeCount,
  counts: z.record(z.string(), nonNegativeCount),
});

export const storageSyncFinalizePreflightSchema = z.strictObject({
  status: z.literal("ready"),
  targetRevision: nonNegativeCount,
  sourceRevision: nonNegativeCount,
  recordCount: nonNegativeCount,
  skippedAssetsVerified: nonNegativeCount,
});