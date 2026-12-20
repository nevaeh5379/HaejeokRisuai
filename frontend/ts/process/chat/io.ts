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
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { Message, loreBook } from "@risuai/protocol/domain/database.ts";
import type { Chat as LegacyChat } from "@risuai/protocol/domain/legacy/chat.ts";
import type { JsonObject, JsonValue } from "@risuai/protocol/json.ts";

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

function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeImportedLoreBooks(raw: JsonValue): loreBook[] {
  return Array.isArray(raw) ? (raw as unknown as loreBook[]) : [];
}

function normalizeImportedMessages(raw: unknown): Message[] {
  if (!Array.isArray(raw)) return [];
  const result: Message[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const role = entry.role === "user" ? "user" : "char";
    const data = typeof entry.data === "string" ? entry.data : "";
    result.push({
      role,
      data,
      saying: typeof entry.saying === "string" ? entry.saying : undefined,
      chatId: typeof entry.chatId === "string" ? entry.chatId : v4(),
      time: typeof entry.time === "number" ? entry.time : undefined,
    });
  }
  return result;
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
    alertError(m.errors_noData());
    return;
  }

  try {
    const sql = await getSqlStorage();
    const activeChar = await sql.character.read(chaId, "name");
    const rawText = Buffer.from(dat.data).toString("utf-8");

    if (dat.name.endsWith("jsonl")) {
      const lines = rawText.split("\n").filter((line) => line.trim().length > 0);
      const messages: Message[] = [];
      let isFirst = true;
      for (const line of lines) {
        const parsed: unknown = JSON.parse(line);
        if (isRecord(parsed) && typeof parsed.mes === "string") {
          if (!isFirst) {
            messages.push({
              role: parsed.is_user ? "user" : "char",
              data: await formatTavernChat(parsed.mes, activeChar.name),
              chatId: v4(),
            });
          }
        }
        isFirst = false;
      }

      if (messages.length === 0) {
        alertError(m.errors_noData());
        return;
      }

      const created = await sql.chat.create(chaId, "Imported Chat");
      await persistNewChatMessages(chaId, created.id, messages);
      selectChat(created.id);
      alertNormal(m.successImport());
      return;
    }

    if (dat.name.endsWith("json")) {
      const parsed: unknown = JSON.parse(rawText);
      if (!isRecord(parsed)) {
        alertError(m.errors_noData());
        return;
      }

      const chatsToImport: ImportedChatPayload[] = [];
      if (parsed.type === "risuAllChats" && Array.isArray(parsed.data)) {
        for (const item of parsed.data) {
          if (isRecord(item)) {
            chatsToImport.push({
              name: typeof item.name === "string" ? item.name : "Imported Chat",
              note: typeof item.note === "string" ? item.note : "",
              localLore: normalizeImportedLoreBooks(item.localLore),
              fmIndex: typeof item.fmIndex === "number" ? item.fmIndex : -1,
              message: normalizeImportedMessages(item.message),
            });
          }
        }
      } else if (parsed.type === "risuChat" && isRecord(parsed.data)) {
        chatsToImport.push({
          name:
            typeof parsed.data.name === "string"
              ? parsed.data.name
              : "Imported Chat",
          note: typeof parsed.data.note === "string" ? parsed.data.note : "",
          localLore: normalizeImportedLoreBooks(parsed.data.localLore),
          fmIndex:
            typeof parsed.data.fmIndex === "number" ? parsed.data.fmIndex : -1,
          message: normalizeImportedMessages(parsed.data.message),
        });
      } else if (Array.isArray(parsed.message)) {
        chatsToImport.push({
          name: typeof parsed.name === "string" ? parsed.name : "Imported Chat",
          note: typeof parsed.note === "string" ? parsed.note : "",
          localLore: normalizeImportedLoreBooks(parsed.localLore),
          fmIndex: typeof parsed.fmIndex === "number" ? parsed.fmIndex : -1,
          message: normalizeImportedMessages(parsed.message),
        });
      }

      if (chatsToImport.length === 0) {
        alertError(m.errors_noData());
        return;
      }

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
        await persistNewChatMessages(
          chaId,
          created.id,
          chatData.message ?? [],
        );
        lastChatId = created.id;
      }

      if (lastChatId) {
        selectChat(lastChatId);
      } else {
        changeChatTo(0);
      }
      alertNormal(m.successImport());
      return;
    }

    alertError(m.errors_noData());
  } catch (error) {
    alertError(error instanceof Error ? error : String(error));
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
    alertNormal(m.successExport());
  } catch (error) {
    alertError(error instanceof Error ? error : String(error));
  }
}

async function formatTavernChat(chat: string, charName: string): Promise<string> {
  const userName = await getUserName();
  return chat
    .replace(/<([Uu]ser)>|\{\{([Uu]ser)\}\}/g, userName)
    .replace(/((\{\{)|<)([Cc]har)(=.+)?((\}\})|>)/g, charName);
}

/**
 * Duplicates a chat (including all messages and metadata) in SQL storage.
 */
export async function duplicateChat(
  characterIndex: number,
  chatIndex: number,
  options: { selectNew?: boolean } = {},
): Promise<ChatFields | null> {
  const sql = await getSqlStorage();
  const characterCount = await sql.character.count();
  const characters = await sql.character.list({
    offset: 0,
    limit: characterCount,
  });
  const item = characters[characterIndex];
  if (!item) return null;

  const chatRefs = await sql.chat.list(item.chaId, {
    offset: chatIndex,
    limit: 1,
  });
  const sourceRef = chatRefs[0];
  if (!sourceRef) return null;

  const [sourceFields, sourceMessages] = await Promise.all([
    sql.chat.read(sourceRef.id, ...CHAT_READ_KEYS),
    sql.message.list(sourceRef.id, { mode: "full" }),
  ]);

  const created = await sql.chat.create(
    item.chaId,
    `${sourceFields.name || "Chat"} (Copy)`,
  );
  await sql.chat.update(created.id, {
    note: sourceFields.note,
    localLore: safeStructuredClone(sourceFields.localLore ?? []),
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
  });

  const clonedMessages: Message[] = sourceMessages.map((msg) => ({
    ...safeStructuredClone(msg),
    chatId: v4(),
  }));
  await persistNewChatMessages(item.chaId, created.id, clonedMessages);

  if (activeSelection.chaId === item.chaId && options.selectNew) {
    selectChat(created.id);
  }

  return await sql.chat.read(created.id, ...CHAT_READ_KEYS);
}
