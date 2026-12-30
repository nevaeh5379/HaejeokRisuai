// Legacy chat splitter: flattens a chat document into `chat.*` rows.

import { z } from "zod";
import {
  rawBookmarkSchema,
  rawChatSourceSchema,
  type RawChatSource,
} from "../../common/relationalCodecSchemas.ts";
import type { ChatBookmark } from "../../../shared/protocol/domain/chat.ts";
import type { StreamingDisplayOptimizationMode } from "../../../shared/protocol/domain/database.ts";
import type {
  AttributeRow,
  ChatBookmarkRow,
  ChatMemoryRow,
  ChatModuleRow,
  ChatScriptStateRow,
  ChatSuggestionRow,
} from "../../common/relationalRows.ts";
import {
  hypaV2DataSchema,
  hypaV3DataSchema,
} from "../../common/domainSchemas.ts";
import { splitLore, type LoreRowFields } from "./relationalCodecLore.ts";
import { CHAT_SCALARS, type ChatSplitInput } from "./relationalCodecFields.ts";
import {
  containsNul,
  coreText,
  nullableBoolean,
  nullableNumber,
  nullableText,
  relationalList,
  remainingAttributeRows,
  requireNumber,
  requireText,
  splitSource,
  stringRows,
} from "./relationalCodecCore.ts";

/** Core `chat.chats` columns produced by the legacy chat splitter. */
export type ChatCoreSplitRow = {
  id: string;
  character_id: string;
  position: number;
  name: string;
  note: string;
  sd_data?: string | null;
  supa_memory_data?: string | null;
  last_memory?: string | null;
  is_streaming?: boolean | null;
  streaming_optimization_mode?: StreamingDisplayOptimizationMode | null;
  bound_persona_id?: string | null;
  first_message_index?: number | null;
  folder_id?: string | null;
  last_message_time?: number | null;
};

/** One split lore row owned by a chat. */
export type ChatLoreSplitRow = { chat_id: string } & LoreRowFields;

/** Rows produced by `splitChat`. */
export type ChatSplitResult = {
  core: ChatCoreSplitRow;
  attributes: AttributeRow[];
  suggestions: ChatSuggestionRow[];
  modules: ChatModuleRow[];
  scriptState: ChatScriptStateRow[];
  bookmarks: ChatBookmarkRow[];
  memory: ChatMemoryRow[];
  lore: ChatLoreSplitRow[];
};

const CONSUMED_KEYS = [
  ...Object.keys(CHAT_SCALARS),
  "suggestMessages",
  "modules",
  "scriptstate",
  "bookmarks",
  "bookmarkNames",
  "localLore",
  "hypaV2Data",
  "hypaV3Data",
];

const bookmarkLabelsSchema = z.record(z.string(), z.string());

function streamingMode(
  value: unknown,
): StreamingDisplayOptimizationMode | null {
  if (value === null || value === undefined) return null;
  if (value === "off") return "off";
  if (value === "balanced") return "balanced";
  if (value === "strong") return "strong";
  throw new Error(
    `Unsupported streaming optimization mode: ${String(value)}`,
  );
}

function chatCoreRow(row: object, parsed: RawChatSource): ChatCoreSplitRow {
  return {
    id: requireText(row, "id"),
    character_id: requireText(row, "characterId"),
    position: requireNumber(row, "position"),
    name: coreText(parsed.name),
    note: coreText(parsed.note),
    sd_data: nullableText(parsed.sdData),
    supa_memory_data: nullableText(parsed.supaMemoryData),
    last_memory: nullableText(parsed.lastMemory),
    is_streaming: nullableBoolean(parsed.isStreaming),
    streaming_optimization_mode: streamingMode(
      parsed.activeStreamingDisplayOptimizationMode,
    ),
    bound_persona_id: nullableText(parsed.bindedPersona),
    first_message_index: nullableNumber(parsed.fmIndex),
    folder_id: nullableText(parsed.folderId),
    last_message_time: nullableNumber(parsed.lastDate),
  };
}

function normalizedBookmark(
  bookmark: unknown,
  labels: ReadonlyMap<string, string>,
): ChatBookmark[] {
  if (typeof bookmark === "string") {
    return [{ messageId: bookmark, name: labels.get(bookmark) }];
  }
  const parsed = rawBookmarkSchema.safeParse(bookmark);
  if (!parsed.success) return [];
  const name = typeof parsed.data.name === "string" ? parsed.data.name : undefined;
  return [{ messageId: parsed.data.messageId, name }];
}

