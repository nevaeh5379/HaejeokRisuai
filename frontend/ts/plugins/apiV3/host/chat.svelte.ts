import { toLegacyLorebook } from "../../legacyObjects";
import { getCachedChatOrder } from "../../legacyStorageBridge";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { onStorageChanged } from "src/ts/storage/sql/storageEvents.svelte";
import { v4 } from "uuid";
import {
  risuChatParser,
  type CbsConditions,
} from "src/ts/parser/parser.svelte";
import { isChatGenerationActive } from "src/ts/process/chat/runtimeState";
import { processScriptFull } from "src/ts/process/scripts/scripts";
import { getModelInfo } from "src/ts/model/modellist";
import { getModuleLorebooks } from "src/ts/process/modules/modules";
import type { Message } from "@risuai/protocol/domain/database.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import {
  CHARACTER_KEYS,
  type CharacterFields,
} from "@risuai/protocol/domain/character.ts";
import { getLogger } from "@logtape/logtape";

const logger = getLogger(["haejeok", "plugin", "api"]);

type ParseRisuChatOptions = {
  messageIndex?: number;
  role?: string;
  processRegex?: boolean;
  runVar?: boolean;
  rmVar?: boolean;
  tokenizeAccurate?: boolean;
  cbsConditions?: CbsConditions;
};

/**
 * Converts a non-empty readonly key list into a non-empty tuple.
 * 비어 있지 않은 읽기 전용 키 목록을 비어 있지 않은 튜플로 변환함.
 *
 * @param keys - Key list to convert. 변환할 키 목록.
 * @returns Non-empty tuple of the same keys. 동일한 키들의 비어 있지 않은 튜플.
 */
function toNonEmptyKeyTuple<K extends string>(
  first: K,
  ...rest: readonly K[]
): [K, ...K[]] {
  return [first, ...rest];
}

const CHARACTER_READ_KEYS = toNonEmptyKeyTuple(
  CHARACTER_KEYS[0],
  ...CHARACTER_KEYS.slice(1),
);

const PARSE_CHAR_CACHE_DOMAINS = ["character", "lorebook", "script"] as const;
let cachedParseChar: { chaId: string; fields: CharacterFields } | null = null;
let parseCharCacheGeneration = 0;
let parseCharCacheUnsubscribers: Array<() => void> = [];

/**
 * Clears the single-entry character fields cache used by `parseRisuChat` and
 * detaches its storage invalidation listeners.
 * `parseRisuChat`가 사용하는 단일 캐릭터 필드 캐시를 비우고 저장소 무효화
 * 리스너 구독을 해제함.
 */
function invalidateParseCharCache(): void {
  parseCharCacheGeneration += 1;
  cachedParseChar = null;
  for (const unsubscribe of parseCharCacheUnsubscribers) {
    unsubscribe();
  }
  parseCharCacheUnsubscribers = [];
}

/**
 * Loads character fields for `parseRisuChat`, reusing a single-entry cache
 * invalidated synchronously on character, lorebook, or script mutations.
 * `parseRisuChat`용 캐릭터 필드를 불러오며, 캐릭터·로어북·스크립트 변경 시
 * 동기적으로 무효화되는 단일 항목 캐시를 재사용함.
 *
 * @param sql - SQL storage instance. SQL 저장소 인스턴스.
 * @param chaId - Active character ID. 활성 캐릭터 ID.
 * @returns Character fields for parsing. 파싱에 사용할 캐릭터 필드.
 */
async function loadParseCharacterFields(
  sql: ISqlStorage,
  chaId: string,
): Promise<CharacterFields> {
  if (cachedParseChar && cachedParseChar.chaId === chaId) {
    return cachedParseChar.fields;
  }
  if (parseCharCacheUnsubscribers.length === 0) {
    parseCharCacheUnsubscribers = PARSE_CHAR_CACHE_DOMAINS.map((domain) =>
      onStorageChanged(domain, invalidateParseCharCache),
    );
  }
  const capturedGeneration = parseCharCacheGeneration;
  const fields = await sql.character.read(chaId, ...CHARACTER_READ_KEYS);
  if (capturedGeneration === parseCharCacheGeneration) {
    cachedParseChar = { chaId, fields };
  }
  return fields;
}

/**
 * Resolves the active character and chat for a parse request.
 * 파싱 요청에 사용할 활성 캐릭터와 채팅을 확인함.
 *
 * @returns Active character and chat IDs. 활성 캐릭터와 채팅 ID.
 */
function resolveParseTarget(): { chaId: string; chatId: string } {
  const chaId = activeSelection.chaId;
  if (!chaId) throw new Error("No character selected");
  const chatId = activeSelection.chatId;
  if (!chatId) throw new Error("No active chat found");
  return { chaId, chatId };
}

/**
 * Validates a requested message index against the loaded messages.
 * 로드된 메시지에 대해 요청된 메시지 인덱스를 검증함.
 *
 * @param options - Parse options. 파싱 옵션.
 * @param messageCount - Number of loaded messages. 로드된 메시지 수.
 * @returns Validated message index. 검증된 메시지 인덱스.
 */
function resolveMessageIndex(
  options: ParseRisuChatOptions | undefined,
  messageCount: number,
): number {
  const chatID = options?.messageIndex ?? -1;
  if (!Number.isInteger(chatID) || chatID < -1 || chatID >= messageCount) {
    throw new Error(`Invalid messageIndex: ${chatID}`);
  }
  return chatID;
}

