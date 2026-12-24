// Legacy message splitter/rebuilder: flattens one message document into
// `chat.messages` rows and reassembles a message from its relation rows.

import { z } from "zod";
import type {
  AttributeRow,
  MessageCoreRow,
  MessageGenerationRow,
  MessagePromptSplit,
  MessagePromptToggleRow,
  MessageSplit,
} from "../../common/relationalRows.ts";
import type { JsonObject, JsonValue } from "../../../shared/protocol/json.ts";
import { jsonValueSchema } from "../../common/domainSchemas.ts";
import {
  decodeUtf16LeBytes,
  encodeUtf16LeBytes,
} from "../kysely/binaryEncoding.ts";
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
export type MessageCoreSplitRow = Omit<
  MessageCoreRow,
  "disabled_scope" | "content_binary"
> & {
  content_binary: Uint8Array | null;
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

const rawMessageSourceSchema = z.looseObject({
  role: z.unknown().optional(),
  data: z.unknown().optional(),
  saying: z.unknown().optional(),
  time: z.unknown().optional(),
  name: z.unknown().optional(),
  otherUser: z.unknown().optional(),
  disabled: z.unknown().optional(),
  isComment: z.unknown().optional(),
  generationInfo: z.unknown().optional(),
  promptInfo: z.unknown().optional(),
});

type RawMessageSource = z.infer<typeof rawMessageSourceSchema>;

const rawStageTimingSchema = z.looseObject({
  stage1: z.unknown().optional(),
  stage2: z.unknown().optional(),
  stage3: z.unknown().optional(),
  stage4: z.unknown().optional(),
});

const rawGenerationInfoSchema = z.looseObject({
  model: z.unknown().optional(),
  generationId: z.unknown().optional(),
  inputTokens: z.unknown().optional(),
  outputTokens: z.unknown().optional(),
  maxContext: z.unknown().optional(),
  stageTiming: z.unknown().optional(),
});

const storedMessageRowSchema = z.looseObject({
  id: z.unknown().optional(),
  role: z.unknown().optional(),
  content_binary: z.unknown().optional(),
  content_text: z.unknown().optional(),
  saying_character_id: z.unknown().optional(),
  sent_time: z.unknown().optional(),
  sender_name: z.unknown().optional(),
  other_user: z.unknown().optional(),
  disabled_scope: z.unknown().optional(),
  is_comment: z.unknown().optional(),
});

type StoredMessageRow = z.infer<typeof storedMessageRowSchema>;

const storedGenerationSchema = z.looseObject({
  model: z.string().nullable().optional(),
  generation_id: z.string().nullable().optional(),
  input_tokens: z.number().nullable().optional(),
  output_tokens: z.number().nullable().optional(),
  max_context: z.number().nullable().optional(),
  stage1_time: z.number().nullable().optional(),
  stage2_time: z.number().nullable().optional(),
  stage3_time: z.number().nullable().optional(),
  stage4_time: z.number().nullable().optional(),
});

type StoredGenerationRow = z.infer<typeof storedGenerationSchema>;

const storedPromptInfoSchema = z.looseObject({
  prompt_name: z.string().nullable().optional(),
});

type StoredPromptInfoRow = z.infer<typeof storedPromptInfoSchema>;

const storedPromptToggleSchema = z.looseObject({
  toggle_key: z.string(),
  toggle_value: z.string().nullable().optional(),
});

type StoredPromptToggleRow = z.infer<typeof storedPromptToggleSchema>;

const storedPromptItemSchema = z.looseObject({
  payload: jsonValueSchema,
});

type StoredPromptItemRow = z.infer<typeof storedPromptItemSchema>;

const storedMessageAttributeSchema = z.looseObject({
  key: z.string(),
  value: jsonValueSchema,
});

/**
 * Zod schema validating related rows passed to `rebuildMessage`.
 * `rebuildMessage`에 전달되는 관계 행 묶음을 검증하는 Zod 스키마.
 */
export const storedMessageRelatedSchema = z.looseObject({
  attributes: z.array(storedMessageAttributeSchema).optional(),
  generation: storedGenerationSchema.nullable().optional(),
  promptInfo: storedPromptInfoSchema.nullable().optional(),
  promptToggles: z.array(storedPromptToggleSchema).optional(),
  promptItems: z.array(storedPromptItemSchema).optional(),
});

/**
 * Related rows supplied to `rebuildMessage`.
 * `rebuildMessage`에 전달되는 메시지 관계 행 묶음.
 */
export type StoredMessageRelated = z.infer<typeof storedMessageRelatedSchema>;

/**
 * Validates a nullable text column value, throwing when non-string.
 * nullable 텍스트 컬럼 값을 검증하며 문자열이 아니면 예외를 던진다.
 */
function nullableTextField(value: unknown, key: string): string | null {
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

function messageContentText(value: unknown): string {
  if (typeof value === "string") return value;
  return String(value ?? "");
}

function safeText(
  value: unknown,
  property: string,
  attributes: AttributeRow[],
  consumed: Set<string>,
): string | null {
  consumed.add(property);
  if (typeof value === "string" && value.includes("\0")) {
    attributes.push({ key: property, value: jsonColumn(value) });
    return null;
  }
  return nullableTextField(value, property);
}

function messageCoreRow(
  row: object,
  source: RawMessageSource,
  attributes: AttributeRow[],
  consumed: Set<string>,
): MessageCoreSplitRow {
  const content = messageContentText(source.data);
  const hasNul = content.includes("\0");
  return {
    chat_id: requireText(row, "chatId"),
    id: requireText(row, "id"),
    position: requireNumber(row, "position"),
    role: source.role === "char" ? "char" : "user",
    content_text: hasNul ? null : content,
    content_binary: hasNul ? encodeUtf16LeBytes(content) : null,
    saying_character_id: safeText(source.saying, "saying", attributes, consumed),
    sent_time: nullableNumber(source.time),
    sender_name: safeText(source.name, "name", attributes, consumed),
    other_user: nullableBoolean(source.otherUser),
    disabled_scope: disabledScope(source.disabled),
    is_comment: nullableBoolean(source.isComment),
  };
}

function generationRow(
  row: object,
  source: RawMessageSource,
  attributes: AttributeRow[],
  consumed: Set<string>,
): MessageGenerationRow | null {
  const raw = source.generationInfo;
  consumed.add("generationInfo");
  const generation = containsNul(raw) ? null : raw;
  if (raw && generation === null) {
    attributes.push({ key: "generationInfo", value: jsonColumn(raw) });
    return null;
  }
  const parsed = rawGenerationInfoSchema.safeParse(generation);
  if (!parsed.success) return null;
  const info = parsed.data;
  const timingParsed = rawStageTimingSchema.safeParse(info.stageTiming);
  const timing = timingParsed.success ? timingParsed.data : null;
  return {
    chat_id: requireText(row, "chatId"),
    message_id: requireText(row, "id"),
    model: nullableTextField(info.model, "model"),
    generation_id: nullableTextField(info.generationId, "generationId"),
    input_tokens: nullableNumber(info.inputTokens),
    output_tokens: nullableNumber(info.outputTokens),
    max_context: nullableNumber(info.maxContext),
    stage1_time: timing ? nullableNumber(timing.stage1) : null,
    stage2_time: timing ? nullableNumber(timing.stage2) : null,
    stage3_time: timing ? nullableNumber(timing.stage3) : null,
    stage4_time: timing ? nullableNumber(timing.stage4) : null,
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
  source: RawMessageSource,
  attributes: AttributeRow[],
  consumed: Set<string>,
): MessagePromptSplit | null {
  const raw = source.promptInfo;
  consumed.add("promptInfo");
  const info = containsNul(raw) ? null : raw;
  if (raw && info === null) {
    attributes.push({ key: "promptInfo", value: jsonColumn(raw) });
    return null;
  }
  if (!info || typeof info !== "object") return null;
  const chatId = requireText(row, "chatId");
  const messageId = requireText(row, "id");
  const promptName = itemField(info, "promptName");
  return {
    info: {
      chat_id: chatId,
      message_id: messageId,
      prompt_name: nullableTextField(promptName, "promptName"),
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
  const parsed = rawMessageSourceSchema.parse(source);
  const attributes: AttributeRow[] = [];
  const consumed = new Set<string>();
  const core = messageCoreRow(row, parsed, attributes, consumed);
  const generation = generationRow(row, parsed, attributes, consumed);
  const prompt = promptSplit(row, parsed, attributes, consumed);
  markConsumed(consumed, CONSUMED_KEYS);
  return {
    core,
    attributes: [...attributes, ...remainingAttributeRows(source, consumed)],
    generation,
    prompt,
  };
}

// ---------------------------------------------------------------- rebuild

function messageContent(row: StoredMessageRow): string {
  const binary = row.content_binary;
  if (binary instanceof Uint8Array) {
    return decodeUtf16LeBytes(binary);
  }
  const text = row.content_text;
  return text === null || text === undefined ? "" : String(text);
}

function applySimpleColumns(message: JsonObject, row: StoredMessageRow): void {
  if (row.saying_character_id !== null) {
    message.saying = jsonValue(row.saying_character_id);
  }
  if (row.sent_time !== null) message.time = Number(row.sent_time);
  if (row.sender_name !== null) message.name = jsonValue(row.sender_name);
  if (row.other_user !== null) message.otherUser = jsonValue(row.other_user);
  if (row.is_comment !== null) message.isComment = jsonValue(row.is_comment);
}

function applyDisabledScope(message: JsonObject, row: StoredMessageRow): void {
  const scope = row.disabled_scope;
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

function applyGenerationInfo(
  message: JsonObject,
  generation: StoredGenerationRow | null | undefined,
): void {
  if (!generation) return;
  const info: JsonObject = {};
  for (const [column, property] of GENERATION_COLUMNS) {
    const value = generation[column];
    if (value !== null && value !== undefined) info[property] = value;
  }
  const timing: JsonObject = {};
  for (const [column, property] of STAGE_COLUMNS) {
    const value = generation[column];
    if (value !== null && value !== undefined) timing[property] = value;
  }
  if (Object.keys(timing).length) info.stageTiming = timing;
  message.generationInfo = info;
}

function applyPromptInfo(
  message: JsonObject,
  promptInfo: StoredPromptInfoRow | null | undefined,
  promptToggles: readonly StoredPromptToggleRow[] | undefined,
  promptItems: readonly StoredPromptItemRow[] | undefined,
): void {
  if (!promptInfo) return;
  const prompt: JsonObject = {};
  if (
    promptInfo.prompt_name !== null &&
    promptInfo.prompt_name !== undefined
  ) {
    prompt.promptName = promptInfo.prompt_name;
  }
  if (promptToggles && promptToggles.length > 0) {
    prompt.promptToggles = promptToggles.map((item) => ({
      key: item.toggle_key,
      value: item.toggle_value ?? null,
    }));
  }
  if (promptItems && promptItems.length > 0) {
    prompt.promptText = promptItems.map((item) =>
      jsonValue(decodeJson(item.payload)),
    );
  }
  message.promptInfo = prompt;
}

/** Reassembles one message from its core row and relation rows. */
export function rebuildMessage(
  row: object,
  related: StoredMessageRelated = {},
): JsonObject {
  const parsedRow = storedMessageRowSchema.parse(row);
  const parsedRelated = storedMessageRelatedSchema.parse(related);
  const message: JsonObject = {
    role: jsonValue(parsedRow.role),
    data: messageContent(parsedRow),
  };
  applySimpleColumns(message, parsedRow);
  applyDisabledScope(message, parsedRow);
  applyGenerationInfo(message, parsedRelated.generation);
  applyPromptInfo(
    message,
    parsedRelated.promptInfo,
    parsedRelated.promptToggles,
    parsedRelated.promptItems,
  );
  applyAttributes(message, parsedRelated.attributes);
  message.chatId = jsonValue(parsedRow.id);
  return message;
}