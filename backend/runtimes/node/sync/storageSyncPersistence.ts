"use strict";

import * as fs from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import {
  nonNegativeSafeIntegerSchema,
  syncSessionIdSchema,
} from "../../../../shared/protocol/domain/primitives.ts";
import {
  storageSyncDirectionSchema,
  storageSyncRoleSchema,
} from "../../../../shared/protocol/domain/storageSyncSchemas.ts";
import { safeParseJsonWithSchema } from "../boundaries/json.ts";
import {
  storageSyncFinalizedResultSchema,
  storageSyncFinalizeSummarySchema,
  storageSyncSummarySchema,
  type StorageSyncDirection,
  type StorageSyncFinalizedResult,
  type StorageSyncFinalizeSummary,
  type StorageSyncRole,
  type StorageSyncSession,
} from "./storageSync.ts";

export type { StorageSyncFinalizedResult } from "./storageSync.ts";

export const STORAGE_SYNC_SESSION_FILE_VERSION = 1;

const sessionIdSchema = syncSessionIdSchema;
const directionSchema = storageSyncDirectionSchema;
const roleSchema = storageSyncRoleSchema;

const storedSessionFieldsSchema = z.strictObject({
  version: z.literal(STORAGE_SYNC_SESSION_FILE_VERSION),
  id: sessionIdSchema,
  direction: directionSchema,
  role: roleSchema,
  serverRevision: nonNegativeSafeIntegerSchema,
  peerRevision: nonNegativeSafeIntegerSchema.nullable(),
  summary: storageSyncSummarySchema,
  createdAt: nonNegativeSafeIntegerSchema,
  expiresAt: nonNegativeSafeIntegerSchema,
  chunkSizeBytes: nonNegativeSafeIntegerSchema,
  maxConcurrency: nonNegativeSafeIntegerSchema,
});

function expectedRole(direction: StorageSyncDirection): StorageSyncRole {
  return direction === "local-to-remote" ? "target" : "source";
}

function hasConsistentSessionFields(data: {
  direction: StorageSyncDirection;
  role: StorageSyncRole;
  serverRevision: number;
  summary: { revision: number };
}): boolean {
  return (
    data.role === expectedRole(data.direction) &&
    data.summary.revision === data.serverRevision
  );
}

const storedSessionBaseSchema = storedSessionFieldsSchema.refine(
  hasConsistentSessionFields,
  { message: "Stored storage sync session fields are inconsistent" },
);

const storedFinalizedSessionSchema = z
  .strictObject({
    ...storedSessionFieldsSchema.shape,
    status: z.literal("finalized"),
    finalizedResult: storageSyncFinalizedResultSchema,
  })
  .refine(hasConsistentSessionFields, {
    message: "Stored storage sync session fields are inconsistent",
  });

const storedFinalizedSummarySessionSchema = z
  .strictObject({
    ...storedSessionFieldsSchema.shape,
    status: z.literal("finalized"),
    finalizedResult: storageSyncFinalizeSummarySchema,
  })
  .refine(hasConsistentSessionFields, {
    message: "Stored storage sync session fields are inconsistent",
  });

const storedCreatedSessionSchema = z
  .strictObject({
    ...storedSessionFieldsSchema.shape,
    status: z.string().optional(),
  })
  .refine(hasConsistentSessionFields, {
    message: "Stored storage sync session fields are inconsistent",
  });

type SerializedSessionCore = z.infer<typeof storedSessionFieldsSchema>;
type SerializedSessionBase =
  | SerializedSessionCore
  | (SerializedSessionCore & {
      status: "finalized";
      finalizedResult: StorageSyncFinalizedResult | StorageSyncFinalizeSummary;
    });

/**
 * Versioned JSON payload persisted atomically to disk.
 * 디스크에 원자적으로 기록되는 버전 포함 JSON 페이로드.
 */
export interface VersionedJsonPayload {
  readonly version: number;
}

/**
 * Returns the full finalized result when present, or null for summary-only records.
 * 전체 완료 결과가 존재하면 그대로 반환하고, 요약 전용 레코드이면 null을 반환한다.
 */
export function normalizeFinalizedResult(
  value: StorageSyncFinalizedResult | StorageSyncFinalizeSummary,
): StorageSyncFinalizedResult | null {
  return "status" in value ? value : null;
}

/**
 * Builds the hydrated created session state from validated base fields.
 * 검증된 기본 필드에서 하이드레이션이 필요한 생성 상태 세션을 만든다.
 */
