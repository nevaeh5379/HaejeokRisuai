"use strict";

import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { z } from "zod";
import { parseJsonObject } from "../../../../shared/protocol/jsonValue.ts";
import { writeJsonAtomic } from "./storageSyncPersistence.ts";
import {
  StorageSyncSqlRecordError,
  readStorageSyncSqlRecords,
} from "./storageSyncSqlRecords.ts";
import type {
  StorageSyncSqlRecord,
  StorageSyncSqlValidationResult,
} from "./storageSyncSqlRecords.ts";
import { hashReadable } from "./storageSyncStaging.ts";
import {
  hasErrorCode,
  requireChunkBuffer,
  requireChunkOffset,
  requireSessionId,
  statFileIfExists,
  writeFileChunk,
} from "./storageSyncShared.ts";

const STORAGE_SYNC_SQL_FORMAT_VERSION = 1;
const MAX_SYNC_SQL_STREAM_BYTES = 64 * 1024 * 1024 * 1024;
const MAX_SYNC_SQL_RECORDS = 5_000_000;
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const HEX64_PATTERN = /^[0-9a-f]{64}$/;
const EMPTY_SHA256 = crypto.createHash("sha256").digest("hex");

const sqlPlanInputSchema = z.object({
  formatVersion: z.unknown().optional(),
  size: z.unknown().optional(),
  recordCount: z.unknown().optional(),
  sha256: z.unknown().optional(),
});

const sqlStreamProgressSchema = z.object({
  offset: z.number().refine((n) => Number.isSafeInteger(n) && n >= 0),
  state: z.string(),
});

/** Failure raised while validating or staging storage-sync SQL streams. 저장소 동기화 SQL 스트림 검증·스테이징 실패. */
class StorageSyncSqlError extends Error {
  readonly code: string;
  recordIndex?: number | null;

  /** Creates a SQL staging error with an optional error code. 선택적 오류 코드를 가진 SQL 스테이징 오류를 생성한다. */
  constructor(message?: string, code: string = "invalid_sql_stream") {
    super(message);
    this.name = "StorageSyncSqlError";
    this.code = code;
  }
}

/** Builds a storage-sync SQL error with the given code. 지정된 코드로 저장소 동기화 SQL 오류를 생성한다. */
function makeSqlError(
  message: string,
  code: string = "invalid_sql_stream",
): StorageSyncSqlError {
  return new StorageSyncSqlError(message, code);
}

/** Validated SQL stream plan fields. 검증된 SQL 스트림 플랜 필드. */
interface SqlStreamPlan {
  formatVersion: number;
  size: number;
  recordCount: number;
  sha256: string;
}

/** SQL stream plan with its on-disk staging progress. 디스크 스테이징 진행 상태가 포함된 SQL 스트림 플랜. */
interface SqlStreamState extends SqlStreamPlan {
  offset: number;
  state: string;
}

/** Serialized SQL stream plan returned to API consumers. API 소비자에게 반환되는 직렬화된 SQL 스트림 플랜. */
interface SerializedSqlPlan extends SqlStreamState {
  status: unknown;
}

/** Mutable view of the storage-sync session mutated by SQL staging. SQL 스테이징이 변경하는 저장소 동기화 세션의 가변 뷰. */
interface SqlStagingSession {
  id?: unknown;
  role?: unknown;
  status?: unknown;
  assets?: unknown;
  sql?: unknown;
  sqlUploadInProgress?: unknown;
  peerRevision?: unknown;
}

/** Options accepted by SQL stream validation. SQL 스트림 검증 옵션. */
interface SqlValidateOptions {
  onRecord?: (record: StorageSyncSqlRecord, index: number) => unknown;
}

/** Checks whether a number is a non-negative safe integer within a bound. 범위 내 음이 아닌 안전 정수인지 확인한다. */
function isBoundedInteger(value: number, max: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && value <= max;
}

