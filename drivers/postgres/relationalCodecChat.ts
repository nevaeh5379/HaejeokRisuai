// Legacy chat splitter: flattens a chat document into `chat.*` rows.

import type { ChatBookmark } from "../../shared/protocol/domain/chat.ts";
import type { StreamingDisplayOptimizationMode } from "../../shared/protocol/domain/database.ts";
import type {
  AttributeRow,
  ChatBookmarkRow,
  ChatMemoryRow,
  ChatModuleRow,
  ChatScriptStateRow,
  ChatSuggestionRow,
} from "../common/relationalRows.ts";
import { asUnknownArray } from "../common/relationalRows.ts";
import type { JsonValue } from "../../shared/protocol/json.ts";
import { objectProperty } from "../../shared/protocol/objectProperty.ts";
import { parseJsonObject } from "../../shared/protocol/jsonValue.ts";
import type { JsonObject } from "../../shared/protocol/json.ts";
import { splitLore, type LoreRowFields } from "./relationalCodecLore.ts";
import { CHAT_SCALARS, type ChatSplitInput } from "./relationalCodecFields.ts";
import {
  containsNul,
  coreText,
  jsonColumn,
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

const MEMORY_PROPERTIES = [
  ["hypaV2Data", "hypa-v2"],
  ["hypaV3Data", "hypa-v3"],
] as const;

function columnText(source: object, key: string): string | null {
  return nullableText(objectProperty(source, key));
}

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

function chatCoreRow(row: object, source: object): ChatCoreSplitRow {
  return {
    id: requireText(row, "id"),
    character_id: requireText(row, "characterId"),
    position: requireNumber(row, "position"),
    name: coreText(objectProperty(source, "name")),
    note: coreText(objectProperty(source, "note")),
    sd_data: columnText(source, "sdData"),
    supa_memory_data: columnText(source, "supaMemoryData"),
    last_memory: columnText(source, "lastMemory"),
    is_streaming: nullableBoolean(objectProperty(source, "isStreaming")),
    streaming_optimization_mode: streamingMode(
      objectProperty(source, "activeStreamingDisplayOptimizationMode"),
    ),
    bound_persona_id: columnText(source, "bindedPersona"),
    first_message_index: nullableNumber(objectProperty(source, "fmIndex")),
    folder_id: columnText(source, "folderId"),
    last_message_time: nullableNumber(objectProperty(source, "lastDate")),
  };
}

function bookmarkLabel(labels: JsonObject, id: string): string | undefined {
  const label = labels[id];
  return typeof label === "string" ? label : undefined;
}

function normalizedBookmark(
  bookmark: JsonValue,
  labels: JsonObject,
): ChatBookmark[] {
  if (typeof bookmark === "string") {
    return [{ messageId: bookmark, name: bookmarkLabel(labels, bookmark) }];
  }
  if (!bookmark || typeof bookmark !== "object") return [];
  const messageId = objectProperty(bookmark, "messageId");
  if (typeof messageId !== "string") return [];
  return [{ messageId, name: objectTextOrUndefined(bookmark, "name") }];
}

function objectTextOrUndefined(source: object, key: string): string | undefined {
  const value = objectProperty(source, key);
  if (typeof value === "string") return value;
  return undefined;
}

/** Chat bookmarks were a message id list plus a name map before ChatBookmark. */
function legacyChatBookmarks(bookmarks: unknown, names: unknown): ChatBookmark[] {
  const list = asUnknownArray(bookmarks);
  if (!list) return [];
  const labels: JsonObject = parseJsonObject(names) ?? {};
  return list.flatMap((bookmark) => normalizedBookmark(bookmark, labels));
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

function scriptStateRows(chatId: string, source: object): ChatScriptStateRow[] {
  const raw = objectProperty(source, "scriptstate");
  if (!raw || typeof raw !== "object") return [];
  if (containsNul(raw)) throw new Error("includes \\0.");
  const rows: ChatScriptStateRow[] = [];
  for (const key of Object.keys(raw)) {
    const value = objectProperty(raw, key);
    if (value === undefined) continue;
    rows.push(scriptStateRow(chatId, key, value));
  }
  return rows;
}

function memoryRows(chatId: string, source: object): ChatMemoryRow[] {
  const rows: ChatMemoryRow[] = [];
  for (const [property, memoryType] of MEMORY_PROPERTIES) {
    if (Object.hasOwn(source, property)) {
      rows.push({
        chat_id: chatId,
        memory_type: memoryType,
        payload: jsonColumn(objectProperty(source, property)),
      });
    }
  }
  return rows;
}

/** Splits one chat document into its relational rows. */
export function splitChat(row: ChatSplitInput): ChatSplitResult {
  const source = splitSource(row.data);
  const consumed = new Set<string>(CONSUMED_KEYS);
  const bookmarks = legacyChatBookmarks(
    objectProperty(source, "bookmarks"),
    objectProperty(source, "bookmarkNames"),
  );
  const bookmarkRows = bookmarks.map((bookmark, position): ChatBookmarkRow => ({
    chat_id: row.id,
    position,
    message_id: bookmark.messageId,
    name: bookmark.name ?? null,
  }));
  return {
    core: chatCoreRow(row, source),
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
    scriptState: scriptStateRows(row.id, source),
    bookmarks: bookmarkRows,
    memory: memoryRows(row.id, source),
    lore: splitLore({ chat_id: row.id }, relationalList(source, "localLore")),
  };
}