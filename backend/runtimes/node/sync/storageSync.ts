import { randomBytes } from "node:crypto";
import type { JsonObject } from "../../../../shared/protocol/json.ts";
import { parseJsonObject } from "../../../../shared/protocol/jsonValue.ts";
import { objectProperty } from "../../../../shared/protocol/objectProperty.ts";

export const STORAGE_SYNC_PROTOCOL_VERSION = 1;

export type StorageSyncDirection = "local-to-remote" | "remote-to-local";
export type StorageSyncRole = "target" | "source";

export interface StorageSyncSummary {
  readonly protocolVersion: number;
  readonly supportsPluginRecords: boolean;
  readonly revision: number;
  readonly initialized: boolean;
  readonly records: {
    readonly settings: number;
    readonly characters: number;
    readonly chats: number;
    readonly messages: number;
    readonly total: number;
  };
  readonly assets: {
    readonly count: number;
    readonly sizeBytes: number;
  };
}

export interface StorageSyncSession {
  id: string;
  direction: StorageSyncDirection;
  role: StorageSyncRole;
  status: string;
  serverRevision: number;
  peerRevision: number | null;
  summary: JsonObject;
  createdAt: number;
  expiresAt: number;
  chunkSizeBytes: number;
  maxConcurrency: number;
  finalizedResult?: JsonObject;
  needsHydration?: boolean;
  hydrationPromise?: Promise<void>;
  assets?: Record<string, JsonObject>;
  activeUploads?: number;
  sql?: JsonObject;
  sqlUploadInProgress?: boolean;
}

export interface StorageSyncSessionInput {
  direction: unknown;
  expectedRevision: unknown;
  peerRevision?: unknown;
  summary: unknown;
}

interface SummarySqlStorage {
  getStorageSyncSummary?: () => Promise<unknown>;
}

interface SummaryAssetStorage {
  getStats?: () => Promise<unknown>;
}

interface StorageSyncSessionManagerOptions {
  randomId?: () => string;
  now?: () => number;
  onCreate?: (session: StorageSyncSession) => void;
  onExpire?: (id: string, session: StorageSyncSession) => void;
  initialSessions?: readonly StorageSyncSession[];
}

function normalizeNonNegativeInteger(value: unknown): number {
  const numeric = Number(value);
  return Number.isSafeInteger(numeric) && numeric >= 0 ? numeric : 0;
}

function isNonNegativeInteger(value: unknown): boolean {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
  );
}

function normalizedRecords(value: unknown) {
  const records = parseJsonObject(objectProperty(parseJsonObject(value) ?? {}, "records")) ?? {};
  return {
    settings: normalizeNonNegativeInteger(records.settings),
    characters: normalizeNonNegativeInteger(records.characters),
    chats: normalizeNonNegativeInteger(records.chats),
    messages: normalizeNonNegativeInteger(records.messages),
    total: normalizeNonNegativeInteger(records.total),
  };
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

  const [database, assetStats] = await Promise.all([
    sqlStorage.getStorageSyncSummary(),
    assetStorage.getStats(),
  ]);
  const stats = parseJsonObject(assetStats) ?? {};
  return {
    protocolVersion: STORAGE_SYNC_PROTOCOL_VERSION,
    supportsPluginRecords: true,
    revision: normalizeNonNegativeInteger(
      objectProperty(parseJsonObject(database) ?? {}, "revision"),
    ),
    initialized: Boolean(
      objectProperty(parseJsonObject(database) ?? {}, "initialized"),
    ),
    records: normalizedRecords(database),
    assets: {
      count: normalizeNonNegativeInteger(stats.totalObjects),
      sizeBytes: normalizeNonNegativeInteger(stats.totalSizeBytes),
    },
  };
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
    if (
      input.direction !== "local-to-remote" &&
      input.direction !== "remote-to-local"
    ) {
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
    return input.direction;
  }

  create(input: StorageSyncSessionInput): StorageSyncSession {
    this.prune();
    const direction = this.validateCreateInput(input);
    const summary = parseJsonObject(input.summary);
    if (
      !summary ||
      normalizeNonNegativeInteger(summary.revision) !==
        Number(input.expectedRevision)
    ) {
      throw new StorageSyncRevisionConflictError(
        normalizeNonNegativeInteger(summary?.revision),
      );
    }

    const id = this.randomId();
    const createdAt = this.now();
    const session: StorageSyncSession = {
      id,
      direction,
      role: direction === "local-to-remote" ? "target" : "source",
      status: "created",
      serverRevision: Number(input.expectedRevision),
      peerRevision:
        input.peerRevision === undefined
          ? null
          : Number(input.peerRevision),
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
