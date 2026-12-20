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
 * Callbacks the node server supplies while observing storage writes.
 * 노드 서버가 저장소 쓰기를 관찰하면서 제공하는 콜백입니다.
 */
export interface StorageMutationObserverOptions {
  /** Broadcasts one database-change event. database-change 이벤트 하나를 전파합니다. */
  broadcast: (event: RealtimeDatabaseChangeEvent) => void;
  /**
   * Replays a committed batch on the backup replica. The primary write already
   * succeeded, so failures stay the hook's responsibility.
   * 커밋된 배치를 백업 사본에 재생합니다. 원본 쓰기는 이미 성공했으므로 실패 처리는
   * 훅의 책임입니다.
   */
  mirrorCommit?: (commit: SqlCommit) => void;
}

/**
 * Storage write observer for the node runtime.
 * 노드 런타임의 저장소 쓰기 관찰자입니다.
 */
export interface StorageMutationObserver {
  /**
   * Router hook: reports one completed RPC call.
   * 라우터 훅입니다. 완료된 RPC 호출 하나를 보고합니다.
   */
  onStorageRpc: (invocation: StorageRpcInvocation) => void;
  /**
   * Reports a commit the server issued itself, without an RPC call.
   * RPC 호출 없이 서버가 직접 발행한 커밋을 보고합니다.
   */
  notifyCommit: (
    commit: SqlCommit,
    revision: number,
    sourceClientId: string | null,
  ) => void;
}

/**
 * Validates a commit before its impact is derived.
 *
 * The driver validated the commit already, so a failure here means the driver
 * and this module disagree; the caller then falls back to a full refresh.
 * 영향 도출 전에 커밋을 검증합니다. 드라이버가 이미 검증했으므로 여기서 실패하면
 * 드라이버와 이 모듈이 어긋난 것이며, 호출자는 전체 새로고침으로 대체합니다.
 */
const validateSqlCommit = createSqlCommitValidator({
  PayloadError: StoragePayloadError,
});

/**
 * Validates a raw commit payload, returning null when it is rejected.
 * 원시 커밋 페이로드를 검증하고, 거부되면 null을 반환합니다.
 */
function tryNormalizeCommit(payload: unknown): NormalizedSqlCommit | null {
  try {
    return validateSqlCommit(payload);
  } catch {
    return null;
  }
}

/**
 * Rebuilds the wire-shaped commit from a normalized commit so backup replay
 * keeps receiving the structure the storage contract documents.
 * 정규화된 커밋으로부터 와이어 형태 커밋을 재구성하여, 백업 재생이 저장소 계약이
 * 기술하는 구조를 계속받도록 합니다.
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
 * Broadcasts one event stamped with its revision and originating client.
 * 리비전과 발생 클라이언트를 붙여 이벤트 하나를 전파합니다.
 *
 * @param event - Impact description. 영향 설명입니다.
 * @param revision - Revision after the write, or null when unknown.
 *   쓰기 이후 리비전이며, 알 수 없으면 null입니다.
 * @param sourceClientId - Originating client. 발생시킨 클라이언트입니다.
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
 * 커밋을 영향 설명으로 바꾸며, 실패하면 전체 새로고침으로 대체합니다.
 *
 * @param commit - Commit the driver accepted. 드라이버가 받아들인 커밋입니다.
 * @returns The broadcast description. 전파할 설명입니다.
 */
function commitEvent(commit: unknown): RealtimeDatabaseChangeEvent {
  try {
    return deriveSqlCommitImpact(validateSqlCommit(commit));
  } catch {
    return { action: "sync", replaceAll: true };
  }
}

/**
 * Reports a typed commit from the server itself: broadcast, then mirror.
 * 서버 자체가 보낸 타입 지정 커밋을 보고합니다. 전파한 뒤 미러링합니다.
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
 * Handles a commit that arrived as a raw RPC argument: the payload is
 * validated once, broadcast, and mirrored in its wire-shaped form.
 * 원시 RPC 인자로 도착한 커밋을 처리합니다. 페이로드는 한 번만 검증하고
 * 전파한 뒤 와이어 형태 그대로 미러링합니다.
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
 * It lives at the client boundary: the router reports what a client called, so
 * `ISqlStorage` keeps no callback channel and the same driver still serves the
 * web worker, which has no server-side broadcast at all.
 * 저장소 쓰기를 실시간 이벤트로 바꾸는 관찰자를 만듭니다. 관찰자는 클라이언트 경계에
 * 있습니다. 라우터가 클라이언트가 무엇을 호출했는지 보고하므로, `ISqlStorage`에는
 * 콜백 채널이 남지 않고 같은 드라이버가 서버 측 전파가 없는 웹 워커도 계속
 * 서빙합니다.
 *
 * @param options - Broadcast sink and backup mirror. 전파 대상과 백업 미러입니다.
 * @returns The observer the router hook and internal commit paths use.
 *   라우터 훅과 내부 커밋 경로가 사용하는 관찰자입니다.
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
