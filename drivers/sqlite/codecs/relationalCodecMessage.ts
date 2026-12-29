// Legacy message splitter/rebuilder: flattens one message document into
// `chat.messages` rows and reassembles a message from its relation rows.

import { z } from "zod";
import type { Message } from "../../../shared/protocol/domain/database.ts";
import type {
  AttributeRow,
  MessageCoreRow,
  MessageGenerationRow,
  MessagePromptSplit,
  MessagePromptToggleRow,
  MessageSplit,
} from "../../common/relationalRows.ts";
import type { JsonValue } from "../../../shared/protocol/json.ts";
import type { StoredMessageRelated } from "../../common/messageRelationSchemas.ts";
import { rebuildStoredMessage } from "../../common/rebuildMessage.ts";
import {
  decodeUtf16LeBytes,
  encodeUtf16LeBytes,
} from "../kysely/binaryEncoding.ts";
import {
  containsNul,
  decodeJson,
  itemField,
  itemText,
  itemTextOrNull,
  jsonColumn,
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
  "id",
  "chatId",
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

/** Reassembles one message from its core row and relation rows. */
export function rebuildMessage(
  row: object,
  related: StoredMessageRelated = {},
): Message {
  return rebuildStoredMessage(row, related, {
    decodeBinary: decodeUtf16LeBytes,
    decodeJson,
  });
}