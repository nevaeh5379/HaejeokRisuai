// Legacy chat splitter: flattens a chat document into `chat.*` rows.
// 레거시 채팅 분해기: 채팅 문서를 `chat.*` 행으로 평탄화한다.

import type { ChatBookmark } from "../../../shared/protocol/domain/chat.ts";
import type { ChatFields } from "../../../shared/protocol/domain/chat.ts";
import type { StreamingDisplayOptimizationMode } from "../../../shared/protocol/domain/database.ts";
import type {
  ChatAttributeValueRow,
  ChatBookmarkRow,
  ChatMemoryRow,
  ChatModuleRow,
  ChatScriptStateRow,
  ChatSuggestionRow,
} from "../relationalRows.ts";
import {
  hypaV2DataSchema,
  hypaV3DataSchema,
} from "../domainSchemas.ts";
import { splitLore, type LoreRowFields } from "./relationalCodecLore.ts";
import type { ChatSplitInput } from "./relationalCodecFields.ts";
import {
  containsNul,
  listOrEmpty,
  orNull,
  textOrEmpty,
} from "./relationalCodecCore.ts";
import { chatAttributeRows } from "./attributeRows.ts";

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
  attributes: ChatAttributeValueRow[];
  suggestions: ChatSuggestionRow[];
  modules: ChatModuleRow[];
  scriptState: ChatScriptStateRow[];
  bookmarks: ChatBookmarkRow[];
  memory: ChatMemoryRow[];
  lore: ChatLoreSplitRow[];
};

/** Builds the core `chat.chats` row from typed chat fields. 타입된 채팅 필드에서 핵심 `chat.chats` 행을 생성한다. */
function chatCoreRow(row: ChatSplitInput): ChatCoreSplitRow {
  const data = row.data;
  return {
    id: row.id,
    character_id: row.characterId,
    position: row.position,
    name: textOrEmpty(data.name),
    note: textOrEmpty(data.note),
    sd_data: orNull(data.sdData),
    supa_memory_data: orNull(data.supaMemoryData),
    last_memory: orNull(data.lastMemory),
    is_streaming: orNull(data.isStreaming),
    streaming_optimization_mode: orNull(
      data.activeStreamingDisplayOptimizationMode,
    ),
    bound_persona_id: orNull(data.bindedPersona),
    first_message_index: orNull(data.fmIndex),
    folder_id: orNull(data.folderId),
    last_message_time: orNull(data.lastDate),
  };
}

/** Builds bookmark rows in source order. 원본 순서대로 북마크 행을 생성한다. */
function bookmarkRows(row: ChatSplitInput): ChatBookmarkRow[] {
  const bookmarks: readonly ChatBookmark[] = row.data.bookmarks ?? [];
  return bookmarks.map((bookmark, position) => ({
    chat_id: row.id,
    position,
    message_id: bookmark.messageId,
    name: bookmark.name ?? null,
  }));
}

/** Builds one script-state row for a typed scalar value. 타입된 스칼라 값의 스크립트 상태 행 하나를 생성한다. */
function scriptStateRow(
  chatId: string,
  key: string,
  value: string | number | boolean | null,
): ChatScriptStateRow {
  const base = { chat_id: chatId, key };
  if (value === null) {
    return {
      ...base,
      value_type: "null",
      text_value: null,
      number_value: null,
      boolean_value: null,
    };
  }
  if (typeof value === "string") {
    return {
      ...base,
      value_type: "text",
      text_value: value,
      number_value: null,
      boolean_value: null,
    };
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return {
      ...base,
      value_type: "number",
      text_value: null,
      number_value: value,
      boolean_value: null,
    };
  }
  if (typeof value === "boolean") {
    return {
      ...base,
      value_type: "boolean",
      text_value: null,
      number_value: null,
      boolean_value: value,
    };
  }
  throw new Error(`Unsupported scriptstate value for key "${key}"`);
}

/** Flattens the typed scriptstate map into `chat.script_state` rows, rejecting NUL values. 타입된 scriptstate 맵을 `chat.script_state` 행으로 평탄화하고 NUL 값을 거부한다. */
function scriptStateRows(
  chatId: string,
  raw: ChatFields["scriptstate"] | undefined,
): ChatScriptStateRow[] {
  if (raw === undefined) return [];
  if (containsNul(raw)) throw new Error("includes \\0.");
  const rows: ChatScriptStateRow[] = [];
  for (const [key, value] of Object.entries(raw)) {
    rows.push(scriptStateRow(chatId, key, value));
  }
  return rows;
}

/** Builds memory rows for the defined typed memory payloads. 정의된 타입 메모리 페이로드의 메모리 행을 생성한다. */
function memoryRows(row: ChatSplitInput): ChatMemoryRow[] {
  const data = row.data;
  const rows: ChatMemoryRow[] = [];
  if (data.hypaV2Data !== undefined) {
    rows.push({
      chat_id: row.id,
      memory_type: "hypa-v2",
      payload: hypaV2DataSchema.parse(data.hypaV2Data),
    });
  }
  if (data.hypaV3Data !== undefined) {
    rows.push({
      chat_id: row.id,
      memory_type: "hypa-v3",
      payload: hypaV3DataSchema.parse(data.hypaV3Data),
    });
  }
  return rows;
}

/** Splits one chat document into its relational rows. 채팅 문서 하나를 관계형 행으로 분해한다. */
export function splitChat(row: ChatSplitInput): ChatSplitResult {
  const data = row.data;
  return {
    core: chatCoreRow(row),
    attributes: chatAttributeRows(data),
    suggestions: listOrEmpty(data.suggestMessages).map((content, position) => ({
      chat_id: row.id,
      position,
      content,
    })),
    modules: listOrEmpty(data.modules).map((moduleId, position) => ({
      chat_id: row.id,
      position,
      module_id: moduleId,
    })),
    scriptState: scriptStateRows(row.id, data.scriptstate),
    bookmarks: bookmarkRows(row),
    memory: memoryRows(row),
    lore: splitLore({ chat_id: row.id }, listOrEmpty(data.localLore)),
  };
}
