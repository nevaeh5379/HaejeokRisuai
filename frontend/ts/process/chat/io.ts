import { v4 } from "uuid";
import * as m from "src/paraglide/messages";
import { alertError, alertNormal } from "../../gui/alert";
import { changeChatTo, downloadFile } from "../../core/globalApi.svelte";
import {
  activeSelection,
  selectChat,
} from "../../storage/sql/activeSelection.svelte";
import { getSqlStorage } from "../../storage/sql/sqlStorageFactory";
import { persistNewChatMessages } from "../../storage/sql/messagePersistence";
import { toLegacyChat } from "../../plugins/legacyObjects";
import { materializeChatNote } from "../../chat/authorNote";
import { safeStructuredClone } from "../../util/polyfill";
import { getUserName, selectSingleFile } from "../../util/util";
import { parseLoreBookArray } from "../modules/moduleParsing";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { Message, loreBook } from "@risuai/protocol/domain/database.ts";
import type { Chat as LegacyChat } from "@risuai/protocol/domain/legacy/chat.ts";
import type { JsonObject, JsonValue } from "@risuai/protocol/json.ts";
import { parseJsonObject } from "@risuai/protocol/jsonValue.ts";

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

interface ImportedChatPayload {
  name?: string;
  note?: string;
  localLore?: loreBook[];
  fmIndex?: number;
  message?: Message[];
}

function normalizeImportedLoreBooks(raw: JsonValue): loreBook[] {
  return parseLoreBookArray(raw) ?? [];
}

function toImportedMessage(entry: JsonObject): Message {
  const role = entry.role === "user" ? "user" : "char";
  const data = typeof entry.data === "string" ? entry.data : "";
  return {
    role,
    data,
    saying: typeof entry.saying === "string" ? entry.saying : undefined,
    chatId: typeof entry.chatId === "string" ? entry.chatId : v4(),
    time: typeof entry.time === "number" ? entry.time : undefined,
  };
}

function normalizeImportedMessages(raw: unknown): Message[] {
  if (!Array.isArray(raw)) return [];
  const result: Message[] = [];
  for (const entry of raw) {
    const object = parseJsonObject(entry);
    if (object) result.push(toImportedMessage(object));
  }
  return result;
}

function toImportedChatPayload(obj: JsonObject): ImportedChatPayload {
  return {
    name: typeof obj.name === "string" ? obj.name : "Imported Chat",
    note: typeof obj.note === "string" ? obj.note : "",
    localLore: normalizeImportedLoreBooks(obj.localLore),
    fmIndex: typeof obj.fmIndex === "number" ? obj.fmIndex : -1,
    message: normalizeImportedMessages(obj.message),
  };
}

function parseImportedChats(parsed: JsonObject): ImportedChatPayload[] {
  const chatsToImport: ImportedChatPayload[] = [];
  if (parsed.type === "risuAllChats" && Array.isArray(parsed.data)) {
    for (const item of parsed.data) {
      const obj = parseJsonObject(item);
      if (obj) chatsToImport.push(toImportedChatPayload(obj));
    }
    return chatsToImport;
  }
  if (parsed.type === "risuChat") {
    const data = parseJsonObject(parsed.data);
    if (data) chatsToImport.push(toImportedChatPayload(data));
    return chatsToImport;
  }
  if (Array.isArray(parsed.message)) {
    chatsToImport.push(toImportedChatPayload(parsed));
  }
  return chatsToImport;
}

async function parseJsonlMessages(
  lines: string[],
  charName: string,
): Promise<Message[]> {
  const messages: Message[] = [];
  let isFirst = true;
  for (const line of lines) {
    const parsedValue: unknown = JSON.parse(line);
    const parsed = parseJsonObject(parsedValue);
    if (parsed && typeof parsed.mes === "string" && !isFirst) {
      messages.push({
        role: parsed.is_user ? "user" : "char",
        data: await formatTavernChat(parsed.mes, charName),
        chatId: v4(),
      });
    }
    isFirst = false;
  }
  return messages;
}

async function importJsonlChat(
  sql: Awaited<ReturnType<typeof getSqlStorage>>,
  chaId: string,
  rawText: string,
  charName: string,
): Promise<void> {
  const lines = rawText.split("\n").filter((line) => line.trim().length > 0);
  const messages = await parseJsonlMessages(lines, charName);
  if (messages.length === 0) {
    void alertError(m.errors_noData());
    return;
  }
  const created = await sql.chat.create(chaId, "Imported Chat");
  await persistNewChatMessages(chaId, created.id, messages);
  selectChat(created.id);
  void alertNormal(m.successImport());
}