/** Validates SQL stream plan fields without throwing. 예외를 던지지 않고 SQL 스트림 플랜 필드를 검증한다. */
function parsePlanFields(input: unknown): SqlStreamPlan | null {
  const parsed = sqlPlanInputSchema.safeParse(input);
  if (!parsed.success) return null;
  const formatVersion = Number(parsed.data.formatVersion);
  const size = Number(parsed.data.size);
  const recordCount = Number(parsed.data.recordCount);
  const sha256Value = parsed.data.sha256;
  const sha256 =
    typeof sha256Value === "string" ? sha256Value.toLowerCase() : "";
  if (
    formatVersion !== STORAGE_SYNC_SQL_FORMAT_VERSION ||
    !isBoundedInteger(size, MAX_SYNC_SQL_STREAM_BYTES) ||
    !isBoundedInteger(recordCount, MAX_SYNC_SQL_RECORDS) ||
    !HEX64_PATTERN.test(sha256) ||
    (size === 0) !== (recordCount === 0)
  ) {
    return null;
  }
  return { formatVersion, size, recordCount, sha256 };
}

/** Validates and normalizes an incoming SQL stream plan descriptor. 수신된 SQL 스트림 플랜 서술자를 검증하고 정규화한다. */
function normalizePlan(input: unknown): SqlStreamPlan {
  const plan = parsePlanFields(input);
  if (!plan) {
    throw new StorageSyncSqlError("Storage sync SQL stream plan is invalid");
  }
  return plan;
}

/** Parses the persisted SQL stream state attached to a session. 세션에 첨부된 영속 SQL 스트림 상태를 파싱한다. */
function parseSqlStreamState(value: unknown): SqlStreamState | null {
  const plan = parsePlanFields(value);
  if (!plan) return null;
  const progress = sqlStreamProgressSchema.safeParse(value);
  if (!progress.success) return null;
  return {
    ...plan,
    offset: progress.data.offset,
    state: progress.data.state,
  };
}

/** Serializes the session SQL plan for API responses. API 응답용 세션 SQL 플랜을 직렬화한다. */
function serializePlan(session: SqlStagingSession): SerializedSqlPlan {
  const state = parseSqlStreamState(session.sql);
  if (!state) {
    throw new StorageSyncSqlError(
      "Storage sync SQL stream has not been planned",
    );
  }

  return { ...state, status: session.status };
}

/** Converts a session peer revision into the record validator option. 세션 피어 리비전을 레코드 검증기 옵션으로 변환한다. */
function parseExpectedSourceRevision(
  value: unknown,
): number | null | undefined {
  if (typeof value === "number") return value;
  if (value === null) return null;
  return undefined;
}

/** On-disk staging store for storage-sync SQL streams. 저장소 동기화 SQL 스트림용 디스크 스테이징 저장소. */
class StorageSyncSqlStagingStore {
  private readonly rootPath: string;

  /** Creates a staging store rooted at the given directory. 지정된 디렉터리를 루트로 하는 스테이징 저장소를 생성한다. */
  constructor(rootPath: string) {
    this.rootPath = path.resolve(rootPath);
  }

  /** Resolves and validates the on-disk directory for a session. 세션의 디스크 디렉터리를 해석하고 검증한다. */
  sessionDirectory(sessionId: string): string {
    if (!SESSION_ID_PATTERN.test(sessionId)) {
      throw new StorageSyncSqlError("Invalid storage sync session id");
    }

    return path.join(this.rootPath, sessionId);
  }

  /** Resolves the staged SQL file path for a session. 세션의 스테이징된 SQL 파일 경로를 해석한다. */
  filePath(sessionId: string): string {
    return path.join(this.sessionDirectory(sessionId), "sql.ndjson.part");
  }

  /** Resolves the SQL plan file path for a session. 세션의 SQL 플랜 파일 경로를 해석한다. */
  planPath(sessionId: string): string {
    return path.join(this.sessionDirectory(sessionId), "sql-plan.json");
  }

  /** Persists the SQL plan file for a session. 세션의 SQL 플랜 파일을 영속화한다. */
  persistPlan(session: SqlStagingSession): void {
    const state = parseSqlStreamState(session.sql);
    if (!state) {
      throw new StorageSyncSqlError(
        "Storage sync SQL stream has not been planned",
      );
    }
    writeJsonAtomic(this.planPath(requireSessionId(session)), {
      version: 1,
      formatVersion: state.formatVersion,
      size: state.size,
      recordCount: state.recordCount,
      sha256: state.sha256,
    });
  }

