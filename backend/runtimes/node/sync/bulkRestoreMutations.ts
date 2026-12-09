import type { RealtimeDatabaseChangeEvent } from "../../../../shared/protocol/src/realtimeEvents.ts";

/**
 * Raised when a bulk restore path needs a driver capability that `ISqlStorage`
 * does not expose yet.
 *
 * The storage-sync and streaming local-backup restores used to call driver
 * internals that only the removed node-server adapter exposed
 * (`applyStorageSyncSqlRecords`, `_bulkInsertRows`,
 * `runStorageSyncFinalizeTransaction`). Those calls no longer exist, so the
 * endpoint reports a capability gap instead of failing with a TypeError halfway
 * through a restore.
 * 대량 복원 경로가 아직 `ISqlStorage`에 없는 드라이버 기능을 필요로 할 때
 * 발생합니다. 저장소 동기화와 스트리밍 로컬 백업 복원은 삭제된 노드 서버 어댑터만
 * 노출하던 드라이버 내부(`applyStorageSyncSqlRecords`, `_bulkInsertRows`,
 * `runStorageSyncFinalizeTransaction`)를 호출했습니다. 그 호출은 더 이상 존재하지
 * 않으므로, 복원 도중 TypeError로 실패하는 대신 기능 부재를 보고합니다.
 */
export class StorageSyncFinalizeUnavailableError extends Error {
  /** HTTP status the global error handler answers with. 전역 오류 처리기가 응답할 HTTP 상태입니다. */
  readonly status = 501;
  /** Machine-readable reason returned to the client. 클라이언트에 반환할 기계 판독용 사유입니다. */
  readonly code = "storage_sync_finalize_unavailable";

  /**
   * @param detail - Missing driver capability. 누락된 드라이버 기능입니다.
   */
  constructor(detail: string) {
    super(
      `Bulk restore is unavailable until the storage driver exposes ${detail}. ` +
        `대량 복원은 저장소 드라이버가 ${detail}을(를) 제공할 때까지 사용할 수 없습니다.`,
    );
    this.name = "StorageSyncFinalizeUnavailableError";
  }
}

/** Input of one storage-sync finalize request. 저장소 동기화 완료 요청 하나의 입력입니다. */
export interface BulkRestoreInput {
  readonly session: { readonly id: string; readonly status: string };
  readonly sqlStaging: object;
  readonly assetStaging: object;
  readonly assetStorage: object;
  readonly recoveryStore: object;
  readonly gate: object;
}

/** Prepared stream handed over by the local-backup streaming store. 로컬 백업 스트리밍 저장소가 넘기는 준비된 스트림입니다. */
export interface BulkRestorePrepared {
  readonly sourceRevision: number;
  readonly recordCount: number;
  readonly rollback?: () => Promise<void>;
}

/**
 * Bulk restore surface used by the restore routes.
 *
 * Both paths fail fast until the postgres driver owns the staging apply step.
 * Keeping the surface stable means the routes do not change when that lands.
 * 복원 라우트가 사용하는 대량 복원 표면입니다. postgres 드라이버가 스테이징 적용
 * 단계를 소유할 때까지 두 경로 모두 즉시 실패합니다. 표면을 고정해 두면 그 작업이
 * 들어와도 라우트는 바뀌지 않습니다.
 */
/** Result of an applied bulk restore. 적용된 대량 복원의 결과입니다. */
export interface BulkRestoreResult {
  /** Revision after the restore committed. 복원 커밋 이후의 리비전입니다. */
  revision: number;
  /** Revision record created by the restore, when the driver reports one. 드라이버가 보고할 경우 복원이 만든 리비전 레코드입니다. */
  revisionId?: number;
}

export interface BulkRestoreMutations {
  /**
   * Applies a staged storage-sync session to the primary database.
   * 스테이징된 저장소 동기화 세션을 프라이머리 데이터베이스에 적용합니다.
   */
  storageSyncFinalize(input: BulkRestoreInput): Promise<BulkRestoreResult>;

  /**
   * Applies a streamed local-backup database to the primary database.
   * 스트리밍된 로컬 백업 데이터베이스를 프라이머리 데이터베이스에 적용합니다.
   */
  localBackupStreamFinalize(
    input: { prepared: BulkRestorePrepared },
    sourceClientId: string | string[] | undefined,
  ): Promise<BulkRestoreResult>;
}

/**
 * Creates the bulk restore mutations.
 *
 * @param broadcast - Realtime sink, unused until a restore can succeed. It stays
 *   in the signature so the success path needs no route change later.
 *   실시간 전파 함수입니다. 복원이 성공할 수 있게 되기 전까지는 사용하지 않습니다.
 *   서명에 남겨 두면 나중에 성공 경로를 추가할 때 라우트를 바꾸지 않아도 됩니다.
 * @returns The bulk restore surface. 대량 복원 표면입니다.
 */
export function createBulkRestoreMutations(
  broadcast: (event: RealtimeDatabaseChangeEvent) => void,
): BulkRestoreMutations {
  void broadcast;

  return {
    storageSyncFinalize: async () => {
      throw new StorageSyncFinalizeUnavailableError("applyStorageSyncSqlRecords");
    },

    localBackupStreamFinalize: async () => {
      throw new StorageSyncFinalizeUnavailableError(
        "runStorageSyncFinalizeTransaction",
      );
    },
  };
}