function buildCreatedSession(data: SerializedSessionCore): StorageSyncSession {
  return {
    id: data.id,
    direction: data.direction,
    role: data.role,
    status: "created",
    serverRevision: data.serverRevision,
    peerRevision: data.peerRevision,
    summary: data.summary,
    createdAt: data.createdAt,
    expiresAt: data.expiresAt,
    chunkSizeBytes: data.chunkSizeBytes,
    maxConcurrency: data.maxConcurrency,
    needsHydration: true,
  };
}

/**
 * Parses a persisted storage-sync session JSON string into a typed session state.
 * 저장된 스토리지 동기화 세션 JSON 문자열을 타입화된 세션 상태로 파싱한다.
 */
function parseStoredSessionJson(text: string): StorageSyncSession | null {
  const finalized = safeParseJsonWithSchema(text, storedFinalizedSessionSchema);
  if (finalized === null) return null;
  if (finalized.success) {
    const data = finalized.data;
    return {
      id: data.id,
      direction: data.direction,
      role: data.role,
      status: "finalized",
      serverRevision: data.serverRevision,
      peerRevision: data.peerRevision,
      summary: data.summary,
      createdAt: data.createdAt,
      expiresAt: data.expiresAt,
      chunkSizeBytes: data.chunkSizeBytes,
      maxConcurrency: data.maxConcurrency,
      finalizedResult: data.finalizedResult,
    };
  }
  const finalizedSummary = safeParseJsonWithSchema(
    text,
    storedFinalizedSummarySessionSchema,
  );
  if (finalizedSummary?.success) {
    return buildCreatedSession(finalizedSummary.data);
  }
  const created = safeParseJsonWithSchema(text, storedCreatedSessionSchema);
  if (created?.success) {
    return buildCreatedSession(created.data);
  }
  const base = safeParseJsonWithSchema(text, storedSessionBaseSchema);
  return base?.success ? buildCreatedSession(base.data) : null;
}

export function serializeSessionBase(
  session: StorageSyncSession,
): SerializedSessionBase {
  const core: SerializedSessionCore = {
    version: STORAGE_SYNC_SESSION_FILE_VERSION,
    id: session.id,
    direction: session.direction,
    role: session.role,
    serverRevision: session.serverRevision,
    peerRevision: session.peerRevision ?? null,
    summary: session.summary,
    createdAt: session.createdAt,
    expiresAt: session.expiresAt,
    chunkSizeBytes: session.chunkSizeBytes,
    maxConcurrency: session.maxConcurrency,
  };
  if (session.status === "finalized" && session.finalizedResult) {
    return {
      ...core,
      status: "finalized",
      finalizedResult: session.finalizedResult,
    };
  }
  return core;
}

export function writeJsonAtomic(
  filePath: string,
  value: VersionedJsonPayload,
): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tempPath, JSON.stringify(value), "utf8");
  fs.renameSync(tempPath, filePath);
}

export class StorageSyncSessionPersistence {
  private readonly rootPath: string;
  private readonly now: () => number;

  constructor(rootPath?: string, now: () => number = () => Date.now()) {
    this.rootPath = path.resolve(rootPath ?? "");
    this.now = now;
  }

  sessionDirectory(id: string): string {
    if (!sessionIdSchema.safeParse(id).success) {
      throw new Error("Invalid storage sync session id");
    }
    return path.join(this.rootPath, id);
  }

  metadataPath(id: string): string {
    return path.join(this.sessionDirectory(id), "session.json");
  }

  saveBase(session: StorageSyncSession): void {
    writeJsonAtomic(
      this.metadataPath(session.id),
      serializeSessionBase(session),
    );
  }

  cleanup(id: string): void {
    fs.rmSync(this.sessionDirectory(id), { recursive: true, force: true });
  }

  loadActiveSessions(): StorageSyncSession[] {
    fs.mkdirSync(this.rootPath, { recursive: true });
    const sessions: StorageSyncSession[] = [];
    const now = this.now();
    for (const entry of fs.readdirSync(this.rootPath, {
      withFileTypes: true,
    })) {
      if (!entry.isDirectory() || !sessionIdSchema.safeParse(entry.name).success) {
        continue;
      }
      const metadataPath = this.metadataPath(entry.name);
      let session: StorageSyncSession | null;
      try {
        session = parseStoredSessionJson(
          fs.readFileSync(metadataPath, "utf8"),
        );
      } catch {
        this.cleanup(entry.name);
        continue;
      }
      if (!session || session.expiresAt <= now) {
        this.cleanup(entry.name);
        continue;
      }
      sessions.push(session);
    }
    return sessions;
  }
}
