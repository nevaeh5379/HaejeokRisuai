import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { join, resolve } from "node:path";
import type { LocalBackupDatabaseStreamSession } from "../protocol/api.ts";
import {
  MAX_FRAGMENT_RECORDS,
  Manifest,
  type StreamManifestInput,
} from "../stream/databaseBackup.ts";

/**
 * Compatibility alias of the canonical streamed-fragment record bound in
 * stream/databaseBackup.ts, so Node export/import/session validation always consume
 * the same value as the frontend and the aggregate collector.
 */
export const LOCAL_BACKUP_DATABASE_STREAM_MAX_FRAGMENT_RECORDS =
  MAX_FRAGMENT_RECORDS;
export const LOCAL_BACKUP_DATABASE_STREAM_MAX_REQUEST_RECORDS = 64;
export const LOCAL_BACKUP_DATABASE_STREAM_TTL_MS = 60 * 60 * 1000;

export const LOCAL_BACKUP_DATABASE_RECORD_TYPES = [
  "meta",
  "author-note",
  "author-note-settings",
  "setting",
  "plugin-storage",
  "plugin",
  "module",
  "preset",
  "character",
  "chat",
  "branch",
  "active-branch",
  "message",
] as const;

export type LocalBackupDatabaseRecordType =
  (typeof LOCAL_BACKUP_DATABASE_RECORD_TYPES)[number];

const LOCAL_BACKUP_DATABASE_RECORD_TYPE_STRINGS: readonly string[] =
  LOCAL_BACKUP_DATABASE_RECORD_TYPES;

export type LocalBackupDatabaseStreamManifest = Manifest;

export interface LocalBackupDatabaseStreamRecord {
  type: string;
}

export interface LocalBackupDatabaseStreamRecordAdapter<
  TRecord extends LocalBackupDatabaseStreamRecord,
  TState,
> {
  createValidationState(): TState;
  cloneValidationState(state: TState): TState;
  decodeRecord(value: unknown): TRecord;
  encodeRecord(record: TRecord): unknown;
  validateRecord(record: TRecord, index: number, state: TState): void;
  getSourceRevision(state: TState): number | null;
}

export interface LocalBackupDatabaseStreamPrepared {
  id: string;
  filePath: string;
  sourceRevision: number;
  recordCount: number;
  counts: Record<string, number>;
}

interface InternalSession<TState, TFinalized> {
  id: string;
  directoryPath: string;
  filePath: string;
  createdAt: number;
  expiresAt: number;
  nextFragmentIndex: number;
  currentFragmentRecords: number;
  recordCount: number;
  counts: Record<string, number>;
  validationState: TState;
  writeInProgress: boolean;
  finalizedResult?: TFinalized;
}

export class LocalBackupDatabaseStreamError extends Error {
  readonly code: string;
  constructor(message: string, code = "local_backup_database_stream_error") {
    super(message);
    this.code = code;
    this.name = "LocalBackupDatabaseStreamError";
  }
}

function cloneCounts(counts: Record<string, number>): Record<string, number> {
  return { ...counts };
}

function serializeSession<TState, TFinalized>(
  session: InternalSession<TState, TFinalized>,
): LocalBackupDatabaseStreamSession {
  return {
    id: session.id,
    nextFragmentIndex: session.nextFragmentIndex,
    recordCount: session.recordCount,
    createdAt: session.createdAt,
    expiresAt: session.expiresAt,
  };
}

function isAllowedRecordType(type: string): boolean {
  return LOCAL_BACKUP_DATABASE_RECORD_TYPE_STRINGS.includes(type);
}

function translateRecordError(
  error: unknown,
): LocalBackupDatabaseStreamError {
  if (error instanceof LocalBackupDatabaseStreamError) return error;
  const code =
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
      ? error.code
      : "invalid_record";
  return new LocalBackupDatabaseStreamError(
    error instanceof Error ? error.message : String(error),
    code,
  );
}

export class LocalBackupDatabaseStreamStore<
  TRecord extends LocalBackupDatabaseStreamRecord,
  TState,
  TFinalized extends object = object,