async function createImportedChats(
  sql: Awaited<ReturnType<typeof getSqlStorage>>,
  chaId: string,
  chatsToImport: ImportedChatPayload[],
): Promise<string | null> {
  let lastChatId: string | null = null;
  for (const chatData of chatsToImport) {
    const created = await sql.chat.create(
      chaId,
      chatData.name || "Imported Chat",
    );
    await sql.chat.update(created.id, {
      note: chatData.note ?? "",
      localLore: chatData.localLore ?? [],
      fmIndex: chatData.fmIndex ?? -1,
    });
    await persistNewChatMessages(chaId, created.id, chatData.message ?? []);
    lastChatId = created.id;
  }
  return lastChatId;
}

async function importJsonChat(
  sql: Awaited<ReturnType<typeof getSqlStorage>>,
  chaId: string,
  rawText: string,
): Promise<void> {
  const parsedValue: unknown = JSON.parse(rawText);
  const parsed = parseJsonObject(parsedValue);
  if (!parsed) {
    void alertError(m.errors_noData());
    return;
  }
  const chatsToImport = parseImportedChats(parsed);
  if (chatsToImport.length === 0) {
    void alertError(m.errors_noData());
    return;
  }
  const lastChatId = await createImportedChats(sql, chaId, chatsToImport);
  if (lastChatId) {
    selectChat(lastChatId);
  } else {
    void changeChatTo(0);
  }
  void alertNormal(m.successImport());
}

/**
 * Imports one or more chats (JSONL, RisuChat JSON, or RisuAllChats JSON)
 * into the currently selected character using SQL storage.
 */
export async function importChat(): Promise<void> {
  const dat = await selectSingleFile(["json", "jsonl", "txt", "html"]);
  if (!dat) return;

  const chaId = activeSelection.chaId;
  if (!chaId) {
    void alertError(m.errors_noData());
    return;
  }

  try {
    const sql = await getSqlStorage();
    const activeChar = await sql.character.read(chaId, "name");
    const rawText = Buffer.from(dat.data).toString("utf-8");

    if (dat.name.endsWith("jsonl")) {
      await importJsonlChat(sql, chaId, rawText, activeChar.name);
      return;
    }
    if (dat.name.endsWith("json")) {
      await importJsonChat(sql, chaId, rawText);
      return;
    }
    void alertError(m.errors_noData());
  } catch (error) {
    void alertError(error instanceof Error ? error : String(error));
  }
}

/**
 * Exports all chats belonging to the active character as a `risuAllChats` JSON file.
 */
