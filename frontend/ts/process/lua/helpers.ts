import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { loadChatMessages } from "src/ts/storage/sql/messagePersistence";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import { readCharacterParseFields } from "../../character/characterParseFields";
import {
  currentParserCharacter,
  resolveActiveChatView,
} from "../../parser/parserState.svelte";
import { DBCache } from "../../storage/sql/dbCache";
import { onStorageChanged } from "../../storage/sql/storageEvents.svelte";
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

const chatFieldsCache = new DBCache<ChatFields>({
  maxEntries: 8,
});
const chatViewCache = new DBCache<Chat | null>({
  maxEntries: 2,
});

onStorageChanged("chat", () => {
  chatFieldsCache.invalidatePrefix("chat:");
  chatViewCache.invalidatePrefix("chat:");
});
onStorageChanged("message", () => {
  chatViewCache.invalidatePrefix("message:");
});
onStorageChanged("branch", () => {
  chatViewCache.invalidatePrefix("branch:");
});

/**
 * Loads the currently selected character through the shared parse-field cache.
 * 공유 파싱 필드 캐시를 통해 현재 선택된 캐릭터를 불러옴.
 *
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스.
 * @returns Resolved active character, or `undefined` when unavailable. 활성 캐릭터, 없으면 `undefined`.
 */
export async function loadActiveScriptingCharacter(
  storage?: ISqlStorage,
): Promise<ResolvedScriptingCharacter | undefined> {
  const chaId = activeSelection.chaId;
  if (!chaId) return undefined;
  const activeChar = currentParserCharacter();
  if (activeChar && activeChar.chaId === chaId && activeChar.type !== "group") {
    return activeChar;
  }
  const parseFields = await readCharacterParseFields(chaId, storage);
  return parseFields ?? undefined;
}

/**
 * Loads all persisted chat metadata fields directly from SQL storage.
 * SQL 저장소에서 저장된 채팅 메타데이터 필드를 모두 직접 로드함.
 *
 * @param chatId - Chat ID to read. 조회할 채팅 ID.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스.
 * @returns Persisted chat fields. 저장된 채팅 필드.
 */
export async function loadChatFields(
  chatId: string,
  storage?: ISqlStorage,
): Promise<ChatFields> {
  return chatFieldsCache.get(chatId, {
    tags: [`chat:${chatId}`],
    load: async () => {
      const sql = storage ?? (await getSqlStorage());
      return await sql.chat.read(chatId, ...CHAT_READ_KEYS);
    },
  });
}

function cloneScriptingChat(view: Chat): Chat {
  return {
    ...view,
    message: view.message.map((message) => ({ ...message })),
  };
}

/**
 * Builds a Chat view combining the selected chat metadata with its persisted messages.
 * 선택된 채팅 메타데이터와 저장된 메시지 목록을 결합한 Chat 뷰를 생성함.
 *
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스.
 * @returns Chat view, or `undefined` when no chat is selected or readable. 채팅 뷰, 선택/조회 불가 시 `undefined`.
 */
export async function getActiveChatView(
  storage?: ISqlStorage,
  options?: { readOnly?: boolean },
): Promise<Chat | undefined> {
  const chatId = activeSelection.chatId;
  if (!chatId) return undefined;
  const readOnly = options?.readOnly === true;
  const synced = resolveActiveChatView();
  if (synced && synced.id === chatId) {
    return readOnly ? synced : cloneScriptingChat(synced);
  }
  const cached = await chatViewCache.get(chatId, {
    tags: [`chat:${chatId}`, `message:${chatId}`, `branch:${chatId}`],
    load: async (): Promise<Chat | null> => {
      const sql = storage ?? (await getSqlStorage());
      try {
        const [fields, messages] = await Promise.all([
          loadChatFields(chatId, sql),
          loadChatMessages(sql, chatId),
        ]);
        return { ...fields, message: messages };
      } catch {
        return null;
      }
    },
  });
  if (!cached) return undefined;
  return readOnly ? cached : cloneScriptingChat(cached);
}

/**
 * Creates a ScriptingApiContext bound to an engine state and execution mode.
 * 엔진 상태와 실행 모드에 바인딩된 ScriptingApiContext를 생성함.
 */
export function createScriptingApiContext(
  state: ScriptingEngineState,
  mode: string,
): ScriptingApiContext {
  const getScriptingCharacter = (): ResolvedScriptingCharacter | undefined => {
    return state.char;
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
    if (
      scriptingChar &&
      scriptingChar.type !== "group" &&
      "utilityBot" in scriptingChar
    ) {
      return scriptingChar;
    }
    return undefined;
  };

  return {
    state,
    get mode() {
      return state.activeMode ?? mode;
    },
    safeIds: ScriptingSafeIds,
    editDisplayIds: ScriptingEditDisplayIds,
    lowLevelIds: ScriptingLowLevelIds,
    getScriptingCharacter,
    getStoredScriptingCharacter,
    markStoredScriptingCharacterDirty,
    getScriptingRequestCharacter,
  };
}