> {
  private readonly rootPath: string;
  private readonly ttlMs: number;
  private readonly sessions = new Map<
    string,
    InternalSession<TState, TFinalized>
  >();

  private readonly adapter: LocalBackupDatabaseStreamRecordAdapter<
    TRecord,
    TState
  >;
  constructor(
    rootPath: string,
    adapter: LocalBackupDatabaseStreamRecordAdapter<TRecord, TState>,
    options: { ttlMs?: number } = {},
  ) {
    this.adapter = adapter;
    this.rootPath = resolve(rootPath);
    this.ttlMs =
      Number.isSafeInteger(options.ttlMs) && Number(options.ttlMs) > 0
        ? Number(options.ttlMs)
        : LOCAL_BACKUP_DATABASE_STREAM_TTL_MS;
  }

  async create(): Promise<LocalBackupDatabaseStreamSession> {
    await this.cleanupExpired();
    const id = randomUUID();
    const directoryPath = join(this.rootPath, id);
    const filePath = join(directoryPath, "database.ndjson.part");
    const createdAt = Date.now();
    const session: InternalSession<TState, TFinalized> = {
      id,
      directoryPath,
      filePath,
      createdAt,
      expiresAt: createdAt + this.ttlMs,
      nextFragmentIndex: 1,
      currentFragmentRecords: 0,
      recordCount: 0,
      counts: {},
      validationState: this.adapter.createValidationState(),
      writeInProgress: false,
    };
    await fs.mkdir(directoryPath, { recursive: true });
    await fs.writeFile(filePath, new Uint8Array());
    this.sessions.set(id, session);
    return serializeSession(session);
  }

  private require(id: string): InternalSession<TState, TFinalized> {
    const session = this.sessions.get(id);
    if (!session) {
      throw new LocalBackupDatabaseStreamError(
        "Local backup database stream session was not found or expired",
        "session_not_found",
      );
    }

    if (session.expiresAt <= Date.now()) {
      this.sessions.delete(id);
      void fs.rm(session.directoryPath, {
        recursive: true,
        force: true,
      });
      throw new LocalBackupDatabaseStreamError(
        "Local backup database stream session expired",
        "session_expired",
      );
    }
    return session;
  }

  private requireWritable(session: InternalSession<TState, TFinalized>): void {
    if (session.finalizedResult) {
      throw new LocalBackupDatabaseStreamError(
        "Local backup database stream session is already finalized",
        "session_finalized",
      );
    }

    if (session.writeInProgress) {
      throw new LocalBackupDatabaseStreamError(
        "A database stream write is already in progress",
        "write_in_progress",
      );
    }
  }

  private requireFragmentOrder(
    session: InternalSession<TState, TFinalized>,
    fragmentIndex: number,
  ): void {
    if (
      !Number.isSafeInteger(fragmentIndex) ||
      fragmentIndex !== session.nextFragmentIndex
    ) {
      throw new LocalBackupDatabaseStreamError(
        `Expected database fragment ${session.nextFragmentIndex}`,
        "fragment_order_mismatch",
      );
    }
  }

  private requireRecordBatchSize(records: readonly object[]): void {
    if (
      records.length === 0 ||
      records.length > LOCAL_BACKUP_DATABASE_STREAM_MAX_REQUEST_RECORDS
    ) {
      throw new LocalBackupDatabaseStreamError(
        `Each database stream request must contain 1-${LOCAL_BACKUP_DATABASE_STREAM_MAX_REQUEST_RECORDS} records`,
        "invalid_record_batch",
      );
    }
  }

  private encodeFragmentLines(
    session: InternalSession<TState, TFinalized>,
    encodedRecords: readonly object[],
    candidateState: TState,
    candidateCounts: Record<string, number>,
  ): string[] {
    const lines: string[] = [];
    let recordIndex = session.recordCount;
    for (const encoded of encodedRecords) {
      const record = this.adapter.decodeRecord(encoded);
      if (!isAllowedRecordType(record.type)) {
        throw new LocalBackupDatabaseStreamError(
          `Unsupported portable database record type '${String(record.type)}'`,
          "unsupported_record_type",
        );
      }

      this.adapter.validateRecord(record, recordIndex, candidateState);
      candidateCounts[record.type] = (candidateCounts[record.type] ?? 0) + 1;
      lines.push(`${JSON.stringify(this.adapter.encodeRecord(record))}\n`);
      recordIndex++;
    }
    return lines;
  }

  private async persistFragment(options: {
    session: InternalSession<TState, TFinalized>;
    lines: string[];
    addedRecords: number;
    fragmentComplete: boolean;
    candidateState: TState;
    candidateCounts: Record<string, number>;
  }): Promise<LocalBackupDatabaseStreamSession> {
    const {
      session,
      lines,
      addedRecords,
      fragmentComplete,
      candidateState,
      candidateCounts,
    } = options;
    session.writeInProgress = true;
    try {
      await fs.appendFile(session.filePath, lines.join(""), "utf8");
      session.validationState = candidateState;
      session.counts = candidateCounts;
      session.recordCount += addedRecords;
      session.currentFragmentRecords += addedRecords;
      if (fragmentComplete) {
        session.nextFragmentIndex++;
        session.currentFragmentRecords = 0;
      }
      session.expiresAt = Date.now() + this.ttlMs;
      return serializeSession(session);
    } finally {
      session.writeInProgress = false;
    }
  }

  async appendRecords(
    id: string,
    input: {
      fragmentIndex?: number;
      records?: readonly object[];
      fragmentComplete?: boolean;
    },
  ): Promise<LocalBackupDatabaseStreamSession> {
    const session = this.require(id);
    this.requireWritable(session);

    const fragmentIndex = Number(input.fragmentIndex);
    this.requireFragmentOrder(session, fragmentIndex);

    const encodedRecords: readonly object[] = Array.isArray(input.records)
      ? input.records
      : [];
    this.requireRecordBatchSize(encodedRecords);

    if (
      session.currentFragmentRecords + encodedRecords.length >
      LOCAL_BACKUP_DATABASE_STREAM_MAX_FRAGMENT_RECORDS
    ) {
      throw new LocalBackupDatabaseStreamError(
        "Portable database fragment contains too many records",
        "fragment_too_large",
      );
    }

    const candidateState = this.adapter.cloneValidationState(
      session.validationState,
    );
    const candidateCounts = cloneCounts(session.counts);

    let lines: string[];
    try {
      lines = this.encodeFragmentLines(
        session,
        encodedRecords,
        candidateState,
        candidateCounts,
      );
    } catch (error: unknown) {
      throw translateRecordError(error);
    }

    return this.persistFragment({
      session,
      lines,
      addedRecords: encodedRecords.length,
      fragmentComplete: input.fragmentComplete === true,
      candidateState,
      candidateCounts,
    });
  }

  getFinalizedResult(id: string): TFinalized | null {
    return this.require(id).finalizedResult ?? null;
  }

  async markFinalized(id: string, result: TFinalized): Promise<void> {
    const session = this.require(id);
    session.finalizedResult = result;
    session.expiresAt = Date.now() + this.ttlMs;
    await fs.rm(session.directoryPath, {
      recursive: true,
      force: true,
    });
  }

  prepareFinalize(
    id: string,
    manifest: StreamManifestInput | undefined,
  ): LocalBackupDatabaseStreamPrepared {
    const session = this.require(id);
    if (session.finalizedResult) {
      throw new LocalBackupDatabaseStreamError(
        "Local backup database stream session is already finalized",
        "session_finalized",
      );
    }

    if (session.writeInProgress) {
      throw new LocalBackupDatabaseStreamError(
        "Database stream write is still in progress",
        "write_in_progress",
      );
    }

    const typedManifest = this.validateManifest(manifest, session);
    return {
      id,
      filePath: session.filePath,
      sourceRevision: typedManifest.revision,
      recordCount: typedManifest.totalRecords,
      counts: cloneCounts(session.counts),
    };
  }

  private requireManifestCompleteness(
    parsed: Manifest,
    session: InternalSession<TState, TFinalized>,
  ): void {
    if (session.currentFragmentRecords !== 0) {
      throw new LocalBackupDatabaseStreamError(
        "Portable database stream ended with an incomplete fragment",
        "incomplete_fragment",
      );
    }

    const completedFragments = session.nextFragmentIndex - 1;
    if (
      parsed.totalFragments !== completedFragments ||
      parsed.totalRecords !== session.recordCount
    ) {
      throw new LocalBackupDatabaseStreamError(
        `Portable database stream is incomplete (${completedFragments}/${parsed.totalFragments} fragments, ${session.recordCount}/${parsed.totalRecords} records)`,
        "incomplete_stream",
      );
    }
  }

  private requireManifestCounts(
    parsed: Manifest,
    session: InternalSession<TState, TFinalized>,
  ): void {
    for (const type of LOCAL_BACKUP_DATABASE_RECORD_TYPES) {
      if ((parsed.counts[type] ?? 0) !== (session.counts[type] ?? 0)) {
        throw new LocalBackupDatabaseStreamError(
          `Portable database stream ${type} count does not match`,
          "record_count_mismatch",
        );
      }
    }

    for (const [type, count] of Object.entries(parsed.counts)) {
      if (!isAllowedRecordType(type) && Number(count) !== 0) {
        throw new LocalBackupDatabaseStreamError(
          `Portable database stream contains unsupported record type '${type}'`,
          "unsupported_record_type",
        );
      }
    }
  }

  private validateManifest(
    manifest: StreamManifestInput | undefined,
    session: InternalSession<TState, TFinalized>,
  ): Manifest {
    const parsed = Manifest.read(manifest);
    if (!parsed) {
      throw new LocalBackupDatabaseStreamError(
        "Portable database stream manifest is invalid",
        "invalid_manifest",
      );
    }

    this.requireManifestCompleteness(parsed, session);

    if (
      parsed.revision !==
      this.adapter.getSourceRevision(session.validationState)
    ) {
      throw new LocalBackupDatabaseStreamError(
        "Portable database stream revision does not match",
        "revision_mismatch",
      );
    }

    this.requireManifestCounts(parsed, session);
    return parsed;
  }

  async cleanup(id: string): Promise<void> {
    const session = this.sessions.get(id);
    this.sessions.delete(id);
    if (session) {
      await fs.rm(session.directoryPath, {
        recursive: true,
        force: true,
      });
    }
  }

  async cleanupExpired(): Promise<void> {
    const now = Date.now();
    const expired: string[] = [];
    for (const [id, session] of this.sessions) {
      if (session.expiresAt <= now) expired.push(id);
    }

    await Promise.all(expired.map((id) => this.cleanup(id)));
  }
}
