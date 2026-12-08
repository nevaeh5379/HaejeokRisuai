import type { SqlCommit } from "../../../../shared/protocol/src/sqlCommit.ts";
import {
  createSqlCommitValidator,
  deriveSqlCommitImpact,
  type SqlCommitImpact,
} from "../../../../shared/protocol/src/sqlCommit.ts";
import type { RealtimeDatabaseChangeEvent } from "../../../../shared/protocol/src/realtimeEvents.ts";
import type { ISqlStorage } from "../../../../shared/storage/src/sqlStorage.ts";
import { StoragePayloadError } from "../../../../drivers/common/storageErrors.ts";
import { currentRequestContext } from "../http/requestContext.ts";

/**
 * Callbacks the node server supplies to {@link withObservedStorage}.
 * 노드 서버가 {@link withObservedStorage}에 제공하는 콜백입니다.
 */
export interface ObservedStorageHooks {
  /**
   * Broadcasts one database-change event to every connected client.
   * 연결된 모든 클라이언트에 database-change 이벤트 하나를 전파합니다.
   */
  broadcast: (event: RealtimeDatabaseChangeEvent) => void;
  /**
   * Replays the commit on the passive backup replica. The primary write already
   * succeeded, so failures are the hook's responsibility to record.
   * 커밋을 패시브 백업 레플리카에 재생합니다. 프라이머리 쓰기는 이미 성공했으므로,
   * 실패 기록은 훅의 책임입니다.
   */
  mirror?: (commit: SqlCommit) => void;
}

/**
 * Impact description builder. It runs only after the mutation succeeded.
 * 영향 설명 생성기입니다. 뮤테이션이 성공한 뒤에만 실행됩니다.
 */
type ImpactOf<A extends readonly unknown[], R> = (
  result: R,
  ...args: A
) => RealtimeDatabaseChangeEvent;

/**
 * Validates the outgoing commit shape before impact derivation.
 *
 * The storage driver already validated it, so a failure here means the driver
 * and this module disagree; the caller falls back to a conservative event.
 * 영향 도출 전에 나가는 커밋 형태를 검증합니다. 저장소 드라이버가 이미 검증했으므로
 * 여기서 실패하면 드라이버와 이 모듈이 어긋난 것이며, 호출자는 보수적인 이벤트로
 * 대체합니다.
 */
const validateSqlCommit = createSqlCommitValidator({
  PayloadError: StoragePayloadError,
});

/**
 * Wraps a mutating method so one realtime event is emitted after it succeeds.
 *
 * Nothing is emitted when the call throws, so clients never reload state that
 * was never written.
 * 뮤테이션 메서드를 감싸서, 성공한 뒤에 실시간 이벤트 하나를 전파합니다. 호출이
 * 예외를 던지면 아무것도 전파하지 않으므로, 기록되지 않은 상태를 클라이언트가
 * 다시 읽는 일이 없습니다.
 *
 * @param run - Original storage method. 원래 저장소 메서드입니다.
 * @param describe - Impact builder for the result and arguments. 결과와 인자에 대한 영향 생성기입니다.
 * @param emit - Event sink. 이벤트 전달 함수입니다.
 * @returns A method with identical parameters and result. 같은 인자와 결과를 가진 메서드입니다.
 */
function observeMutation<A extends readonly unknown[], R>(
  run: (...args: A) => Promise<R>,
  describe: ImpactOf<A, R>,
  emit: (event: RealtimeDatabaseChangeEvent) => void,
): (...args: A) => Promise<R> {
  return async (...args: A): Promise<R> => {
    const result = await run(...args);
    emit(describe(result, ...args));
    return result;
  };
}

/**
 * Builds a storage facade that reports mutations without changing the contract.
 *
 * The realtime hub and the backup replica both need to observe writes, but
 * `ISqlStorage` has no callback channel: the storage RPC dispatches by method
 * name. Decorating the instance keeps that contract intact, so the same router
 * serves a plain driver and this facade.
 * 뮤테이션을 보고하되 계약은 바꾸지 않는 저장소 파사드를 만듭니다. 실시간 허브와
 * 백업 레플리카는 쓰기를 관찰해야 하지만 `ISqlStorage`에는 콜백 채널이 없습니다.
 * 저장소 RPC가 메서드 이름으로 분기하기 때문입니다. 인스턴스를 데코레이션하면
 * 계약이 그대로 유지되므로, 같은 라우터가 순수 드라이버와 이 파사드를 모두
 * 서빙합니다.
 *
 * @param inner - Underlying storage driver. 기반 저장소 드라이버입니다.
 * @param hooks - Realtime and backup callbacks. 실시간·백업 콜백입니다.
 * @returns A storage instance that behaves identically and reports writes.
 *   동일하게 동작하면서 쓰기를 보고하는 저장소 인스턴스입니다.
 */