  /** Declares and initializes a SQL stream plan for a target session. 대상 세션의 SQL 스트림 플랜을 선언하고 초기화한다. */
  async plan(
    session: SqlStagingSession,
    input: unknown,
  ): Promise<SerializedSqlPlan> {
    if (session.role !== "target") {
      throw new StorageSyncSqlError(
        "Only target sync sessions accept SQL streams",
      );
    }

    if (session.sql) return serializePlan(session);
    if (session.assets && session.status !== "assets-ready") {
      throw new StorageSyncSqlError(
        "Storage sync assets must finish before SQL staging begins",
        "assets_not_ready",
      );
    }

    const plan = normalizePlan(input);
    const sessionId = requireSessionId(session);
    const filePath = this.filePath(sessionId);
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    session.sql = {
      ...plan,
      offset: 0,
      state: plan.size === 0 ? "ready" : "pending",
    };
    session.sqlUploadInProgress = false;
    if (plan.size === 0) {
      if (plan.sha256 !== EMPTY_SHA256) {
        delete session.sql;
        throw new StorageSyncSqlError(
          "Empty SQL stream checksum mismatch",
          "sql_checksum_mismatch",
        );
      }
      await fs.promises.writeFile(filePath, Buffer.alloc(0));
      session.status = "sql-ready";
    } else {
      session.status = "receiving-sql";
    }

    try {
      this.persistPlan(session);
    } catch (error) {
      delete session.sql;
      session.status = session.assets ? "assets-ready" : "created";
      await this.cleanupSql(sessionId);
      throw error;
    }
    return serializePlan(session);
  }

  /** Returns the serialized SQL plan for the session. 세션의 직렬화된 SQL 플랜을 반환한다. */
  getPlan(session: SqlStagingSession): SerializedSqlPlan {
    return serializePlan(session);
  }

  /** Appends a SQL stream chunk to the staged file. 스테이징된 파일에 SQL 스트림 청크를 추가한다. */
  async writeChunk(
    session: SqlStagingSession,
    offset: unknown,
    data: unknown,
  ): Promise<SerializedSqlPlan> {
    const state =
      session.role === "target" ? parseSqlStreamState(session.sql) : null;
    if (!state) {
      throw new StorageSyncSqlError("Storage sync SQL stream is not planned");
    }
    session.sql = state;
    const buffer = requireChunkBuffer(data, "SQL", makeSqlError);
    const chunkOffset = requireChunkOffset(
      state.offset,
      offset,
      "SQL",
      makeSqlError,
    );
    if (chunkOffset + buffer.length > state.size) {
      throw new StorageSyncSqlError(
        "Storage sync SQL chunk exceeds declared size",
        "sql_size_mismatch",
      );
    }

    if (state.state === "ready") return serializePlan(session);
    if (session.sqlUploadInProgress) {
      throw new StorageSyncSqlError(
        "Storage sync SQL upload is already in progress",
        "sql_upload_in_progress",
      );
    }

    session.sqlUploadInProgress = true;
    try {
      const filePath = this.filePath(requireSessionId(session));
      await writeFileChunk(filePath, chunkOffset, buffer, () => {
        throw new StorageSyncSqlError(
          "Storage sync SQL chunk write made no progress",
          "sql_write_failed",
        );
      });
      state.offset += buffer.length;
      state.state = "receiving";
      await this.finalizeSqlWrite(filePath, state, session);
      return serializePlan(session);
    } finally {
      session.sqlUploadInProgress = false;
    }
  }

  /** Finalizes the SQL stream once its full size arrives, verifying the checksum. 전체 크기가 도착하면 체크섬을 검증하고 SQL 스트림을 마무리한다. */
  private async finalizeSqlWrite(
    filePath: string,
    state: SqlStreamState,
    session: SqlStagingSession,
  ): Promise<void> {
    if (state.offset !== state.size) {
      session.status = "receiving-sql";
      return;
    }
    const digest = await hashReadable(fs.createReadStream(filePath));
    if (digest !== state.sha256) {
      await fs.promises.rm(filePath, { force: true });
      state.offset = 0;
      state.state = "pending";
      throw new StorageSyncSqlError(
        "Storage sync SQL stream checksum mismatch",
        "sql_checksum_mismatch",
      );
    }
    state.state = "ready";
    session.status = "sql-ready";
  }