export async function exportAllChats(): Promise<void> {
  try {
    const chaId = activeSelection.chaId;
    if (!chaId) return;

    const sql = await getSqlStorage();
    const activeChar = await sql.character.read(chaId, "name");
    const refs: Array<{ id: string; position: number }> = [];
    const pageSize = 500;
    for (;;) {
      const batch = await sql.chat.list(chaId, {
        offset: refs.length,
        limit: pageSize,
      });
      refs.push(...batch);
      if (batch.length < pageSize) break;
    }

    const allChats: LegacyChat[] = [];
    for (const ref of refs) {
      const fields = await sql.chat.read(ref.id, ...CHAT_READ_KEYS);
      const messages = await sql.message.list(ref.id, { mode: "full" });
      const legacyChat = toLegacyChat(fields, messages);
      allChats.push(await materializeChatNote(legacyChat));
    }

    const date = new Date().toISOString().replace(/[:.]/g, "-");
    const stringl = JSON.stringify({
      type: "risuAllChats",
      ver: 2,
      data: allChats,
      folders: [],
    });
    if (
      !(await downloadFile(
        `${activeChar.name}_all_chats_${date}`.replace(/[<>:"/\\|?*.,]/g, "") +
          ".json",
        stringl,
      ))
    ) {
      throw new Error("Chat export could not be written to disk");
    }
    void alertNormal(m.successExport());
  } catch (error) {
    void alertError(error instanceof Error ? error : String(error));
  }
}

async function formatTavernChat(chat: string, charName: string): Promise<string> {
  const userName = await getUserName();
  return chat
    .replace(/<([Uu]ser)>|\{\{([Uu]ser)\}\}/g, userName)
    .replace(/((\{\{)|<)([Cc]har)(=.+)?((\}\})|>)/g, charName);
}

function buildDuplicatePatch(sourceFields: ChatFields) {
  return {
    note: sourceFields.note,
    localLore: safeStructuredClone(sourceFields.localLore),
    sdData: sourceFields.sdData,
    supaMemoryData: sourceFields.supaMemoryData,
    hypaV2Data: sourceFields.hypaV2Data
      ? safeStructuredClone(sourceFields.hypaV2Data)
      : undefined,
    lastMemory: sourceFields.lastMemory,
    suggestMessages: safeStructuredClone(sourceFields.suggestMessages ?? []),
    scriptstate: sourceFields.scriptstate
      ? safeStructuredClone(sourceFields.scriptstate)
      : undefined,
    modules: safeStructuredClone(sourceFields.modules ?? []),
    bindedPersona: sourceFields.bindedPersona,
    fmIndex: sourceFields.fmIndex,
    hypaV3Data: sourceFields.hypaV3Data
      ? safeStructuredClone(sourceFields.hypaV3Data)
      : undefined,
    folderId: sourceFields.folderId,
  };
}

/**
 * Resolves the target SQL position for a duplicated chat.
 * 복제된 채팅의 대상 SQL 위치를 계산함.
 *
 * @param sourcePosition - Position of the source chat. 원본 채팅의 위치.
 * @param options - Duplication options (`selectNew`, `insertIndex`). 복제 옵션 (`selectNew`, `insertIndex`).
 * @returns Non-negative insert position for `sql.chat.create`. `sql.chat.create`에 전달할 0 이상의 삽입 위치.
 */
function resolveDuplicateInsertPosition(
  sourcePosition: number,
  options: { selectNew?: boolean; insertIndex?: number },
): number {
  const position =
    options.insertIndex ?? (options.selectNew ? 0 : sourcePosition + 1);
  return Math.max(0, position);
}

/**
 * Checks whether an error indicates that a requested chat ID does not exist.
 * 요청한 채팅 ID가 존재하지 않음을 나타내는 오류인지 확인함.
 *
 * @param error - Caught error value. 포착된 오류 값.
 * @returns `true` if the error is a chat-not-found error. 채팅 미존재 오류이면 `true`.
 */
function isChatNotFoundError(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith("Chat not found:");
}

/**
 * Duplicates a chat (including all messages and metadata) in SQL storage.
 * SQL 스토리지에서 채팅(모든 메시지와 메타데이터 포함)을 복제함.
 *
 * @param characterId - ID of the character owning the chat. 채팅을 소유한 캐릭터의 ID.
 * @param chatId - ID of the chat to duplicate. 복제할 채팅의 ID.
 * @param options - Optional duplication settings (`selectNew`, `insertIndex`). 선택적 복제 옵션 (`selectNew`, `insertIndex`).
 * @returns The newly created chat fields, or `null` if the character or chat was not found. 새로 생성된 채팅 필드 또는 캐릭터/채팅을 찾지 못한 경우 `null`.
 */
export async function duplicateChat(
  characterId: string,
  chatId: string,
  options: { selectNew?: boolean; insertIndex?: number } = {},
): Promise<ChatFields | null> {
  if (!characterId || !chatId) return null;

  const sql = await getSqlStorage();
  let sourceFields: ChatFields;
  try {
    sourceFields = await sql.chat.read(chatId, ...CHAT_READ_KEYS);
  } catch (error) {
    if (isChatNotFoundError(error)) return null;
    throw error;
  }
  if (sourceFields.characterId !== characterId) return null;

  const sourceMessages = await sql.message.list(chatId, { mode: "full" });

  const created = await sql.chat.create(
    characterId,
    `${sourceFields.name || "Chat"} (Copy)`,
    resolveDuplicateInsertPosition(sourceFields.position, options),
  );
  await sql.chat.update(created.id, buildDuplicatePatch(sourceFields));

  const clonedMessages: Message[] = sourceMessages.map((msg) => ({
    ...safeStructuredClone(msg),
    chatId: v4(),
  }));
  await persistNewChatMessages(characterId, created.id, clonedMessages);

  if (activeSelection.chaId === characterId && options.selectNew) {
    selectChat(created.id);
  }

  return await sql.chat.read(created.id, ...CHAT_READ_KEYS);
}
