// Legacy message splitter/rebuilder: flattens one message document into
// `chat.messages` rows and reassembles a message from its relation rows.

import type {
  AttributeRow,
  MessageCoreRow,
  MessageGenerationRow,
  MessagePromptSplit,
  MessagePromptToggleRow,
  MessageSplit,
} from "../common/relationalRows.ts";
import type { JsonObject, JsonValue } from "../../shared/protocol/json.ts";
import { objectProperty } from "../../shared/protocol/objectProperty.ts";
import {
  applyAttributes,
  containsNul,
  decodeJson,
  itemField,
  itemText,
  itemTextOrNull,
  jsonColumn,
  jsonValue,
  nullableBoolean,
  nullableNumber,
  relatedList,
  remainingAttributeRows,
  markConsumed,
  requireNumber,
  requireText,
  splitSource,
} from "./relationalCodecCore.ts";
import type { MessageSplitInput } from "./relationalCodecFields.ts";

/** Stored `disabled` scope column values. */
type DisabledScope = "false" | "true" | "allBefore";

/** Core `chat.messages` columns produced by the legacy message splitter. */
export type MessageCoreSplitRow = Omit<MessageCoreRow, "disabled_scope"> & {
  disabled_scope: DisabledScope | null;
};

/** Rows produced by `splitMessage`. */
export type MessageSplitResult = Omit<MessageSplit, "core"> & {
  core: MessageCoreSplitRow;
};

const CONSUMED_KEYS = [
  "role",
  "data",
  "saying",
  "time",
  "name",
  "otherUser",
  "disabled",
  "isComment",
  "generationInfo",
  "promptInfo",
];

function columnText(source: object, key: string): string | null {
  const value = objectProperty(source, key);
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  throw new Error(`Expected text field "${key}"`);
}

function disabledScope(value: unknown): DisabledScope | null {
  if (value === undefined) return null;
  if (value === false) return "false";
  if (value === true) return "true";
  if (value === "allBefore") return "allBefore";
  throw new Error(`Unsupported message disabled scope: ${String(value)}`);
}

function messageContentText(source: object): string {
  const value = objectProperty(source, "data");
  if (typeof value === "string") return value;
  return String(value ?? "");
}

function safeText(
  source: object,
  property: string,
  attributes: AttributeRow[],
  consumed: Set<string>,
): string | null {
  const value = objectProperty(source, property);
  consumed.add(property);
  if (typeof value === "string" && value.includes("\0")) {
    attributes.push({ key: property, value: jsonColumn(value) });
    return null;
  }
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  throw new Error(`Expected text field "${property}"`);
}

function messageCoreRow(
  row: object,
  source: object,
  attributes: AttributeRow[],
  consumed: Set<string>,
): MessageCoreSplitRow {
  const content = messageContentText(source);
  const hasNul = content.includes("\0");
  return {
    chat_id: requireText(row, "chatId"),
    id: requireText(row, "id"),
    position: requireNumber(row, "position"),
    role: objectProperty(source, "role") === "char" ? "char" : "user",
    content_text: hasNul ? null : content,
    content_binary: hasNul ? Buffer.from(content, "utf16le") : null,
    saying_character_id: safeText(source, "saying", attributes, consumed),
    sent_time: nullableNumber(objectProperty(source, "time")),
    sender_name: safeText(source, "name", attributes, consumed),
    other_user: nullableBoolean(objectProperty(source, "otherUser")),
    disabled_scope: disabledScope(objectProperty(source, "disabled")),
    is_comment: nullableBoolean(objectProperty(source, "isComment")),
  };
}

function stageTime(generation: object, stage: string): number | null {
  const timing = objectProperty(generation, "stageTiming");
  if (!timing || typeof timing !== "object") return null;
  return nullableNumber(objectProperty(timing, stage));
}

function generationRow(
  row: object,
  source: object,
  attributes: AttributeRow[],
  consumed: Set<string>,
): MessageGenerationRow | null {
  const raw = objectProperty(source, "generationInfo");
  consumed.add("generationInfo");
  const generation = containsNul(raw) ? null : raw;
  if (raw && generation === null) {
    attributes.push({ key: "generationInfo", value: jsonColumn(raw) });
    return null;
  }
  if (!generation || typeof generation !== "object") return null;
  return {
    chat_id: requireText(row, "chatId"),
    message_id: requireText(row, "id"),
    model: columnText(generation, "model"),
    generation_id: columnText(generation, "generationId"),
    input_tokens: nullableNumber(objectProperty(generation, "inputTokens")),
    output_tokens: nullableNumber(objectProperty(generation, "outputTokens")),
    max_context: nullableNumber(objectProperty(generation, "maxContext")),
    stage1_time: stageTime(generation, "stage1"),
    stage2_time: stageTime(generation, "stage2"),
    stage3_time: stageTime(generation, "stage3"),
    stage4_time: stageTime(generation, "stage4"),
  };
}

function toggleRow(
  chatId: string,
  messageId: string,
  item: JsonValue,
  position: number,
): MessagePromptToggleRow {
  return {
    chat_id: chatId,
    message_id: messageId,
    position,
    toggle_key: itemText(item, "key"),
    toggle_value: itemTextOrNull(item, "value"),
  };
}

