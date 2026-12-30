import {
  LocalBackupDatabaseStreamError,
} from "../../../../shared/backup/src/node/databaseStreamStore.ts";
import {
  LocalBackupExportJobError,
} from "../../../../shared/backup/src/node/export/jobStore.ts";
import {
  LocalBackupImportJobError,
} from "../../../../shared/backup/src/node/import/jobStore.ts";
import {
  BackupImportStagingError,
} from "../../../../shared/backup/src/node/import/stagingStore.ts";
import {
  BackupImportUploadError,
} from "../../../../shared/backup/src/node/import/uploadStore.ts";
import { BackupImportPlanError } from "../../../../shared/backup/src/node/import/plan.ts";
import { StorageSyncFinalizeError } from "../sync/storageSyncFinalize.ts";
import { toServerError } from "../http/serverError.ts";
import type { ServerError } from "../serverTypes.ts";

/** Structured error body returned by local-backup routes. 로컬 백업 라우트가 반환하는 구조화된 오류 본문. */
export interface LocalBackupErrorBody {
  error: string;
  code: string;
  expectedOffset?: number;
  currentRevision?: number;
}

/** Error response produced by a failed local-backup operation. 실패한 로컬 백업 작업의 오류 응답. */
export interface LocalBackupErrorMapping {
  status: number;
  body: LocalBackupErrorBody;
}

/** Codes that map a missing job to 404. 잡 누락을 404로 매핑하는 코드. */
const JOB_NOT_FOUND_CODES = new Set(["job_not_found"]);

/** Upload codes that conflict with the current upload state. 현재 업로드 상태와 충돌하는 코드. */
const UPLOAD_CONFLICT_CODES = new Set([
  "upload_offset_mismatch",
  "upload_incomplete",
  "upload_finalized",
]);

/** Stream codes that map a missing session to 404. 세션 누락을 404로 매핑하는 코드. */
const STREAM_NOT_FOUND_CODES = new Set([
  "session_not_found",
  "session_expired",
]);

/** Stream codes that conflict with the current session state. 현재 세션 상태와 충돌하는 코드. */
const STREAM_CONFLICT_CODES = new Set([
  "write_in_progress",
  "fragment_order_mismatch",
  "session_finalized",
]);

/** Normalizes a finalize-gate error code to a string. finalize 게이트 오류 코드를 문자열로 반환한다. */
function finalizeErrorCode(value: string): string {
  return String(value);
}

/** Maps an export/import job failure. 내보내기/가져오기 잡 실패를 매핑한다. */
function jobErrorMapping(
  error: { code: string },
  serverError: ServerError,
): LocalBackupErrorMapping {
  return {
    status: JOB_NOT_FOUND_CODES.has(error.code) ? 404 : 409,
    body: { error: serverError.message, code: error.code },
  };
}

/** Maps an upload failure. 업로드 실패를 매핑한다. */
function uploadErrorMapping(
  error: BackupImportUploadError,
  serverError: ServerError,
): LocalBackupErrorMapping {
  const body: LocalBackupErrorBody = {
    error: serverError.message,
    code: error.code,
  };
  if (error.expectedOffset !== undefined) {
    body.expectedOffset = error.expectedOffset;
  }
  return {
    status: UPLOAD_CONFLICT_CODES.has(error.code) ? 409 : 400,
    body,
  };
}

/** Maps a database-stream failure. 데이터베이스 스트림 실패를 매핑한다. */
function databaseStreamErrorMapping(
  error: LocalBackupDatabaseStreamError,
  serverError: ServerError,
): LocalBackupErrorMapping {
  let status = 400;
  if (STREAM_NOT_FOUND_CODES.has(error.code)) {
    status = 404;
  } else if (STREAM_CONFLICT_CODES.has(error.code)) {
    status = 409;
  }
  return { status, body: { error: serverError.message, code: error.code } };
}

/** Maps a finalize-gate failure. finalize 게이트 실패를 매핑한다. */
function finalizeErrorMapping(
  error: StorageSyncFinalizeError,
  serverError: ServerError,
): LocalBackupErrorMapping {
  let status = 400;
  if (error.code === "finalize_in_progress") {
    status = 423;
  } else if (error.code === "target_changed") {
    status = 409;
  }
  return {
    status,
    body: { error: serverError.message, code: finalizeErrorCode(error.code) },
  };
}

/** Maps a stale-target revision conflict. 오래된 대상 리비전 충돌을 매핑한다. */
function revisionConflictMapping(
  serverError: ServerError,
): LocalBackupErrorMapping | null {
  const currentRevision = Number(
    serverError.revision ?? serverError.currentRevision ?? Number.NaN,
  );
  if (!Number.isSafeInteger(currentRevision) || currentRevision < 0) {
    return null;
  }
  return {
    status: 409,
    body: {
      error:
        serverError.message ||
        "Database changed before backup restore finalize",
      code: "target_changed",
      currentRevision,
    },
  };
}

/** Maps a database-stream or finalize failure to a route error response. 데이터베이스 스트림 또는 finalize 실패를 라우트 오류 응답으로 매핑한다. */
export function mapLocalBackupDatabaseStreamError(
  error: unknown,
): LocalBackupErrorMapping | null {
  const serverError = toServerError(error);
  if (error instanceof LocalBackupDatabaseStreamError) {
    return databaseStreamErrorMapping(error, serverError);
  }
  if (error instanceof StorageSyncFinalizeError) {
    return finalizeErrorMapping(error, serverError);
  }
  return revisionConflictMapping(serverError);
}

/** Maps a local-backup import failure to a route error response. 로컬 백업 가져오기 실패를 라우트 오류 응답으로 매핑한다. */
export function mapLocalBackupImportError(
  error: unknown,
): LocalBackupErrorMapping | null {
  const serverError = toServerError(error);
  if (
    error instanceof LocalBackupExportJobError ||
    error instanceof LocalBackupImportJobError
  ) {
    return jobErrorMapping(error, serverError);
  }
  if (error instanceof BackupImportUploadError) {
    return uploadErrorMapping(error, serverError);
  }
  if (
    error instanceof BackupImportStagingError ||
    error instanceof BackupImportPlanError
  ) {
    return {
      status: 400,
      body: { error: serverError.message, code: error.code },
    };
  }
  return mapLocalBackupDatabaseStreamError(error);
}