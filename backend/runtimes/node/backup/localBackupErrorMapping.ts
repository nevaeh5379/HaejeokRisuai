import {
  LocalBackupDatabaseStreamError,
} from "../../../../shared/backup/src/node/databaseStreamStore.ts";
import {
  LocalBackupExportJobError,
} from "../../../../shared/backup/src/node/exportJobStore.ts";
import {
  LocalBackupImportJobError,
} from "../../../../shared/backup/src/node/importJobStore.ts";
import {
  BackupImportStagingError,
} from "../../../../shared/backup/src/node/importStagingStore.ts";
import {
  BackupImportUploadError,
} from "../../../../shared/backup/src/node/importUploadStore.ts";
import { BackupImportPlanError } from "../../../../shared/backup/src/node/importPlan.ts";
import { StorageSyncFinalizeError } from "../sync/storageSyncFinalize.ts";
import { toServerError } from "../http/serverError.ts";
import type { JsonObject } from "../../../../shared/protocol/json.ts";
import type { ServerError } from "../serverTypes.ts";

/** Error response produced by a failed local-backup operation. 실패한 로컬 백업 작업이 만든 에러 응답입니다. */
export interface LocalBackupErrorMapping {
  status: number;
  body: JsonObject;
}

/** Codes that map a missing job to 404. 잡 부재를 404로 매핑하는 코드입니다. */
const JOB_NOT_FOUND_CODES = new Set(["job_not_found"]);

/** Upload codes that conflict with the current upload state. 현재 업로드 상태와 충돌하는 업로드 코드입니다. */
const UPLOAD_CONFLICT_CODES = new Set([
  "upload_offset_mismatch",
  "upload_incomplete",
  "upload_finalized",
]);

/** Stream codes that map a missing session to 404. 세션 부재를 404로 매핑하는 스트림 코드입니다. */
const STREAM_NOT_FOUND_CODES = new Set([
  "session_not_found",
  "session_expired",
]);

/** Stream codes that conflict with the current session state. 현재 세션 상태와 충돌하는 스트림 코드입니다. */
const STREAM_CONFLICT_CODES = new Set([
  "write_in_progress",
  "fragment_order_mismatch",
  "session_finalized",
]);

/** Bridges the untyped finalize-gate error code. 타입 없는 finalize 게이트 에러 코드를 잇습니다. */
function finalizeErrorCode(value: string): string {
  return String(value);
}

/** Maps one export/import job failure. 내보내기/가져오기 잡 실패 하나를 매핑합니다. */
function jobErrorMapping(
  error: { code: string },
  serverError: ServerError,
): LocalBackupErrorMapping {
  return {
    status: JOB_NOT_FOUND_CODES.has(error.code) ? 404 : 409,
    body: { error: serverError.message, code: error.code },
  };
}

/** Maps one upload failure. 업로드 실패 하나를 매핑합니다. */
function uploadErrorMapping(
  error: BackupImportUploadError,
  serverError: ServerError,
): LocalBackupErrorMapping {
  const body: JsonObject = {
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

/** Maps one database-stream failure. 데이터베이스 스트림 실패 하나를 매핑합니다. */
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

/** Maps one finalize-gate failure. finalize 게이트 실패 하나를 매핑합니다. */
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

/** Maps a stale-target revision conflict. 오래된 대상 리비전 충돌을 매핑합니다. */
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

/** Maps a database-stream or finalize failure to a route error response. 데이터베이스 스트림 또는 finalize 실패를 라우트 에러 응답으로 매핑합니다. */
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

/** Maps a local-backup import failure to a route error response. 로컬 백업 가져오기 실패를 라우트 에러 응답으로 매핑합니다. */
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