  /** Validates the staged SQL stream records. 스테이징된 SQL 스트림 레코드를 검증한다. */
  async validate(
    session: SqlStagingSession,
    options: SqlValidateOptions = {},
  ): Promise<StorageSyncSqlValidationResult> {
    const state =
      session.role === "target" ? parseSqlStreamState(session.sql) : null;
    if (!state || state.state !== "ready" || state.offset !== state.size) {
      throw new StorageSyncSqlError(
        "Storage sync SQL stream is not ready for validation",
        "sql_not_ready",
      );
    }

    try {
      return await readStorageSyncSqlRecords(
        this.filePath(requireSessionId(session)),
        {
          expectedRecordCount: state.recordCount,
          expectedSourceRevision: parseExpectedSourceRevision(
            session.peerRevision,
          ),
          onRecord: options.onRecord,
        },
      );
    } catch (error) {
      if (!(error instanceof StorageSyncSqlRecordError)) throw error;
      const wrapped = new StorageSyncSqlError(error.message, error.code);
      wrapped.recordIndex = error.recordIndex;
      throw wrapped;
    }
  }

  /** Restores SQL staging state from disk for a session. 디스크에서 세션의 SQL 스테이징 상태를 복원한다. */
  async hydrateSession(session: SqlStagingSession): Promise<boolean> {
    if (session.sql) return true;
    const sessionId = requireSessionId(session);
    const plan = await this.loadPersistedPlan(sessionId);
    if (!plan) return false;
    const state = await this.hydrateSqlStream(
      this.filePath(sessionId),
      plan,
    );
    if (!state) {
      await this.cleanupSql(sessionId);
      return false;
    }
    session.sql = state;
    session.sqlUploadInProgress = false;
    session.status = state.state === "ready" ? "sql-ready" : "receiving-sql";
    return true;
  }

  /** Loads and validates the persisted SQL plan file. 영속 SQL 플랜 파일을 로드하고 검증한다. */
  private async loadPersistedPlan(
    sessionId: string,
  ): Promise<SqlStreamPlan | null> {
    let raw: unknown;
    try {
      raw = JSON.parse(
        await fs.promises.readFile(this.planPath(sessionId), "utf8"),
      );
    } catch (error) {
      if (hasErrorCode(error, "ENOENT")) return null;
      await this.cleanupSql(sessionId);
      return null;
    }
    const parsed = parseJsonObject(raw);
    const plan = parsed && parsed.version === 1 ? parsePlanFields(parsed) : null;
    if (!plan) {
      await this.cleanupSql(sessionId);
      return null;
    }
    return plan;
  }

  /** Hydrates the staged SQL file state for a validated plan. 검증된 플랜의 스테이징 SQL 파일 상태를 하이드레이션한다. */
  private async hydrateSqlStream(
    filePath: string,
    plan: SqlStreamPlan,
  ): Promise<SqlStreamState | null> {
    const disk = await statFileIfExists(filePath);
    let actualSize = disk.size;
    let exists = disk.exists;
    if (actualSize > plan.size) {
      await fs.promises.rm(filePath, { force: true });
      actualSize = 0;
      exists = false;
    }
    let state = actualSize > 0 ? "receiving" : "pending";
    if (plan.size === 0) {
      if (plan.sha256 !== EMPTY_SHA256) return null;
      if (!exists) {
        await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
        await fs.promises.writeFile(filePath, Buffer.alloc(0));
      }
      state = "ready";
    } else if (exists && actualSize === plan.size) {
      const digest = await hashReadable(fs.createReadStream(filePath));
      if (digest === plan.sha256) {
        state = "ready";
      } else {
        await fs.promises.rm(filePath, { force: true });
        actualSize = 0;
        state = "pending";
      }
    }
    return { ...plan, offset: actualSize, state };
  }

  /** Removes the staged SQL file and plan for a session. 세션의 스테이징 SQL 파일과 플랜을 제거한다. */
  async cleanupSql(sessionId: string): Promise<void> {
    await Promise.all([
      fs.promises.rm(this.filePath(sessionId), { force: true }),
      fs.promises.rm(this.planPath(sessionId), { force: true }),
    ]);
  }
}

export {
  STORAGE_SYNC_SQL_FORMAT_VERSION,
  MAX_SYNC_SQL_STREAM_BYTES,
  MAX_SYNC_SQL_RECORDS,
  StorageSyncSqlError,
  StorageSyncSqlStagingStore,
  normalizePlan,
  serializePlan,
  type SerializedSqlPlan,
  type SqlStagingSession,
  type SqlStreamPlan,
  type SqlStreamState,
};