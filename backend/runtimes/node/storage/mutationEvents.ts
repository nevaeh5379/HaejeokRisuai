import type { RealtimeDatabaseChangeEvent } from "../../../../shared/protocol/src/realtimeEvents.ts";
import { parseJsonObject } from "../../../../shared/protocol/jsonValue.ts";
import { objectProperty } from "../../../../shared/protocol/objectProperty.ts";
import type { StorageRpcInvocation } from "../../../api/router.ts";

/**
 * One realtime event derived from a storage RPC call.
 * 저장소 RPC 호출 하나에서 도출한 실시간 이벤트 하나입니다.
 */
export type StorageMutation = RealtimeDatabaseChangeEvent;

/**
 * Builds the event for a call, or null when the call is not a broadcast write.
 * 호출에 대한 이벤트를 만들거나, 전파할 쓰기가 아니면 null을 반환합니다.
 */
type MutationDescriber = (invocation: StorageRpcInvocation) => StorageMutation;

/** Reads an ID argument without trusting its runtime shape. */
function idAt(invocation: StorageRpcInvocation, index: number): string | null {
  const value = invocation.args[index];
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** Reads a string field from an object argument. */
function fieldAt(
  invocation: StorageRpcInvocation,
  index: number,
  field: string,
): unknown {
  const value = invocation.args[index];
  if (!value || typeof value !== "object") return undefined;
  const parsed = parseJsonObject(value);
  return parsed === null ? undefined : objectProperty(parsed, field);
}

/** Reads the `id` field from a create-call result, if present. 생성 호출 결과에서 `id` 필드를 읽습니다. */
function resultIdAt(invocation: StorageRpcInvocation): unknown {
  const created = invocation.result;
  if (!created || typeof created !== "object") return undefined;
  return objectProperty(created, "id");
}

/**
 * Chat-scoped event helper.
 * 채팅 범위 이벤트 도우미입니다.
 */
function chat(chatId: string | null, action: string): StorageMutation {
  return chatId
    ? { action, chatIds: [chatId], charactersChanged: false }
    : { action, replaceAll: true };
}

/**
 * Character-scoped event helper.
 * 캐릭터 범위 이벤트 도우미입니다.
 */
function character(characterId: string | null, action: string): StorageMutation {
  return characterId
    ? { action, characterIds: [characterId], charactersChanged: true }
    : { action, replaceAll: true };
}

/**
 * Describers keyed by `<domain>.<method>`.
 *
 * Only writes that the realtime contract can express appear here; everything
 * else is a read or has no client-visible field, so it stays silent. The
 * entries mirror the mutation table the pre-RPC server carried, but keyed by the
 * RPC path instead of by a hand-written operation object.
 * `<domain>.<method>` 키의 설명자입니다. 실시간 계약으로 표현할 수 있는 쓰기만
 * 여기에 있습니다. 나머지는 읽기이거나 클라이언트가 볼 필드가 없어 조용히
 * 지나갑니다. 항목은 RPC 이전 서버가 들고 있던 뮤테이션 표를 RPC 경로 키로 옮긴
 * 것입니다.
 */
const DESCRIBERS: Readonly<Record<string, MutationDescriber | undefined>> = {
  "root.replace": () => ({ action: "database-replace", replaceAll: true }),

  "character.create": (call) => {
    const id = resultIdAt(call);
    return character(typeof id === "string" ? id : null, "character-create");
  },
  "character.update": (call) => character(idAt(call, 0), "character-update"),
  "group.create": (call) => {
    const id = resultIdAt(call);
    return character(typeof id === "string" ? id : null, "group-create");
  },
  "group.update": (call) => character(idAt(call, 0), "group-update"),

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
    character(idAt(call, 0), "chat-create"),
  "chat.update": (call) => chat(idAt(call, 0), "chat-update"),
  "chat.delete": (call) => chat(idAt(call, 0), "chat-delete"),
  "chat.move": (call) => chat(idAt(call, 0), "chat-move"),
  "chat.folder.create": (call) =>
    character(idAt(call, 0), "chat-folder-create"),
  "chat.folder.update": (call) =>
    character(idAt(call, 0), "chat-folder-update"),
  "chat.folder.delete": (call) =>
    character(idAt(call, 0), "chat-folder-delete"),
  "chat.folder.move": (call) =>
    character(idAt(call, 0), "chat-folder-move"),

  "message.save": (call) => chat(idAt(call, 0), "message-save"),
  "message.delete": (call) => chat(idAt(call, 0), "message-delete"),

  "branch.create": (call) => {
    const chatId = fieldAt(call, 0, "chatId");
    return chat(
      typeof chatId === "string" ? chatId : null,
      "chat-branch-create",
    );
  },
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
 * `commit` is absent from the table because its effect cannot be read from the
 * method name: the commit payload itself says which chats and keys it touched,
 * so the caller derives it before broadcasting.
 * 저장소 RPC 호출의 실시간 영향을 설명합니다. `commit`은 표에 없습니다. 그 효과는
 * 메서드 이름으로 알 수 없고 커밋 본문이 어느 채팅과 키를 건드렸는지 담고 있으므로,
 * 호출자가 전파 전에 직접 도출합니다.
 *
 * @param invocation - Call the router accepted. 라우터가 받아들인 호출입니다.
 * @returns The event to broadcast, or null when the call has none.
 *   전파할 이벤트이거나, 없으면 null입니다.
 */
export function describeStorageMutation(
  invocation: StorageRpcInvocation,
): StorageMutation | null {
  const key = `${invocation.domain}.${invocation.method}`;
  const describe = DESCRIBERS[key];
  if (!describe) return null;
  return describe(invocation);
}
