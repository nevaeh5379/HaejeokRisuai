import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { SqlStorageSyncSummary } from "../../../../shared/storage/src/sqlStorage.ts";
import type { StagedAsset } from "./storageSyncStaging.ts";
import type { SqlStreamState } from "./storageSyncSqlStaging.ts";

export const STORAGE_SYNC_PROTOCOL_VERSION = 1;

export type StorageSyncDirection = "local-to-remote" | "remote-to-local";
export type StorageSyncRole = "target" | "source";

const nonNegativeSafeIntegerSchema = z
  .number()
  .refine(
    (value) => Number.isSafeInteger(value) && value >= 0,
    "must be a non-negative safe integer",
  );

export const storageSyncSummarySchema = z.strictObject({
  protocolVersion: z.number().int(),
  supportsPluginRecords: z.boolean(),
  revision: nonNegativeSafeIntegerSchema,
  initialized: z.boolean(),
  records: z.strictObject({
    settings: nonNegativeSafeIntegerSchema,
    characters: nonNegativeSafeIntegerSchema,
    chats: nonNegativeSafeIntegerSchema,
    messages: nonNegativeSafeIntegerSchema,
    total: nonNegativeSafeIntegerSchema,
  }),
  assets: z.strictObject({
    count: nonNegativeSafeIntegerSchema,
    sizeBytes: nonNegativeSafeIntegerSchema,
  }),
});
export type StorageSyncSummary = z.infer<typeof storageSyncSummarySchema>;

const storageSyncDatabaseSummarySchema: z.ZodType<SqlStorageSyncSummary> =
  z.strictObject({
    revision: nonNegativeSafeIntegerSchema,
    initialized: z.boolean(),
    records: z.strictObject({
      settings: nonNegativeSafeIntegerSchema,
      characters: nonNegativeSafeIntegerSchema,
      chats: nonNegativeSafeIntegerSchema,
      messages: nonNegativeSafeIntegerSchema,
      total: nonNegativeSafeIntegerSchema,
    }),
  });

const assetStorageStatsSchema = z.strictObject({
  totalObjects: nonNegativeSafeIntegerSchema,
  totalSizeBytes: nonNegativeSafeIntegerSchema,
});
export type StorageSyncAssetStats = z.infer<typeof assetStorageStatsSchema>;

export const storageSyncFinalizedResultSchema = z.strictObject({
  status: z.literal("completed"),
  revision: nonNegativeSafeIntegerSchema,
  sourceRevision: nonNegativeSafeIntegerSchema,
  recordCount: nonNegativeSafeIntegerSchema,
  recoveryId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  revisionId: nonNegativeSafeIntegerSchema.optional(),
  cleanupWarning: z.string().optional(),
  targetRevisionBefore: nonNegativeSafeIntegerSchema.optional(),
  assetsApplied: nonNegativeSafeIntegerSchema.optional(),
  recoveryPromoted: z.boolean().optional(),
  recoveryWarning: z.string().nullable().optional(),
});
export type StorageSyncFinalizedResult = z.infer<
  typeof storageSyncFinalizedResultSchema
>;

export const storageSyncFinalizeSummarySchema = z.strictObject({
  revision: nonNegativeSafeIntegerSchema,
  revisionId: nonNegativeSafeIntegerSchema.optional(),
  cleanupWarning: z.string().optional(),
});
export type StorageSyncFinalizeSummary = z.infer<
  typeof storageSyncFinalizeSummarySchema
>;

export interface StorageSyncSession {
  id: string;
  direction: StorageSyncDirection;
  role: StorageSyncRole;
  status: string;
  serverRevision: number;
  peerRevision: number | null;
  summary: StorageSyncSummary;
  createdAt: number;
  expiresAt: number;
  chunkSizeBytes: number;
  maxConcurrency: number;
  finalizedResult?: StorageSyncFinalizedResult | StorageSyncFinalizeSummary;
  needsHydration?: boolean;
  hydrationPromise?: Promise<void>;
  assets?: Record<string, StagedAsset>;
  activeUploads?: number;
  sql?: SqlStreamState;
  sqlUploadInProgress?: boolean;
}

export interface StorageSyncSessionInput {
  direction: StorageSyncDirection;
  expectedRevision: number;
  peerRevision?: number | null;
  summary: StorageSyncSummary;
}

interface SummarySqlStorage {
  getStorageSyncSummary?: () => Promise<SqlStorageSyncSummary | null>;
}

interface SummaryAssetStorage {
  getStats?: () => Promise<StorageSyncAssetStats>;
}

type ParsedDatabaseSummary = z.infer<
  typeof storageSyncDatabaseSummarySchema
>;
type ParsedAssetStorageStats = z.infer<typeof assetStorageStatsSchema>;

function buildStorageSyncSummary(
  databaseSummary: ParsedDatabaseSummary | null,
  assetStats: ParsedAssetStorageStats,
): StorageSyncSummary {
  return {
    protocolVersion: STORAGE_SYNC_PROTOCOL_VERSION,
    supportsPluginRecords: true,
    revision: databaseSummary?.revision ?? 0,
    initialized: databaseSummary?.initialized ?? false,
    records: databaseSummary?.records ?? {
      settings: 0,
      characters: 0,
      chats: 0,
      messages: 0,
      total: 0,
    },
    assets: {
      count: assetStats.totalObjects,
      sizeBytes: assetStats.totalSizeBytes,
    },
  };
}

