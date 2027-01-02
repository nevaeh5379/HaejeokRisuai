import { z } from "zod";
import { nonNegativeSafeIntegerSchema, sha256HexSchema } from "./primitives.ts";

/**
 * Storage sync direction enum schema.
 * 스토리지 동기화 방향 열거형 스키마.
 */
export const storageSyncDirectionSchema = z.enum([
  "local-to-remote",
  "remote-to-local",
]);

/**
 * Storage sync participant role enum schema.
 * 스토리지 동기화 참여자 역할 열거형 스키마.
 */
export const storageSyncRoleSchema = z.enum(["source", "target"]);

/**
 * Storage sync session lifecycle status enum schema.
 * 스토리지 동기화 세션 수명 주기 상태 열거형 스키마.
 */
export const storageSyncSessionStatusSchema = z.enum([
  "created",
  "planning-assets",
  "receiving-assets",
  "assets-ready",
  "receiving-sql",
  "sql-ready",
  "finalized",
]);

/**
 * Staged asset entry state enum schema during storage sync.
 * 스토리지 동기화 중 스테이징된 에셋 엔트리 상태 열거형 스키마.
 */
export const storageSyncAssetStateSchema = z.enum([
  "skipped",
  "pending",
  "receiving",
  "ready",
]);

/**
 * Staged SQL stream state enum schema during storage sync.
 * 스토리지 동기화 중 스테이징된 SQL 스트림 상태 열거형 스키마.
 */
export const storageSyncSqlStateSchema = z.enum([
  "pending",
  "receiving",
  "ready",
]);

/**
 * Database record counts included in storage sync summaries.
 * 스토리지 동기화 요약에 포함되는 데이터베이스 레코드 수 스키마.
 */
export const storageSyncRecordsCountSchema = z.strictObject({
  settings: nonNegativeSafeIntegerSchema,
  characters: nonNegativeSafeIntegerSchema,
  chats: nonNegativeSafeIntegerSchema,
  messages: nonNegativeSafeIntegerSchema,
  total: nonNegativeSafeIntegerSchema,
});

/**
 * Asset count and byte-size summary included in storage sync summaries.
 * 스토리지 동기화 요약에 포함되는 에셋 개수 및 바이트 크기 요약 스키마.
 */
export const storageSyncAssetsCountSchema = z.strictObject({
  count: nonNegativeSafeIntegerSchema,
  sizeBytes: nonNegativeSafeIntegerSchema,
});

/**
 * Client-facing storage sync summary wire schema.
 * 클라이언트 측 스토리지 동기화 요약 와이어 스키마.
 */
export const storageSyncSummarySchema = z.strictObject({
  protocolVersion: z.literal(1),
  supportsPluginRecords: z.boolean().optional(),
  revision: nonNegativeSafeIntegerSchema,
  initialized: z.boolean(),
  records: storageSyncRecordsCountSchema,
  assets: storageSyncAssetsCountSchema,
});

/**
 * Client-facing storage sync finalize response wire schema.
 * 클라이언트 측 스토리지 동기화 최종 확정 응답 와이어 스키마.
 */
export const storageSyncFinalizeResultSchema = z.strictObject({
  status: z.literal("completed"),
  revision: nonNegativeSafeIntegerSchema,
  revisionId: z.union([z.string(), nonNegativeSafeIntegerSchema]),
  targetRevisionBefore: nonNegativeSafeIntegerSchema,
  sourceRevision: nonNegativeSafeIntegerSchema,
  recordCount: nonNegativeSafeIntegerSchema,
  assetsApplied: nonNegativeSafeIntegerSchema,
  recoveryId: z.string().min(1),
  recoveryPromoted: z.boolean(),
  recoveryWarning: z.union([z.string(), z.null()]),
  cleanupWarning: z.union([z.string(), z.null()]).optional(),
});