/** Chat bookmarks were a message id list plus a name map before ChatBookmark. */
function legacyChatBookmarks(bookmarks: unknown, names: unknown): ChatBookmark[] {
  if (!Array.isArray(bookmarks)) return [];
  const parsedLabels = bookmarkLabelsSchema.safeParse(names ?? {});
  if (!parsedLabels.success) {
    throw new Error("Invalid chat bookmark labels");
  }
  const labels = new Map(Object.entries(parsedLabels.data));
  return bookmarks.flatMap((bookmark: unknown) =>
    normalizedBookmark(bookmark, labels),
  );
}

function scriptStateRow(
  chatId: string,
  key: string,
  value: unknown,
): ChatScriptStateRow {
  const base = { chat_id: chatId, key };
  if (value === null) {
    return { ...base, value_type: "null", text_value: null, number_value: null, boolean_value: null };
  }
  if (typeof value === "string") {
    return { ...base, value_type: "text", text_value: value, number_value: null, boolean_value: null };
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return { ...base, value_type: "number", text_value: null, number_value: value, boolean_value: null };
  }
  if (typeof value === "boolean") {
    return { ...base, value_type: "boolean", text_value: null, number_value: null, boolean_value: value };
  }
  throw new Error(
    `Unsupported scriptstate value for key "${key}": ${typeof value}`,
  );
}

function scriptStateRows(chatId: string, raw: unknown): ChatScriptStateRow[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  if (containsNul(raw)) throw new Error("includes \\0.");
  const rows: ChatScriptStateRow[] = [];
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    rows.push(scriptStateRow(chatId, key, value));
  }
  return rows;
}

function memoryRows(
  chatId: string,
  source: object,
  parsed: RawChatSource,
): ChatMemoryRow[] {
  const rows: ChatMemoryRow[] = [];
  if (Object.hasOwn(source, "hypaV2Data")) {
    rows.push({
      chat_id: chatId,
      memory_type: "hypa-v2",
      payload: hypaV2DataSchema.parse(parsed.hypaV2Data),
    });
  }
  if (Object.hasOwn(source, "hypaV3Data")) {
    rows.push({
      chat_id: chatId,
      memory_type: "hypa-v3",
      payload: hypaV3DataSchema.parse(parsed.hypaV3Data),
    });
  }
  return rows;
}

/** Splits one chat document into its relational rows. */
const RAW_CHAT_KEYS: ReadonlySet<string> = new Set(
  Object.keys(rawChatSourceSchema.shape),
);

function pickChatFields(source: object): object {
  const entries: Array<[string, unknown]> = [];
  for (const [key, value] of Object.entries(source)) {
    if (RAW_CHAT_KEYS.has(key)) entries.push([key, value]);
  }
  return Object.fromEntries(entries);
}

export function splitChat(row: ChatSplitInput): ChatSplitResult {
  const source = splitSource(row.data);
  const parsed = rawChatSourceSchema.parse(pickChatFields(source));
  const consumed = new Set<string>(CONSUMED_KEYS);
  const bookmarks = legacyChatBookmarks(parsed.bookmarks, parsed.bookmarkNames);
  const bookmarkRows = bookmarks.map((bookmark, position): ChatBookmarkRow => ({
    chat_id: row.id,
    position,
    message_id: bookmark.messageId,
    name: bookmark.name ?? null,
  }));
  return {
    core: chatCoreRow(row, parsed),
    attributes: remainingAttributeRows(source, consumed),
    suggestions: stringRows(relationalList(source, "suggestMessages"), (content, position) => ({
      chat_id: row.id,
      position,
      content,
    })),
    modules: stringRows(relationalList(source, "modules"), (moduleId, position) => ({
      chat_id: row.id,
      position,
      module_id: moduleId,
    })),
    scriptState: scriptStateRows(row.id, parsed.scriptstate),
    bookmarks: bookmarkRows,
    memory: memoryRows(row.id, source, parsed),
    lore: splitLore({ chat_id: row.id }, parsed.localLore ?? []),
  };
}