export function withObservedStorage(
  inner: ISqlStorage,
  hooks: ObservedStorageHooks,
): ISqlStorage {
  /**
   * Stamps the event with the revision and the calling client.
   *
   * `sourceClientId` lets the originating client skip its own echo, which is
   * why it travels with the request context rather than the method arguments.
   * 이벤트에 리비전과 호출한 클라이언트를 붙입니다. `sourceClientId`를 통해 쓰기를
   * 발생시킨 클라이언트는 자기 에코를 건너뛸 수 있으며, 그래서 이 값이 메서드
   * 인자가 아니라 요청 컨텍스트로 전달됩니다.
   *
   * @param event - Impact description from a descriptor. 설명자가 만든 영향입니다.
   * @param revision - Revision after the write. 쓰기 이후 리비전입니다.
   */
  const emit = (
    event: RealtimeDatabaseChangeEvent,
    revision: number,
  ): void => {
    hooks.broadcast({
      ...event,
      revision,
      sourceClientId: currentRequestContext()?.sourceClientId ?? null,
    });
  };

  /**
   * Converts a commit into its realtime impact, falling back to a full refresh.
   * 커밋을 실시간 영향으로 변환하며, 실패하면 전체 새로고침으로 대체합니다.
   *
   * @param commit - Commit accepted by the driver. 드라이버가 받아들인 커밋입니다.
   * @returns Impact description, or a conservative full-refresh event.
   *   영향 설명이거나, 보수적인 전체 새로고침 이벤트입니다.
   */
  const commitImpact = (commit: SqlCommit): SqlCommitImpact | null => {
    try {
      return deriveSqlCommitImpact(validateSqlCommit(commit));
    } catch {
      return null;
    }
  };

  /** Shared descriptors for chat-scoped mutations. 채팅 범위 뮤테이션의 공용 설명자입니다. */
  const chatEvent = (
    action: string,
    chatId: string,
  ): RealtimeDatabaseChangeEvent => ({
    action,
    chatIds: [chatId],
    charactersChanged: false,
  });

  const storage: ISqlStorage = {
    ...inner,

    async commit(commit: SqlCommit) {
      const result = await inner.commit(commit);
      emit(
        commitImpact(commit) ?? { action: commit.action ?? "sync", replaceAll: true },
        result.revision,
      );
      hooks.mirror?.(commit);
      return result;
    },

    async replace(database, onProgress) {
      const replaced = await inner.replace(database, onProgress);
      emit(
        { action: "database-replace", replaceAll: true },
        inner.getRevision(),
      );
      return replaced;
    },

    character: {
      ...inner.character,
      create: observeMutation(
        inner.character.create,
        (created) => ({
          action: "character-create",
          characterIds: [created.id],
          charactersChanged: true,
        }),
        (event) => emit(event, inner.getRevision()),
      ),
      update: observeMutation(
        inner.character.update,
        (_result, id) => ({
          action: "character-update",
          characterIds: [id],
          charactersChanged: true,
        }),
        (event) => emit(event, inner.getRevision()),
      ),
    },

    authorNote: {
      ...inner.authorNote,
      create: observeMutation(
        inner.authorNote.create,
        (_result) => ({ action: "author-note-create" }),
        (event) => emit(event, inner.getRevision()),
      ),
      update: observeMutation(
        inner.authorNote.update,
        (_result) => ({ action: "author-note-update" }),
        (event) => emit(event, inner.getRevision()),
      ),
      delete: observeMutation(
        inner.authorNote.delete,
        (_result) => ({ action: "author-note-delete" }),
        (event) => emit(event, inner.getRevision()),
      ),
      scriptWrite: {
        ...inner.authorNote.scriptWrite,
        set: observeMutation(
          inner.authorNote.scriptWrite.set,
          (_result) => ({ action: "author-note-script-write" }),
          (event) => emit(event, inner.getRevision()),
        ),
      },
    },

    persona: {
      ...inner.persona,
      create: observeMutation(
        inner.persona.create,
        (_result) => ({ action: "persona-create", rootChanged: true }),
        (event) => emit(event, inner.getRevision()),
      ),
      update: observeMutation(
        inner.persona.update,
        (_result) => ({ action: "persona-update", rootChanged: true }),
        (event) => emit(event, inner.getRevision()),
      ),
      delete: observeMutation(
        inner.persona.delete,
        (_result) => ({ action: "persona-delete", rootChanged: true }),
        (event) => emit(event, inner.getRevision()),
      ),
      move: observeMutation(
        inner.persona.move,
        (_result) => ({ action: "persona-move", rootChanged: true }),
        (event) => emit(event, inner.getRevision()),
      ),
      active: {
        ...inner.persona.active,
        set: observeMutation(
          inner.persona.active.set,
          (_result) => ({ action: "persona-activate", rootChanged: true }),
          (event) => emit(event, inner.getRevision()),
        ),
      },
    },

    preset: {
      ...inner.preset,
      create: observeMutation(
        inner.preset.create,
        (_result) => ({ action: "preset-create", presetsChanged: true }),
        (event) => emit(event, inner.getRevision()),
      ),
      update: observeMutation(
        inner.preset.update,
        (_result) => ({ action: "preset-update", presetsChanged: true }),
        (event) => emit(event, inner.getRevision()),
      ),
      delete: observeMutation(
        inner.preset.delete,
        (_result) => ({ action: "preset-delete", presetsChanged: true }),
        (event) => emit(event, inner.getRevision()),
      ),
      move: observeMutation(
        inner.preset.move,
        (_result) => ({ action: "preset-move", presetsChanged: true }),
        (event) => emit(event, inner.getRevision()),
      ),
      active: {
        ...inner.preset.active,
        set: observeMutation(
          inner.preset.active.set,
          (_result) => ({ action: "preset-activate", presetsChanged: true }),
          (event) => emit(event, inner.getRevision()),
        ),
      },
    },

    // Lorebooks, scripts, and cold storage have no field in the realtime event
    // contract, so their mutations keep the historical behaviour: no broadcast.
    // The originating client still refreshes through its local storage events.
    // 로어북·스크립트·콜드 스토리지는 실시간 이벤트 계약에 대응하는 필드가 없어,
    // 지금까지의 동작(전파하지 않음)을 유지합니다. 쓰기를 발생시킨 클라이언트는
    // 로컬 저장소 이벤트로 갱신합니다.
    module: {
      ...inner.module,
      create: observeMutation(
        inner.module.create,
        (_result) => ({ action: "module-create", modulesChanged: true }),
        (event) => emit(event, inner.getRevision()),
      ),
      update: observeMutation(
        inner.module.update,
        (_result) => ({ action: "module-update", modulesChanged: true }),
        (event) => emit(event, inner.getRevision()),
      ),
      delete: observeMutation(
        inner.module.delete,
        (_result) => ({ action: "module-delete", modulesChanged: true }),
        (event) => emit(event, inner.getRevision()),
      ),
      move: observeMutation(
        inner.module.move,
        (_result) => ({ action: "module-move", modulesChanged: true }),
        (event) => emit(event, inner.getRevision()),
      ),
    },

    prompt: {
      ...inner.prompt,
      update: observeMutation(
        inner.prompt.update,
        (_result) => ({ action: "prompt-update", rootChanged: true }),
        (event) => emit(event, inner.getRevision()),
      ),
    },

    chat: {
      ...inner.chat,
      create: observeMutation(
        inner.chat.create,
        (_result, characterId) => ({
          action: "chat-create",
          characterIds: [characterId],
          charactersChanged: true,
        }),
        (event) => emit(event, inner.getRevision()),
      ),
      update: observeMutation(
        inner.chat.update,
        (_result, id) => ({ action: "chat-update", chatIds: [id] }),
        (event) => emit(event, inner.getRevision()),
      ),
      delete: observeMutation(
        inner.chat.delete,
        (_result, id) => ({ action: "chat-delete", chatIds: [id] }),
        (event) => emit(event, inner.getRevision()),
      ),
      move: observeMutation(
        inner.chat.move,
        (_result, id) => ({ action: "chat-move", chatIds: [id] }),
        (event) => emit(event, inner.getRevision()),
      ),
    },

    message: {
      ...inner.message,
      save: observeMutation(
        inner.message.save,
        (_result, chatId) => chatEvent("message-save", chatId),
        (event) => emit(event, inner.getRevision()),
      ),
      delete: observeMutation(
        inner.message.delete,
        (_result, chatId) => chatEvent("message-delete", chatId),
        (event) => emit(event, inner.getRevision()),
      ),
    },

    branch: {
      ...inner.branch,
      create: observeMutation(
        inner.branch.create,
        (_result, input) => chatEvent("chat-branch-create", input.chatId),
        (event) => emit(event, inner.getRevision()),
      ),
      activate: observeMutation(
        inner.branch.activate,
        (_result, chatId) => chatEvent("chat-branch-activate", chatId),
        (event) => emit(event, inner.getRevision()),
      ),
    },

    setting: {
      ...inner.setting,
      set: observeMutation(
        inner.setting.set,
        (_result, key) => ({
          action: "setting-update",
          rootChanged: true,
          rootUpsertKeys: [key],
        }),
        (event) => emit(event, inner.getRevision()),
      ),
      delete: observeMutation(
        inner.setting.delete,
        (_result, key) => ({
          action: "setting-delete",
          rootChanged: true,
          rootDeleteKeys: [key],
        }),
        (event) => emit(event, inner.getRevision()),
      ),
    },

    pluginCustomStorage: {
      ...inner.pluginCustomStorage,
      set: observeMutation(
        inner.pluginCustomStorage.set,
        (_result, key) => ({
          action: "plugin-storage-set",
          pluginStorageUpsertKeys: [key],
        }),
        (event) => emit(event, inner.getRevision()),
      ),
      delete: observeMutation(
        inner.pluginCustomStorage.delete,
        (_result, key) => ({
          action: "plugin-storage-delete",
          pluginStorageDeleteKeys: [key],
        }),
        (event) => emit(event, inner.getRevision()),
      ),
      clear: observeMutation(
        inner.pluginCustomStorage.clear,
        (_result) => ({
          action: "plugin-storage-clear",
          pluginStorageCleared: true,
        }),
        (event) => emit(event, inner.getRevision()),
      ),
    },

    plugin: {
      ...inner.plugin,
      upsert: observeMutation(
        inner.plugin.upsert,
        (_result) => ({ action: "plugin-upsert", pluginsChanged: true }),
        (event) => emit(event, inner.getRevision()),
      ),
      upsertMany: observeMutation(
        inner.plugin.upsertMany,
        (_result) => ({ action: "plugin-upsert", pluginsChanged: true }),
        (event) => emit(event, inner.getRevision()),
      ),
      delete: observeMutation(
        inner.plugin.delete,
        (_result) => ({ action: "plugin-delete", pluginsChanged: true }),
        (event) => emit(event, inner.getRevision()),
      ),
      deleteMany: observeMutation(
        inner.plugin.deleteMany,
        (_result) => ({ action: "plugin-delete", pluginsChanged: true }),
        (event) => emit(event, inner.getRevision()),
      ),
      setEnabled: observeMutation(
        inner.plugin.setEnabled,
        (_result) => ({ action: "plugin-toggle", pluginsChanged: true }),
        (event) => emit(event, inner.getRevision()),
      ),
      reorder: observeMutation(
        inner.plugin.reorder,
        (_result) => ({ action: "plugin-reorder", pluginsChanged: true }),
        (event) => emit(event, inner.getRevision()),
      ),
      script: {
        ...inner.plugin.script,
        upsert: observeMutation(
          inner.plugin.script.upsert,
          (_result) => ({ action: "plugin-script-upsert", pluginsChanged: true }),
          (event) => emit(event, inner.getRevision()),
        ),
        upsertMany: observeMutation(
          inner.plugin.script.upsertMany,
          (_result) => ({ action: "plugin-script-upsert", pluginsChanged: true }),
          (event) => emit(event, inner.getRevision()),
        ),
      },
    },
  };

  return storage;
}