function promptSplit(
  row: object,
  source: object,
  attributes: AttributeRow[],
  consumed: Set<string>,
): MessagePromptSplit | null {
  const raw = objectProperty(source, "promptInfo");
  consumed.add("promptInfo");
  const info = containsNul(raw) ? null : raw;
  if (raw && info === null) {
    attributes.push({ key: "promptInfo", value: jsonColumn(raw) });
    return null;
  }
  if (!info || typeof info !== "object") return null;
  const chatId = requireText(row, "chatId");
  const messageId = requireText(row, "id");
  return {
    info: {
      chat_id: chatId,
      message_id: messageId,
      prompt_name: columnText(info, "promptName"),
    },
    toggles: relatedList(info, "promptToggles").map((item, position) =>
      toggleRow(chatId, messageId, item, position),
    ),
    items: relatedList(info, "promptText").map((item, position) => ({
      chat_id: chatId,
      message_id: messageId,
      position,
      payload: jsonColumn(item),
    })),
  };
}

/** Splits one message document into its relational rows. */
export function splitMessage(row: MessageSplitInput): MessageSplitResult {
  const source = splitSource(row.data);
  const attributes: AttributeRow[] = [];
  const consumed = new Set<string>();
  const core = messageCoreRow(row, source, attributes, consumed);
  const generation = generationRow(row, source, attributes, consumed);
  const prompt = promptSplit(row, source, attributes, consumed);
  markConsumed(consumed, CONSUMED_KEYS);
  return {
    core,
    attributes: [...attributes, ...remainingAttributeRows(source, consumed)],
    generation,
    prompt,
  };
}

// ---------------------------------------------------------------- rebuild

function messageContent(row: object): string {
  const binary = objectProperty(row, "content_binary");
  if (binary instanceof Uint8Array) {
    return Buffer.from(binary).toString("utf16le");
  }
  const text = objectProperty(row, "content_text");
  return text === null || text === undefined ? "" : String(text);
}

function applySimpleColumns(message: JsonObject, row: object): void {
  const saying = objectProperty(row, "saying_character_id");
  if (saying !== null) message.saying = jsonValue(saying);
  const sentTime = objectProperty(row, "sent_time");
  if (sentTime !== null) message.time = Number(sentTime);
  const senderName = objectProperty(row, "sender_name");
  if (senderName !== null) message.name = jsonValue(senderName);
  const otherUser = objectProperty(row, "other_user");
  if (otherUser !== null) message.otherUser = jsonValue(otherUser);
  const isComment = objectProperty(row, "is_comment");
  if (isComment !== null) message.isComment = jsonValue(isComment);
}

function applyDisabledScope(message: JsonObject, row: object): void {
  const scope = objectProperty(row, "disabled_scope");
  if (scope === null) return;
  if (scope === "false") {
    message.disabled = false;
  } else if (scope === "true") {
    message.disabled = true;
  } else {
    message.disabled = "allBefore";
  }
}

const GENERATION_COLUMNS = [
  ["model", "model"],
  ["generation_id", "generationId"],
  ["input_tokens", "inputTokens"],
  ["output_tokens", "outputTokens"],
  ["max_context", "maxContext"],
] as const;

const STAGE_COLUMNS = [
  ["stage1_time", "stage1"],
  ["stage2_time", "stage2"],
  ["stage3_time", "stage3"],
  ["stage4_time", "stage4"],
] as const;

function applyGenerationInfo(message: JsonObject, related: object): void {
  const generation = objectProperty(related, "generation");
  if (!generation || typeof generation !== "object") return;
  const info: JsonObject = {};
  for (const [column, property] of GENERATION_COLUMNS) {
    const value = objectProperty(generation, column);
    if (value !== null) info[property] = jsonValue(value);
  }
  const timing: JsonObject = {};
  for (const [column, property] of STAGE_COLUMNS) {
    const value = objectProperty(generation, column);
    if (value !== null) timing[property] = Number(value);
  }
  if (Object.keys(timing).length) info.stageTiming = timing;
  message.generationInfo = info;
}

function applyPromptInfo(message: JsonObject, related: object): void {
  const info = objectProperty(related, "promptInfo");
  if (!info || typeof info !== "object") return;
  const prompt: JsonObject = {};
  const name = objectProperty(info, "prompt_name");
  if (name !== null) prompt.promptName = jsonValue(name);
  const toggles = relatedList(related, "promptToggles");
  if (toggles.length) {
    prompt.promptToggles = toggles.map((item) => ({
      key: itemText(item, "toggle_key"),
      value: itemTextOrNull(item, "toggle_value"),
    }));
  }
  const items = relatedList(related, "promptItems");
  if (items.length) {
    prompt.promptText = items.map((item) =>
      jsonValue(decodeJson(itemField(item, "payload"))),
    );
  }
  message.promptInfo = prompt;
}

/** Reassembles one message from its core row and relation rows. */
export function rebuildMessage(row: object, related: object = {}): JsonObject {
  const message: JsonObject = {
    role: jsonValue(objectProperty(row, "role")),
    data: messageContent(row),
  };
  applySimpleColumns(message, row);
  applyDisabledScope(message, row);
  applyGenerationInfo(message, related);
  applyPromptInfo(message, related);
  applyAttributes(message, relatedList(related, "attributes"));
  message.chatId = jsonValue(objectProperty(row, "id"));
  return message;
}