import { z } from "zod";
import { v4 } from "uuid";
import * as m from "src/paraglide/messages";
import { alertError, alertNormal } from "../../gui/alert";
import { changeChatTo, downloadFile } from "../../core/globalApi.svelte";
import {
  activeSelection,
  selectChat,
} from "../../storage/sql/activeSelection.svelte";
import { getSqlStorage } from "../../storage/sql/sqlStorageFactory";
import { loadChatMessages } from "../../storage/sql/messagePersistence";
import { persistNewChatMessages } from "../../storage/sql/messagePersistence";
import { toLegacyChat } from "../../plugins/legacyObjects";
import { materializeChatNote } from "../../chat/authorNote";
import { safeStructuredClone } from "../../util/polyfill";
import { getUserName, selectSingleFile } from "../../util/util";
import {
  normalizeLoreBook,
  rawLoreBookSchema,
} from "../modules/moduleParsing";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { Message } from "@risuai/protocol/domain/database.ts";
import type { Chat as LegacyChat } from "@risuai/protocol/domain/legacy/chat.ts";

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

const importedMessageEntrySchema = z.strictObject({
  role: z.string().optional(),
  data: z.string().optional(),
  saying: z.string().optional(),
  chatId: z.string().optional(),
  time: z.number().optional(),
  name: z.string().optional(),
  otherUser: z.boolean().optional(),
  disabled: z.union([z.boolean(), z.literal("allBefore")]).optional(),
  isComment: z.boolean().optional(),
});

const importedMessageSchema = importedMessageEntrySchema.transform(
  (entry): Message => ({
    illustrations: [],
    role: entry.role === "user" ? "user" : "char",
    data: entry.data ?? "",
    saying: entry.saying ?? "",
    chatId: entry.chatId ?? v4(),
    time: entry.time ?? 0,
    generationInfo: {},
    promptInfo: {},
    name: entry.name ?? "",
    otherUser: entry.otherUser ?? false,
    disabled: entry.disabled ?? false,
    isComment: entry.isComment ?? false,
  }),
);

const importedChatShape = {
  name: z.string().optional(),
  note: z.string().optional(),
  localLore: z.array(rawLoreBookSchema).optional(),
  fmIndex: z.number().optional(),
  message: z.array(importedMessageSchema).optional(),
};

const importedChatBaseSchema = z.strictObject(importedChatShape);

function toImportedChatPayload(
  chat: z.infer<typeof importedChatBaseSchema>,
) {
  return {
    name: chat.name ?? "Imported Chat",
    note: chat.note ?? "",
    localLore: (chat.localLore ?? []).map(normalizeLoreBook),
    fmIndex: chat.fmIndex ?? -1,
    message: chat.message ?? [],
  };
}

const importedChatPayloadSchema = importedChatBaseSchema.transform(
  toImportedChatPayload,
);

type ImportedChatPayload = z.infer<typeof importedChatPayloadSchema>;

const bareImportedChatSchema = z
  .strictObject({
    ...importedChatShape,
    message: z.array(importedMessageSchema),
  })
  .transform(toImportedChatPayload);

const risuChatEnvelopeSchema = z.strictObject({
  type: z.literal("risuChat"),
  data: importedChatPayloadSchema,
});

const risuAllChatsEnvelopeSchema = z.strictObject({
  type: z.literal("risuAllChats"),
  data: z.array(importedChatPayloadSchema),
});

const tavernChatLineSchema = z.strictObject({
  mes: z.string().optional(),
  is_user: z.boolean().optional(),
});

function parseImportedChats(parsedValue: unknown): ImportedChatPayload[] {
  const probe = z
    .strictObject({ type: z.string().optional() })
    .safeParse(parsedValue);
  if (!probe.success) return [];
  if (probe.data.type === "risuAllChats") {
    return risuAllChatsEnvelopeSchema.parse(parsedValue).data;
  }
  if (probe.data.type === "risuChat") {
    return [risuChatEnvelopeSchema.parse(parsedValue).data];
  }
  if (Array.isArray(probe.data.message)) {
    return [bareImportedChatSchema.parse(parsedValue)];
  }
  return [];
}

async function parseJsonlMessages(
  lines: string[],
  charName: string,
): Promise<Message[]> {
  const messages: Message[] = [];
  for (const [index, line] of lines.entries()) {
    const parsedValue: unknown = JSON.parse(line);
    const parsed = tavernChatLineSchema.parse(parsedValue);
    if (index === 0 || parsed.mes === undefined) continue;
    messages.push({
      illustrations: [],
      role: parsed.is_user ? "user" : "char",
      data: await formatTavernChat(parsed.mes, charName),
      saying: "",
      chatId: v4(),
      time: 0,
      generationInfo: {},
      promptInfo: {},
      name: "",
      otherUser: false,
      disabled: false,
      isComment: false,
    });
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
      note: chatData.note,
      localLore: chatData.localLore,
      fmIndex: chatData.fmIndex,
    });
    await persistNewChatMessages(chaId, created.id, chatData.message);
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
  const chatsToImport = parseImportedChats(parsedValue);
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
      const messages = await loadChatMessages(sql, ref.id);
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
  const item = characters.find((_, index) => index === characterIndex);
  if (!item) return null;

  const chatRefs = await sql.chat.list(item.chaId, {
    offset: chatIndex,
    limit: 1,
  });
  const sourceRef = chatRefs.find((_, index) => index === chatIndex);
  if (!sourceRef) return null;

  const [sourceFields, sourceMessages] = await Promise.all([
    sql.chat.read(sourceRef.id, ...CHAT_READ_KEYS),
    loadChatMessages(sql, sourceRef.id),
  ]);

  const created = await sql.chat.create(
    item.chaId,
    `${sourceFields.name || "Chat"} (Copy)`,
  );
  await sql.chat.update(created.id, buildDuplicatePatch(sourceFields));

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
