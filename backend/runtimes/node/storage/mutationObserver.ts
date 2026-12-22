import type { RealtimeDatabaseChangeEvent } from "../../../../shared/protocol/src/realtimeEvents.ts";
import {
  createSqlCommitValidator,
  deriveSqlCommitImpact,
  type NormalizedSqlCommit,
  type SqlCommit,
} from "../../../../shared/protocol/src/sqlCommit.ts";
import { StoragePayloadError } from "../../../../drivers/common/storageErrors.ts";
import type { StorageRpcInvocation } from "../../../api/router.ts";
import { normalizeClientId } from "../http/clientId.ts";
import { describeStorageMutation } from "./mutationEvents.ts";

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
   * Router hook reporting a completed RPC call.
   * 완료된 RPC 호출을 보고하는 라우터 훅.
   */
  onStorageRpc: (invocation: StorageRpcInvocation) => void;
  /**
   * Reports a commit issued directly by the server without an RPC call.
   * RPC 호출 없이 서버가 직접 발행한 커밋을 보고한다.
   */
  notifyCommit: (
    commit: SqlCommit,
    revision: number,
    sourceClientId: string | null,
  ) => void;
}

/**
 * Validates a commit before deriving its impact.
 *
 * The driver validated the commit already, so a failure here indicates a
 * mismatch and the caller falls back to a full refresh.
 * 영향 도출 전에 커밋을 검증한다. 드라이버가 이미 검증했으므로 여기서 실패하면
 * 불일치로 보고 호출자가 전체 새로고침으로 폴백한다.
 */
const validateSqlCommit = createSqlCommitValidator({
  PayloadError: StoragePayloadError,
});

/**
 * Validates a raw commit payload, returning null when rejected.
 * 원시 커밋 페이로드를 검증하고 거부되면 null을 반환한다.
 */
function tryNormalizeCommit(payload: unknown): NormalizedSqlCommit | null {
  try {
    return validateSqlCommit(payload);
  } catch {
    return null;
  }
}

/**
 * Rebuilds the wire-shaped commit from a normalized commit for backup replay.
 * 백업 재생을 위해 정규화된 커밋에서 와이어 형태 커밋을 재구성한다.
 */
function rebuildCommitShape(commit: NormalizedSqlCommit): SqlCommit {
  return {
    idempotencyKey: commit.idempotencyKey,
    replaceAll: commit.replaceAll,
    action: commit.action,
    authorNotes: commit.authorNotes,
    baseRevision: commit.baseRevision,
    root: { upserts: commit.rootUpserts, deletes: commit.rootDeletes },
    pluginStorage: {
      upserts: commit.pluginStorageUpserts,
      deletes: commit.pluginStorageDeletes,
      clear: commit.pluginStorageClear,
    },
    presets: commit.presets,
    modules: commit.modules,
    plugins: commit.plugins,
    characters: commit.characters,
    characterTouches: commit.characterTouches,
    characterIds: commit.characterIds,
    characterDeletes: commit.characterDeletes,
    chats: commit.chats,
    chatManifests: commit.chatManifests,
    chatDeletes: commit.chatDeletes,
    messages: commit.messages,
    messageManifests: commit.messageManifests,
    messageDeletes: commit.messageDeletes,
  };
}

/**
 * Broadcasts an event stamped with its revision and originating client.
 * 리비전과 발생 클라이언트를 붙여 이벤트를 전파한다.
 *
 * @param event - Impact description. 영향 설명.
 * @param revision - Revision after the write, or null when unknown. 쓰기 이후 리비전, 알 수 없으면 null.
 * @param sourceClientId - Originating client. 발생 클라이언트.
 */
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

/**
 * Converts a commit into its impact, falling back to a full refresh.
 * 커밋을 영향 설명으로 변환하며 실패하면 전체 새로고침으로 폴백한다.
 *
 * @param commit - Commit accepted by the driver. 드라이버가 수락한 커밋.
 * @returns Broadcast description. 전파할 설명.
 */
function commitEvent(commit: unknown): RealtimeDatabaseChangeEvent {
  try {
    return deriveSqlCommitImpact(validateSqlCommit(commit));
  } catch {
    return { action: "sync", replaceAll: true };
  }
}

/**
 * Reports a commit issued by the server: broadcast, then mirror.
 * 서버가 발행한 커밋을 전파한 뒤 미러링한다.
 */
function notifyCommitValue(
  options: StorageMutationObserverOptions,
  commit: SqlCommit,
  revision: number,
  sourceClientId: string | null,
): void {
  emitEvent(options, commitEvent(commit), revision, sourceClientId);
  options.mirrorCommit?.(commit);
}

/**
 * Handles a commit received as a raw RPC argument: validate once, broadcast,
 * and mirror in wire shape.
 * 원시 RPC 인자로 도착한 커밋을 한 번 검증하고 전파한 뒤 와이어 형태로 미러링한다.
 */
function notifyRawCommitValue(
  options: StorageMutationObserverOptions,
  payload: unknown,
  revision: number,
  sourceClientId: string | null,
): void {
  const normalized = tryNormalizeCommit(payload);
  emitEvent(
    options,
    normalized === null
      ? { action: "sync", replaceAll: true }
      : deriveSqlCommitImpact(normalized),
    revision,
    sourceClientId,
  );
  if (normalized !== null) {
    options.mirrorCommit?.(rebuildCommitShape(normalized));
  }
}

/**
 * Creates the observer that turns storage writes into realtime events.
 *
 * Lives at the client boundary so `ISqlStorage` keeps no callback channel and
 * the same driver also serves the web worker without server-side broadcast.
 * 저장소 쓰기를 실시간 이벤트로 변환하는 관찰자를 생성한다. 클라이언트 경계에
 * 위치하므로 `ISqlStorage`에 콜백 채널이 필요 없고, 같은 드라이버를 서버 측 전파가
 * 없는 웹 워커에서도 사용한다.
 *
 * @param options - Broadcast sink and backup mirror. 전파 대상과 백업 미러.
 * @returns Observer used by the router hook and internal commit paths.
 *   라우터 훅과 내부 커밋 경로에서 사용하는 관찰자.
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
      notifyCommitValue(options, commit, revision, sourceClientId);
    },

    onStorageRpc(invocation: StorageRpcInvocation): void {
      const sourceClientId = normalizeClientId(invocation.sourceClientId);

      if (invocation.domain === "root" && invocation.method === "commit") {
        const commit = invocation.args[0];
        if (commit && typeof commit === "object") {
          notifyRawCommitValue(
            options,
            commit,
            invocation.revision ?? 0,
            sourceClientId,
          );
        }
        return;
      }

      const event = describeStorageMutation(invocation);
      if (event) emitEvent(options, event, invocation.revision, sourceClientId);
    },
  };
}
