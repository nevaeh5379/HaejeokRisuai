import { z } from "zod";
import type { RealtimeDatabaseChangeEvent } from "../../../../shared/protocol/src/realtimeEvents.ts";
import type { StorageRpcInvocation } from "../../../api/router.ts";

/**
 * Realtime event derived from a storage RPC call.
 * 저장소 RPC 호출에서 도출된 실시간 이벤트.
 */
export type StorageMutation = RealtimeDatabaseChangeEvent;

/**
 * Builds the event for a call, or null when the call is not a broadcast write.
 * 호출에 대한 이벤트를 생성하거나, 전파 대상 쓰기가 아니면 null을 반환한다.
 */
type MutationDescriber = (invocation: StorageRpcInvocation) => StorageMutation;

/** Schema for create-call results exposing an `id` field. `id` 필드를 노출하는 생성 호출 결과 스키마. */
const idResultSchema = z.strictObject({
  id: z.string(),
});

/** Schema for branch creation arguments exposing a `chatId` field. `chatId` 필드를 노출하는 브랜치 생성 인자 스키마. */
const chatIdArgSchema = z.strictObject({
  chatId: z.string(),
});

/** Reads an ID argument without trusting its runtime shape. */
function idAt(invocation: StorageRpcInvocation, index: number): string | null {
  const value = invocation.args[index];
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** Reads the `chatId` field from an object argument. 객체 인자에서 `chatId` 필드를 읽는다. */
function chatIdAt(
  invocation: StorageRpcInvocation,
  index: number,
): string | null {
  const parsed = chatIdArgSchema.safeParse(invocation.args[index]);
  return parsed.success ? parsed.data.chatId : null;
}

/** Reads the `id` field from a create-call result, if present. 생성 호출 결과에서 `id` 필드를 읽는다. */
function resultIdAt(invocation: StorageRpcInvocation): string | null {
  const parsed = idResultSchema.safeParse(invocation.result);
  return parsed.success ? parsed.data.id : null;
}

/** Chat-scoped event helper. 채팅 범위 이벤트 도우미. */
function chat(
  chatId: string | null,
  action: string,
  chatsChanged = true,
): StorageMutation {
  return chatId
    ? { action, chatIds: [chatId], charactersChanged: false, chatsChanged }
    : { action, replaceAll: true };
}

/** Character-scoped event helper. 캐릭터 범위 이벤트 도우미. */
function character(characterId: string | null, action: string): StorageMutation {
  return characterId
    ? { action, characterIds: [characterId], charactersChanged: true }
    : { action, replaceAll: true };
}

/**
 * Character-and-chat-scoped event helper for mutations that affect a
 * character's chat list or chat folders.
 * 캐릭터의 채팅 목록이나 채팅 폴더에 영향을 주는 변경용 캐릭터·채팅 범위 이벤트 도우미.
 *
 * @param characterId - Owning character ID. 소유 캐릭터 ID.
 * @param action - Realtime action label. 실시간 액션 이름.
 * @param chatId - Optional created or affected chat ID. 생성되거나 영향받은 선택적 채팅 ID.
 * @returns Realtime mutation event. 실시간 변경 이벤트.
 */
function characterChats(
  characterId: string | null,
  action: string,
  chatId?: string | null,
): StorageMutation {
  if (!characterId) return { action, replaceAll: true };
  return {
    action,
    characterIds: [characterId],
    charactersChanged: true,
    chatsChanged: true,
    ...(chatId ? { chatIds: [chatId] } : {}),
  };
}

/**
 * Describers keyed by `<domain>.<method>`.
 *
 * Only writes expressible in the realtime contract appear here; reads and
 * writes without client-visible fields stay silent.
 * `<domain>.<method>` 키의 설명자. 실시간 계약으로 표현 가능한 쓰기만 포함하며,
 * 읽기나 클라이언트에 보이는 필드가 없는 쓰기는 제외한다.
 */
const DESCRIBERS: Readonly<Record<string, MutationDescriber | undefined>> = {
  "root.replace": () => ({ action: "database-replace", replaceAll: true }),

  "character.create": (call) => character(resultIdAt(call), "character-create"),
  "character.update": (call) => character(idAt(call, 0), "character-update"),
  "character.delete": (call) => character(idAt(call, 0), "character-delete"),
  "group.create": (call) => character(resultIdAt(call), "group-create"),
  "group.update": (call) => character(idAt(call, 0), "group-update"),
  "group.delete": (call) => character(idAt(call, 0), "group-delete"),

  "authorNote.create": () => ({ action: "author-note-create" }),
  "authorNote.update": () => ({ action: "author-note-update" }),
  "authorNote.delete": () => ({ action: "author-note-delete" }),
  "authorNote.scriptWrite.set": () => ({ action: "author-note-script-write" }),

  "persona.create": () => ({ action: "persona-create", rootChanged: true }),
  "persona.update": () => ({ action: "persona-update", rootChanged: true }),
  "persona.delete": () => ({ action: "persona-delete", rootChanged: true }),
  "persona.move": () => ({ action: "persona-move", rootChanged: true }),
  "persona.active.set": () => ({ action: "persona-activate", rootChanged: true }),

  "preset.create": () => ({ action: "preset-create", presetsChanged: true }),
  "preset.update": () => ({ action: "preset-update", presetsChanged: true }),
  "preset.delete": () => ({ action: "preset-delete", presetsChanged: true }),
  "preset.move": () => ({ action: "preset-move", presetsChanged: true }),
  "preset.active.set": () => ({
    action: "preset-activate",
    presetsChanged: true,
  }),

  "module.create": () => ({ action: "module-create", modulesChanged: true }),
  "module.update": () => ({ action: "module-update", modulesChanged: true }),
  "module.delete": () => ({ action: "module-delete", modulesChanged: true }),
  "module.move": () => ({ action: "module-move", modulesChanged: true }),

  "prompt.update": () => ({ action: "prompt-update", rootChanged: true }),

  "chat.create": (call) =>
    characterChats(idAt(call, 0), "chat-create", resultIdAt(call)),
  "chat.update": (call) => chat(idAt(call, 0), "chat-update"),
  "chat.delete": (call) => chat(idAt(call, 0), "chat-delete"),
  "chat.move": (call) => chat(idAt(call, 0), "chat-move"),
  "chat.folder.create": (call) =>
    characterChats(idAt(call, 0), "chat-folder-create"),
  "chat.folder.update": (call) =>
    characterChats(idAt(call, 0), "chat-folder-update"),
  "chat.folder.delete": (call) =>
    characterChats(idAt(call, 0), "chat-folder-delete"),
  "chat.folder.move": (call) =>
    characterChats(idAt(call, 0), "chat-folder-move"),

  "message.create": (call) => chat(idAt(call, 0), "message-create", false),
  "message.update": () => ({ action: "message-update", domains: ["chat"] }),
  "message.delete": () => ({ action: "message-delete", domains: ["chat"] }),

  "branch.create": (call) => chat(chatIdAt(call, 0), "chat-branch-create"),
  "branch.activate": (call) => chat(idAt(call, 0), "chat-branch-activate"),

  "setting.set": (call) => {
    const key = idAt(call, 0);
    return key
      ? {
          action: "setting-update",
          rootChanged: true,
          rootUpsertKeys: [key],
        }
      : { action: "setting-update", rootChanged: true };
  },
  "setting.delete": (call) => {
    const key = idAt(call, 0);
    return key
      ? {
          action: "setting-delete",
          rootChanged: true,
          rootDeleteKeys: [key],
        }
      : { action: "setting-delete", rootChanged: true };
  },

  "pluginCustomStorage.set": (call) => {
    const key = idAt(call, 0);
    return {
      action: "plugin-storage-set",
      pluginStorageUpsertKeys: key ? [key] : [],
    };
  },
  "pluginCustomStorage.delete": (call) => {
    const key = idAt(call, 0);
    return {
      action: "plugin-storage-delete",
      pluginStorageDeleteKeys: key ? [key] : [],
    };
  },
  "pluginCustomStorage.clear": () => ({
    action: "plugin-storage-clear",
    pluginStorageCleared: true,
  }),

  "plugin.upsert": () => ({ action: "plugin-upsert", pluginsChanged: true }),
  "plugin.upsertMany": () => ({ action: "plugin-upsert", pluginsChanged: true }),
  "plugin.delete": () => ({ action: "plugin-delete", pluginsChanged: true }),
  "plugin.deleteMany": () => ({
    action: "plugin-delete",
    pluginsChanged: true,
  }),
  "plugin.patchArguments": () => ({ action: "plugin-upsert", pluginsChanged: true }),
  "plugin.setEnabled": (call) => ({
    action: "plugin-toggle",
    pluginsChanged: true,
    pluginEnabled: call.args[1] === true,
  }),
  "plugin.reorder": () => ({ action: "plugin-reorder", pluginsChanged: true }),
  "plugin.script.upsert": () => ({
    action: "plugin-script-upsert",
    pluginsChanged: true,
  }),
  "plugin.script.upsertMany": () => ({
    action: "plugin-script-upsert",
    pluginsChanged: true,
  }),
};

/**
 * Describes the realtime effect of a storage RPC call.
 *
 * `commit` is absent from the table because its effect cannot be derived from
 * the method name; the caller derives it from the commit payload before
 * broadcasting.
 * 저장소 RPC 호출의 실시간 영향을 설명한다. `commit`은 메서드 이름으로 효과를
 * 알 수 없으므로 표에서 제외되며, 호출자가 전파 전에 커밋 본문에서 도출한다.
 *
 * @param invocation - Call accepted by the router. 라우터가 수락한 호출.
 * @returns Event to broadcast, or null when the call has none. 전파할 이벤트, 없으면 null.
 */
export function describeStorageMutation(
  invocation: StorageRpcInvocation,
): StorageMutation | null {
  const key = `${invocation.domain}.${invocation.method}`;
  const describe = DESCRIBERS[key];
  if (!describe) return null;
  return describe(invocation);
}
