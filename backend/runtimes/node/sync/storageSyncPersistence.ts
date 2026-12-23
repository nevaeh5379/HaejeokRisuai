"use strict";

import * as fs from "node:fs";
import * as path from "node:path";
import type { JsonObject, JsonValue } from "../../../../shared/protocol/json.ts";
import { parseJsonObject } from "../../../../shared/protocol/jsonValue.ts";
import type {
  StorageSyncDirection,
  StorageSyncRole,
  StorageSyncSession,
} from "./storageSync.ts";

export const STORAGE_SYNC_SESSION_FILE_VERSION = 1;
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export interface StorageSyncFinalizedResult {
  status: "completed";
  revision: number;
  sourceRevision: number;
  recordCount: number;
  recoveryId: string;
  [key: string]: JsonValue;
}

function isNonNegativeSafeInteger(value: unknown): boolean {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function normalizeFinalizedResult(
  value: unknown,
): StorageSyncFinalizedResult | null {
  const raw = parseJsonObject(value);
  if (!raw || raw.status !== "completed") return null;
  if (!isNonNegativeSafeInteger(raw.revision)) return null;
  if (!isNonNegativeSafeInteger(raw.sourceRevision)) return null;
  if (!isNonNegativeSafeInteger(raw.recordCount)) return null;
  const recoveryId = raw.recoveryId;
  if (typeof recoveryId !== "string" || !SESSION_ID_PATTERN.test(recoveryId)) {
    return null;
  }
  return {
    ...raw,
    status: "completed",
    revision: Number(raw.revision),
    sourceRevision: Number(raw.sourceRevision),
    recordCount: Number(raw.recordCount),
    recoveryId,
  };
}

function expectedRole(direction: StorageSyncDirection) {
  return direction === "local-to-remote" ? "target" : "source";
}

function sessionIdentity(raw: JsonObject): {
  id: string;
  direction: StorageSyncDirection;
  role: StorageSyncRole;
} | null {
  const id = raw.id;
  const direction = raw.direction;
  if (typeof id !== "string" || !SESSION_ID_PATTERN.test(id)) return null;
  if (direction !== "local-to-remote" && direction !== "remote-to-local") {
    return null;
  }
  if (raw.role !== expectedRole(direction)) return null;
  return { id, direction, role: expectedRole(direction) };
}

function numericField(raw: JsonObject, key: string): number | null {
  const value = raw[key];
  return isNonNegativeSafeInteger(value) ? Number(value) : null;
}

function sessionNumbers(raw: JsonObject) {
  const serverRevision = numericField(raw, "serverRevision");
  const createdAt = numericField(raw, "createdAt");
  const expiresAt = numericField(raw, "expiresAt");
  if (serverRevision === null || createdAt === null || expiresAt === null) {
    return null;
  }
  const peerRevision =
    raw.peerRevision === null
      ? null
      : numericField(raw, "peerRevision");
  if (raw.peerRevision !== null && peerRevision === null) return null;
  return { serverRevision, createdAt, expiresAt, peerRevision };
}

function sessionLimits(raw: JsonObject) {
  const chunkSizeBytes = numericField(raw, "chunkSizeBytes");
  const maxConcurrency = numericField(raw, "maxConcurrency");
  if (chunkSizeBytes === null || maxConcurrency === null) return null;
  return { chunkSizeBytes, maxConcurrency };
}

function normalizeSessionFields(raw: JsonObject): StorageSyncSession | null {
  const identity = sessionIdentity(raw);
  const numbers = sessionNumbers(raw);
  const limits = sessionLimits(raw);
  const summary = parseJsonObject(raw.summary);
  if (
    !identity ||
    !numbers ||
    !limits ||
    !summary ||
    Number(summary.revision) !== numbers.serverRevision
  ) {
    return null;
  }
  return {
    ...identity,
    status: "created",
    serverRevision: numbers.serverRevision,
    peerRevision: numbers.peerRevision,
    summary,
    createdAt: numbers.createdAt,
    expiresAt: numbers.expiresAt,
    chunkSizeBytes: limits.chunkSizeBytes,
    maxConcurrency: limits.maxConcurrency,
  };
}

export function normalizeStoredSession(
  raw: unknown,
): StorageSyncSession | null {
  const parsed = parseJsonObject(raw);
  if (
    !parsed ||
    parsed.version !== STORAGE_SYNC_SESSION_FILE_VERSION
  ) {
    return null;
  }
  const session = normalizeSessionFields(parsed);
  if (!session) return null;
  const finalizedResult = normalizeFinalizedResult(parsed.finalizedResult);
  const finalized = parsed.status === "finalized" && finalizedResult !== null;
  return {
    ...session,
    status: finalized ? "finalized" : "created",
    ...(finalized ? { finalizedResult } : { needsHydration: true }),
  };
}

export function serializeSessionBase(session: StorageSyncSession): JsonObject {
  const result: JsonObject = {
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
    result.status = "finalized";
    result.finalizedResult = session.finalizedResult;
  }
  return result;
}

export function writeJsonAtomic(filePath: string, value: JsonObject): void {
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
    if (!SESSION_ID_PATTERN.test(id)) {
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
      if (!entry.isDirectory() || !SESSION_ID_PATTERN.test(entry.name)) {
        continue;
      }
      const metadataPath = this.metadataPath(entry.name);
      let session: StorageSyncSession | null;
      try {
        session = normalizeStoredSession(
          JSON.parse(fs.readFileSync(metadataPath, "utf8")),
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