/**
 * Client-facing storage sync session wire schema.
 * 클라이언트 측 스토리지 동기화 세션 와이어 스키마.
 */
export const storageSyncSessionSchema = z.strictObject({
  id: z.string().min(1),
  direction: storageSyncDirectionSchema,
  role: storageSyncRoleSchema,
  status: storageSyncSessionStatusSchema,
  serverRevision: nonNegativeSafeIntegerSchema,
  peerRevision: nonNegativeSafeIntegerSchema.nullable(),
  summary: storageSyncSummarySchema,
  createdAt: nonNegativeSafeIntegerSchema,
  expiresAt: nonNegativeSafeIntegerSchema,
  chunkSizeBytes: nonNegativeSafeIntegerSchema,
  maxConcurrency: nonNegativeSafeIntegerSchema,
  finalizedResult: storageSyncFinalizeResultSchema.optional(),
});

/**
 * Client-facing storage sync asset transfer plan wire schema.
 * 클라이언트 측 스토리지 동기화 에셋 전송 플랜 와이어 스키마.
 */
export const storageSyncAssetPlanSchema = z
  .strictObject({
    status: z.enum(["receiving-assets", "assets-ready"]),
    assets: z.array(
      z.strictObject({
        key: z.string().min(1),
        size: nonNegativeSafeIntegerSchema,
        sha256: sha256HexSchema,
        id: sha256HexSchema,
        offset: nonNegativeSafeIntegerSchema,
        state: storageSyncAssetStateSchema,
      }),
    ),
    skippedCount: nonNegativeSafeIntegerSchema,
    missingCount: nonNegativeSafeIntegerSchema,
    totalBytes: nonNegativeSafeIntegerSchema,
    remainingBytes: nonNegativeSafeIntegerSchema,
  })
  .refine((plan) => plan.assets.every((asset) => asset.offset <= asset.size));

/**
 * Client-facing result of uploading one storage sync asset chunk.
 * 스토리지 동기화 에셋 청크 업로드 1회의 클라이언트 측 결과 스키마.
 */
export const storageSyncAssetChunkResultSchema = z.strictObject({
  id: sha256HexSchema,
  offset: nonNegativeSafeIntegerSchema,
  state: storageSyncAssetStateSchema,
  status: z.enum(["receiving-assets", "assets-ready"]),
});

/**
 * Client-facing storage sync SQL stream plan wire schema.
 * 클라이언트 측 스토리지 동기화 SQL 스트림 플랜 와이어 스키마.
 */
export const storageSyncSqlPlanSchema = z.strictObject({
  formatVersion: z.literal(1),
  size: nonNegativeSafeIntegerSchema,
  recordCount: nonNegativeSafeIntegerSchema,
  sha256: sha256HexSchema,
  offset: nonNegativeSafeIntegerSchema,
  state: storageSyncSqlStateSchema,
  status: z.enum(["receiving-sql", "sql-ready"]),
});

/**
 * Client-facing storage sync SQL validation result wire schema.
 * 클라이언트 측 스토리지 동기화 SQL 검증 결과 와이어 스키마.
 */
export const storageSyncSqlValidationSchema = z.strictObject({
  recordCount: nonNegativeSafeIntegerSchema,
  sourceRevision: nonNegativeSafeIntegerSchema,
  counts: z.record(z.string(), nonNegativeSafeIntegerSchema),
});

/**
 * Client-facing storage sync finalize preflight response wire schema.
 * 클라이언트 측 스토리지 동기화 최종 확정 사전 점검 응답 와이어 스키마.
 */
export const storageSyncFinalizePreflightSchema = z.strictObject({
  status: z.literal("ready"),
  targetRevision: nonNegativeSafeIntegerSchema,
  sourceRevision: nonNegativeSafeIntegerSchema,
  recordCount: nonNegativeSafeIntegerSchema,
  skippedAssetsVerified: nonNegativeSafeIntegerSchema,
});
