import type { RealtimeDatabaseChangeEvent } from "../../../../shared/protocol/src/realtimeEvents.ts";
import type {
  AssetStagingView,
  SqlStagingView,
  StorageSyncFinalizeGate,
} from "./storageSyncFinalize.ts";
import type {
  RecoveryAssetStorage,
  StorageSyncRecoveryStore,
} from "./storageSyncRecovery.ts";

/**
 * Raised when a bulk restore path needs a driver capability that `ISqlStorage`
 * does not expose yet.
 * 대량 복원 경로가 아직 `ISqlStorage`에 없는 드라이버 기능을 필요로 할 때 발생한다.
 */
export class StorageSyncFinalizeUnavailableError extends Error {
  /** HTTP status returned by the global error handler. 전역 오류 처리기가 응답하는 HTTP 상태. */
  readonly status = 501;
  /** Machine-readable reason returned to the client. 클라이언트에 반환하는 기계 판독용 사유. */
  readonly code = "storage_sync_finalize_unavailable";

  /** @param detail - Missing driver capability. 누락된 드라이버 기능. */
  constructor(detail: string) {
    super(
      `Bulk restore is unavailable until the storage driver exposes ${detail}. ` +
        `대량 복원은 저장소 드라이버가 ${detail}을(를) 제공할 때까지 사용할 수 없습니다.`,
    );
    this.name = "StorageSyncFinalizeUnavailableError";
  }
}

/** Input of a storage-sync finalize request. 저장소 동기화 완료 요청 입력. */
export interface BulkRestoreInput {
  readonly session: { readonly id: string; readonly status: string };
  readonly sqlStaging: SqlStagingView;
  readonly assetStaging: AssetStagingView;
  readonly assetStorage: RecoveryAssetStorage;
  readonly recoveryStore: StorageSyncRecoveryStore;
  readonly gate: StorageSyncFinalizeGate;
}

/** Prepared stream handed over by the local-backup streaming store. 로컬 백업 스트리밍 저장소가 넘기는 준비된 스트림. */
export interface BulkRestorePrepared {
  readonly sourceRevision: number;
  readonly recordCount: number;
  readonly rollback?: () => Promise<void>;
}

/** Result of an applied bulk restore. 적용된 대량 복원 결과. */
export interface BulkRestoreResult {
  /** Revision after the restore committed. 복원 커밋 이후의 리비전. */
  revision: number;
  /** Revision record created by the restore, when reported. 드라이버가 보고하는 복원 생성 리비전 레코드. */
  revisionId?: number;
}

/** Bulk restore surface used by the restore routes. 복원 라우트가 사용하는 대량 복원 표면. */
export interface BulkRestoreMutations {
  /**
   * Applies a staged storage-sync session to the primary database.
   * 스테이징된 저장소 동기화 세션을 프라이머리 데이터베이스에 적용한다.
   */
  storageSyncFinalize(input: BulkRestoreInput): Promise<BulkRestoreResult>;

  /**
   * Applies a streamed local-backup database to the primary database.
   * 스트리밍된 로컬 백업 데이터베이스를 프라이머리 데이터베이스에 적용한다.
   */
  localBackupStreamFinalize(
    input: { prepared: BulkRestorePrepared },
    sourceClientId: string | string[] | undefined,
  ): Promise<BulkRestoreResult>;
}

/**
 * Creates the bulk restore mutations.
 * 대량 복원 뮤테이션을 생성한다.
 *
 * @param broadcast - Realtime sink, currently unused until restore is implemented.
 *   실시간 전파 함수, 복원 구현 전까지 미사용.
 * @returns Bulk restore surface. 대량 복원 표면.
 */
export function createBulkRestoreMutations(
  broadcast: (event: RealtimeDatabaseChangeEvent) => void,
): BulkRestoreMutations {
  void broadcast;

  return {
    storageSyncFinalize: () => {
      throw new StorageSyncFinalizeUnavailableError("applyStorageSyncSqlRecords");
    },

    localBackupStreamFinalize: () => {
      throw new StorageSyncFinalizeUnavailableError(
        "runStorageSyncFinalizeTransaction",
      );
    },
  };
}