/**
 * Builds CBS conditions from parse options.
 * 파싱 옵션으로부터 CBS 조건을 만듦.
 *
 * @param options - Parse options. 파싱 옵션.
 * @returns Merged CBS conditions. 병합된 CBS 조건.
 */
function buildCbsConditions(
  options: ParseRisuChatOptions | undefined,
): CbsConditions {
  const role = options?.role;
  return {
    ...(role ? { chatRole: role } : {}),
    ...(options?.cbsConditions ?? {}),
  };
}

/**
 * Resolves the AI model of the active preset, falling back to the first
 * stored preset when no preset is active.
 * 활성 프리셋의 AI 모델을 확인하고, 활성 프리셋이 없을 경우 저장된 첫 번째
 * 프리셋으로 대체함.
 *
 * @param sql - SQL storage instance. SQL 저장소 인스턴스.
 * @returns Active AI model identifier, or an empty string. 활성 AI 모델
 * 식별자이거나, 없으면 빈 문자열.
 */
async function resolveActiveAiModel(sql: ISqlStorage): Promise<string> {
  const activePreset = await sql.preset.active.get();
  if (activePreset) {
    return (await activePreset.get("aiModel")).aiModel;
  }
  const firstPresets = await sql.preset.list({ offset: 0, limit: 1 });
  if (firstPresets.length === 0) return "";
  return (await sql.preset.read(firstPresets[0].id, "aiModel")).aiModel;
}

/**
 * Appends a user message to a chat at the next message position.
 * 채팅의 다음 메시지 위치에 사용자 메시지를 추가함.
 *
 * @param sql - SQL storage instance. SQL 저장소 인스턴스.
 * @param chatId - Target chat ID. 대상 채팅 ID.
 * @param message - Message text to append. 추가할 메시지 텍스트.
 */
async function appendUserMessage(
  sql: ISqlStorage,
  chatId: string,
  message: string,
): Promise<void> {
  const appendedUserMessage: Message = {
    role: "user",
    data: message,
    chatId: v4(),
    time: Date.now(),
  };
  const existingMessages = await sql.message.list(chatId, {
    mode: "full",
  });
  await sql.message.save(chatId, {
    ...appendedUserMessage,
    position: existingMessages.length,
  });
}

export const pluginChat = {
  parseRisuChat: async (text: string, options?: ParseRisuChatOptions) => {
    logger.debug("parsing risu chat");
    const { chaId, chatId } = resolveParseTarget();
    const sql = await getSqlStorage();
    const [char, chatOrder, page] = await Promise.all([
      loadParseCharacterFields(sql, chaId),
      getCachedChatOrder(chaId),
      options?.messageIndex === undefined || options.messageIndex === -1
        ? undefined
        : sql.message.page(chatId, undefined, 1),
    ]);
    if (!chatOrder.includes(chatId)) {
      await sql.chat.read(chatId, "id");
    }
    const chatTarget = {
      characterId: chaId,
      chatId,
    };
    const chatID = resolveMessageIndex(options, page?.total ?? 0);
    const cbsConditions = buildCbsConditions(options);
    const parsed = risuChatParser(text, {
      chara: char,
      chatID,
      role: options?.role,
      runVar: options?.runVar,
      rmVar: options?.rmVar,
      tokenizeAccurate: options?.tokenizeAccurate,
      chatTarget,
      cbsConditions,
    });
    if (!options?.processRegex) return parsed;
    return (
      await processScriptFull(
        char,
        parsed,
        "editprocess",
        chatID,
        cbsConditions,
        chatTarget,
      )
    ).data;
  },
  getCurrentLorebookEntries: async () => {
    logger.debug("getting current lorebook entries");
    const chaId = activeSelection.chaId;
    if (!chaId) return [];

    const chatId = activeSelection.chatId;
    const sql = await getSqlStorage();
    const [charFields, chatFields] = await Promise.all([
      sql.character.read(chaId, "globalLore"),
      chatId ? sql.chat.read(chatId, "localLore") : Promise.resolve(null),
    ]);
    const characterLore = charFields.globalLore;
    const chatLore = chatFields ? chatFields.localLore : [];
    const moduleLore = await getModuleLorebooks();
    return $state
      .snapshot(characterLore.concat(chatLore).concat(moduleLore))
      .map(toLegacyLorebook);
  },
  sendChat: async (message: string) => {
    logger.debug("sending chat via plugin API");
    if (typeof message !== "string") {
      throw new Error("Message must be a string");
    }

    const sql = await getSqlStorage();
    const aiModel = await resolveActiveAiModel(sql);
    if (getModelInfo(aiModel).id.startsWith("pluginmodel:::"))
    // Executing plugin provider is block because it can be used for loopholes for ipc right now.
    {
      throw new Error(
        "Sending chat with plugin-based model is currently blocked",
      );
    }

    const chaId = activeSelection.chaId;
    if (!chaId) throw new Error("No character selected");

    const chatId = activeSelection.chatId;
    if (!chatId) throw new Error("No active chat found");

    if (isChatGenerationActive(chatId)) {
      throw new Error("This chat already has a generation in progress");
    }

    if (message) {
      await appendUserMessage(sql, chatId, message);
    }

    const { sendChat: processSendChat } =
      await import("src/ts/process/index.svelte");
    await processSendChat(-1, {
      targetCharacterId: chaId,
      targetChatId: chatId,
    });

    return true;
  },
};
