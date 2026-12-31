import type { RealtimeDatabaseChangeEvent } from "../../../../shared/protocol/src/realtimeEvents.ts";
import {
  createSqlCommitValidator,
  deriveSqlCommitImpact,
  type SqlCommit,
} from "../../../../shared/protocol/src/sqlCommit.ts";
import { StoragePayloadError } from "../../../../drivers/common/storageErrors.ts";
import { normalizeClientId } from "../http/clientId.ts";

/**
 * Callbacks supplied by the node server while observing storage writes.
 * 노드 서버가 저장소 쓰기를 관찰하면서 제공하는 콜백.
 */
export interface StorageMutationObserverOptions {
  /** Broadcasts a database-change event. database-change 이벤트를 전파한다. */
  broadcast: (event: RealtimeDatabaseChangeEvent) => void;
  /**
   * Replays a committed batch on the backup replica. The primary write already
   * succeeded, so failures remain the hook's responsibility.
   * 커밋된 배치를 백업 레플리카에 재생한다. 원본 쓰기는 이미 성공했으므로 실패 처리는
   * 훅의 책임이다.
   */
  mirrorCommit?: (commit: SqlCommit) => void;
}

/**
 * Storage write observer for the node runtime.
 * 노드 런타임의 저장소 쓰기 관찰자.
 */
export interface StorageMutationObserver {
  /**
   * Reports a typed realtime change event emitted by a tRPC mutation procedure.
   * tRPC 뮤테이션 프로시저가 방출한 타입 지정 실시간 변경 이벤트를 보고한다.
   */
  onMutation: (
    event: RealtimeDatabaseChangeEvent,
    revision: number | null,
    sourceClientId: string | null,
  ) => void;
  /**
   * Reports a commit issued by the server or tRPC `root.commit`.
   * 서버 또는 tRPC `root.commit`이 발행한 커밋을 보고한다.
   */
  notifyCommit: (
    commit: SqlCommit,
    revision: number,
    sourceClientId: string | null,
  ) => void;
}

const validateSqlCommit = createSqlCommitValidator({
  PayloadError: StoragePayloadError,
});

function emitEvent(
  options: StorageMutationObserverOptions,
  event: RealtimeDatabaseChangeEvent,
  revision: number | null,
  sourceClientId: string | null,
): void {
  options.broadcast({
    ...event,
    ...(revision === null ? {} : { revision }),
    sourceClientId,
  });
}

function commitEvent(commit: SqlCommit): RealtimeDatabaseChangeEvent {
  try {
    return deriveSqlCommitImpact(validateSqlCommit(commit));
  } catch {
    return { action: "sync", replaceAll: true };
  }
}

/**
 * Creates the observer that turns storage writes into realtime events.
 * 저장소 쓰기를 실시간 이벤트로 변환하는 관찰자를 생성한다.
 *
 * @param options - Broadcast sink and backup mirror. 전파 대상과 백업 미러.
 * @returns Observer used by tRPC mutation hooks and internal commit paths.
 *   tRPC 변경 훅과 내부 커밋 경로에서 사용하는 관찰자.
 */
export function createStorageMutationObserver(
  options: StorageMutationObserverOptions,
): StorageMutationObserver {
  return {
    notifyCommit: (
      commit: SqlCommit,
      revision: number,
      sourceClientId: string | null,
    ): void => {
      const normalizedClientId = normalizeClientId(sourceClientId);
      emitEvent(options, commitEvent(commit), revision, normalizedClientId);
      options.mirrorCommit?.(commit);
    },

    onMutation: (
      event: RealtimeDatabaseChangeEvent,
      revision: number | null,
      sourceClientId: string | null,
    ): void => {
      emitEvent(options, event, revision, normalizeClientId(sourceClientId));
    },
  };
}
