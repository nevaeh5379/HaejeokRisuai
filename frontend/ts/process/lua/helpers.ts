import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import {
  CHARACTER_KEYS,
  type CharacterFields,
} from "@risuai/protocol/domain/character.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type {
  Chat,
  ResolvedScriptingCharacter,
  ScriptingApiContext,
  ScriptingEngineState,
} from "./types";
import {
  ScriptingEditDisplayIds,
  ScriptingLowLevelIds,
  ScriptingSafeIds,
} from "./engine";

const CHARACTER_READ_KEYS = ((): [
  keyof CharacterFields,
  ...(keyof CharacterFields)[],
] => {
  const [first, ...rest] = CHARACTER_KEYS;
  if (!first) throw new Error("Character keys must not be empty");
  return [first, ...rest];
})();

const CHAT_READ_KEYS: [keyof ChatFields, ...(keyof ChatFields)[]] = [
  "id",
  "characterId",
  "position",
  "lastDate",
  "activeBranchId",
  "note",
  "globalAuthorNoteId",
  "name",
  "localLore",
  "sdData",
  "supaMemoryData",
  "hypaV2Data",
  "lastMemory",
  "suggestMessages",
  "isStreaming",
  "activeStreamingDisplayOptimizationMode",
  "scriptstate",
  "modules",
  "bindedPersona",
  "fmIndex",
  "hypaV3Data",
  "folderId",
  "bookmarks",
  "useLocallySetGlobalVariables",
  "GLGlobalVariables",
  "onboardingDone",
  "btwSessions",
  "activeBtwSessionId",
];

/**
 * Loads the currently selected character directly from SQL storage.
 * SQL 저장소에서 현재 선택된 캐릭터를 직접 로드합니다.
 *
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 * @returns Resolved active character, or `undefined` when unavailable. 활성 캐릭터 또는 없으면 `undefined`입니다.
 */
export async function loadActiveScriptingCharacter(
  storage?: ISqlStorage,
): Promise<ResolvedScriptingCharacter | undefined> {
  const chaId = activeSelection.chaId;
  if (!chaId) return undefined;
  const sql = storage ?? (await getSqlStorage());
  try {
    return await sql.character.read(chaId, ...CHARACTER_READ_KEYS);
  } catch {
    return undefined;
  }
}

/**
 * Loads all persisted chat metadata fields directly from SQL storage.
 * SQL 저장소에서 저장된 채팅 메타데이터 필드를 모두 직접 로드합니다.
 *
 * @param chatId - Chat ID to read. 조회할 채팅 ID입니다.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 * @returns Persisted chat fields. 저장된 채팅 필드입니다.
 */
export async function loadChatFields(
  chatId: string,
  storage?: ISqlStorage,
): Promise<ChatFields> {
  const sql = storage ?? (await getSqlStorage());
  return await sql.chat.read(chatId, ...CHAT_READ_KEYS);
}

/**
 * Builds a Chat view combining the selected chat metadata with its persisted messages.
 * 선택된 채팅 메타데이터와 저장된 메시지 목록을 결합한 Chat 뷰를 생성합니다.
 *
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 * @returns Chat view, or `undefined` when no chat is selected or readable. 채팅 뷰 또는 선택/조회 불가 시 `undefined`입니다.
 */
export async function getActiveChatView(
  storage?: ISqlStorage,
): Promise<Chat | undefined> {
  const chatId = activeSelection.chatId;
  if (!chatId) return undefined;
  const sql = storage ?? (await getSqlStorage());
  try {
    const [fields, messages] = await Promise.all([
      loadChatFields(chatId, sql),
      sql.message.list(chatId, { mode: "full" }),
    ]);
    return {
      ...fields,
      message: messages,
    };
  } catch {
    return undefined;
  }
}

/**
 * Creates a ScriptingApiContext bound to an engine state and execution mode.
 * 엔진 상태와 실행 모드에 바인딩된 ScriptingApiContext를 생성합니다.
 */
export function createScriptingApiContext(
  state: ScriptingEngineState,
  mode: string,
): ScriptingApiContext {
  const getScriptingCharacter = (): ResolvedScriptingCharacter | undefined => {
    const scriptingChar = state.char;
    if (scriptingChar && scriptingChar.type !== "simple") {
      return scriptingChar;
    }
    return undefined;
  };

  const getStoredScriptingCharacter = ():
    | ResolvedScriptingCharacter
    | undefined => {
    return getScriptingCharacter();
  };

  const markStoredScriptingCharacterDirty = ():
    | ResolvedScriptingCharacter
    | undefined => {
    const scriptingChar = getStoredScriptingCharacter();
    if (scriptingChar && scriptingChar.type !== "group") {
      void (async () => {
        const chaId = activeSelection.chaId;
        if (!chaId) return;
        const sql = await getSqlStorage();
        await sql.character.update(chaId, {
          globalLore: scriptingChar.globalLore,
          backgroundHTML: scriptingChar.backgroundHTML,
          desc: scriptingChar.desc,
          firstMessage: scriptingChar.firstMessage,
        });
      })();
    }
    return scriptingChar;
  };

  const getScriptingRequestCharacter = ():
    | CharacterFields
    | character
    | undefined => {
    const scriptingChar = getScriptingCharacter();
    return scriptingChar?.type === "character" ? scriptingChar : undefined;
  };

  return {
    state,
    mode,
    safeIds: ScriptingSafeIds,
    editDisplayIds: ScriptingEditDisplayIds,
    lowLevelIds: ScriptingLowLevelIds,
    getScriptingCharacter,
    getStoredScriptingCharacter,
    markStoredScriptingCharacterDirty,
    getScriptingRequestCharacter,
  };
}