interface StorageSyncSessionManagerOptions {
  randomId?: () => string;
  now?: () => number;
  onCreate?: (session: StorageSyncSession) => void;
  onExpire?: (id: string, session: StorageSyncSession) => void;
  initialSessions?: readonly StorageSyncSession[];
}

function isNonNegativeInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

export async function createStorageSyncSummary(
  sqlStorage?: SummarySqlStorage,
  assetStorage?: SummaryAssetStorage,
): Promise<StorageSyncSummary> {
  if (typeof sqlStorage?.getStorageSyncSummary !== "function") {
    throw new Error("SQL storage does not support storage sync summaries");
  }

  if (typeof assetStorage?.getStats !== "function") {
    throw new Error("Asset storage does not support storage sync summaries");
  }

  const [rawDatabase, rawAssetStats] = await Promise.all([
    sqlStorage.getStorageSyncSummary(),
    assetStorage.getStats(),
  ]);
  const databaseSummary = storageSyncDatabaseSummarySchema
    .nullable()
    .parse(rawDatabase);
  const assetStats = assetStorageStatsSchema.parse(rawAssetStats);
  return buildStorageSyncSummary(databaseSummary, assetStats);
}

export const STORAGE_SYNC_CHUNK_SIZE_BYTES = 4 * 1024 * 1024;
export const STORAGE_SYNC_MAX_CONCURRENCY = 2;
export const STORAGE_SYNC_SESSION_TTL_MS = 6 * 60 * 60 * 1000;


export class StorageSyncValidationError extends Error {
  constructor(message = "Invalid storage sync request") {
    super(message);
    this.name = "StorageSyncValidationError";
  }
}

export class StorageSyncRevisionConflictError extends Error {
  readonly currentRevision: number;

  constructor(currentRevision: number) {
    super(`Storage revision changed to ${currentRevision}`);
    this.name = "StorageSyncRevisionConflictError";
    this.currentRevision = currentRevision;
  }
}

export class StorageSyncSessionManager {
  private readonly sessions = new Map<string, StorageSyncSession>();
  private readonly randomId: () => string;
  private readonly now: () => number;
  private readonly onCreate: (session: StorageSyncSession) => void;
  private readonly onExpire: (id: string, session: StorageSyncSession) => void;

  constructor(options: StorageSyncSessionManagerOptions = {}) {
    this.randomId =
      options.randomId ?? (() => randomBytes(24).toString("base64url"));
    this.now = options.now ?? (() => Date.now());
    this.onCreate = options.onCreate ?? (() => {});
    this.onExpire = options.onExpire ?? (() => {});
    this.loadInitialSessions(options.initialSessions ?? []);
  }

  private loadInitialSessions(
    sessions: readonly StorageSyncSession[],
  ): void {
    const now = this.now();
    for (const session of sessions) {
      if (session.id && session.expiresAt > now) {
        this.sessions.set(session.id, session);
      }
    }
  }

  prune(): void {
    const now = this.now();
    for (const [id, session] of this.sessions) {
      if (session.expiresAt <= now) {
        this.sessions.delete(id);
        this.onExpire(id, session);
      }
    }
  }

  private validateCreateInput(input: StorageSyncSessionInput): StorageSyncDirection {
    const direction = z
      .enum(["local-to-remote", "remote-to-local"])
      .safeParse(input.direction);
    if (!direction.success) {
      throw new StorageSyncValidationError("Invalid storage sync direction");
    }
    if (!isNonNegativeInteger(input.expectedRevision)) {
      throw new StorageSyncValidationError(
        "expectedRevision must be a non-negative integer",
      );
    }
    if (
      input.peerRevision !== null &&
      input.peerRevision !== undefined &&
      !isNonNegativeInteger(input.peerRevision)
    ) {
      throw new StorageSyncValidationError(
        "peerRevision must be null or a non-negative integer",
      );
    }
    return direction.data;
  }

  create(input: StorageSyncSessionInput): StorageSyncSession {
    this.prune();
    const direction = this.validateCreateInput(input);
    const parsedSummary = storageSyncSummarySchema.safeParse(input.summary);
    if (
      !parsedSummary.success ||
      parsedSummary.data.revision !== input.expectedRevision
    ) {
      throw new StorageSyncRevisionConflictError(
        parsedSummary.success ? parsedSummary.data.revision : 0,
      );
    }
    const summary = parsedSummary.data;

    const id = this.randomId();
    const createdAt = this.now();
    const session: StorageSyncSession = {
      id,
      direction,
      role: direction === "local-to-remote" ? "target" : "source",
      status: "created",
      serverRevision: input.expectedRevision,
      peerRevision: input.peerRevision ?? null,
      summary,
      createdAt,
      expiresAt: createdAt + STORAGE_SYNC_SESSION_TTL_MS,
      chunkSizeBytes: STORAGE_SYNC_CHUNK_SIZE_BYTES,
      maxConcurrency: STORAGE_SYNC_MAX_CONCURRENCY,
    };
    this.sessions.set(id, session);
    try {
      this.onCreate(session);
    } catch (error) {
      this.sessions.delete(id);
      throw error;
    }
    return session;
  }

  get(id?: string): StorageSyncSession | null {
    this.prune();
    return this.sessions.get(id ?? "") ?? null;
  }

  cancel(id?: string): StorageSyncSession | null {
    const session = this.get(id);
    if (!session) return null;
    session.status = "cancelled";
    this.sessions.delete(session.id);
    return session;
  }
}
