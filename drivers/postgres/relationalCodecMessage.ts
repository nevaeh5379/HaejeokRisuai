// Legacy message splitter/rebuilder: flattens one message document into
// `chat.messages` rows and reassembles a message from its relation rows.

import { z } from "zod";
import {
  rawMessageSourceSchema,
  rawPromptInfoSchema,
  type RawMessageSource,
} from "../common/relationalCodecSchemas.ts";
import type {
  AttributeRow,
  MessageCoreRow,
  MessageGenerationRow,
  MessagePromptSplit,
  MessagePromptToggleRow,
  MessageSplit,
} from "../common/relationalRows.ts";
import {
  storedMessageRelatedSchema,
  type StoredGenerationRow,
  type StoredMessageRelated,
  type StoredPromptInfoRow,
  type StoredPromptItemRow,
  type StoredPromptToggleRow,
} from "../common/messageRelationSchemas.ts";
import { openAIChatSchema } from "../common/domainSchemas.ts";
import type {
  Message,
  MessageGenerationInfo,
  MessagePresetInfo,
} from "../../shared/protocol/domain/legacy/chat.ts";
import type { Illustration } from "../../shared/protocol/src/illustration.ts";
import { encodeJsonValue } from "./jsonCodec.ts";
import {
  applyAttributes,
  containsNul,
  decodeJson,
  itemField,
  itemText,
  itemTextOrNull,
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

const RAW_MESSAGE_KEYS: ReadonlySet<string> = new Set(
  Object.keys(rawMessageSourceSchema.shape),
);

function pickMessageFields(source: object): object {
  const entries: Array<[string, unknown]> = [];
  for (const [key, value] of Object.entries(source)) {
    if (RAW_MESSAGE_KEYS.has(key)) entries.push([key, value]);
  }
  return Object.fromEntries(entries);
}

const storedMessageRowSchema = z.strictObject({
  id: z.string(),
  chat_id: z.string().optional(),
  position: z.number().optional(),
  depth: z.number().optional(),
  role: z.enum(["user", "char"]),
  content_binary: z
    .union([z.instanceof(Uint8Array), z.string()])
    .nullable()
    .optional(),
  content_text: z.string().nullable().optional(),
  saying_character_id: z.string().nullable().optional(),
  sent_time: z.union([z.number(), z.string()]).nullable().optional(),
  sender_name: z.string().nullable().optional(),
  other_user: z.union([z.boolean(), z.number()]).nullable().optional(),
  disabled_scope: z.union([z.string(), z.boolean()]).nullable().optional(),
  is_comment: z.union([z.boolean(), z.number()]).nullable().optional(),
  updated_at: z.union([z.string(), z.date()]).nullable().optional(),
  parent_message_id: z.string().nullable().optional(),
  origin_branch_id: z.string().nullable().optional(),
  original_message_id: z.string().nullable().optional(),
  archive_id: z.string().optional(),
  chat_position: z.number().optional(),
});

type StoredMessageRow = z.infer<typeof storedMessageRowSchema>;

type RebuiltPromptInfo = Omit<MessagePresetInfo, "promptToggles"> & {
  promptToggles?: { key: string; value: string | null }[];
};
type RebuiltMessage = Omit<Message, "promptInfo"> & {
  chatId: string;
  illustrations: Illustration[];
  promptInfo?: RebuiltPromptInfo;
};
type LegacyStageTiming = NonNullable<MessageGenerationInfo["stageTiming"]>;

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
    attributes.push({ key: property, value: encodeJsonValue(value) });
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
    content_binary: hasNul ? Buffer.from(content, "utf16le") : null,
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
  if (!raw) return null;
  if (containsNul(raw)) {
    attributes.push({
      key: "generationInfo",
      value: encodeJsonValue(raw) ?? null,
    });
    return null;
  }
  const timing = raw.stageTiming;
  return {
    chat_id: requireText(row, "chatId"),
    message_id: requireText(row, "id"),
    model: nullableTextField(raw.model, "model"),
    generation_id: nullableTextField(raw.generationId, "generationId"),
    input_tokens: nullableNumber(raw.inputTokens),
    output_tokens: nullableNumber(raw.outputTokens),
    max_context: nullableNumber(raw.maxContext),
    stage1_time: nullableNumber(timing?.stage1),
    stage2_time: nullableNumber(timing?.stage2),
    stage3_time: nullableNumber(timing?.stage3),
    stage4_time: nullableNumber(timing?.stage4),
  };
}

function toggleRow(
  chatId: string,
  messageId: string,
  item: unknown,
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
    attributes.push({ key: "promptInfo", value: encodeJsonValue(raw) ?? null });
    return null;
  }
  const parsedInfo = rawPromptInfoSchema.safeParse(info);
  if (!parsedInfo.success) return null;
  const promptData = parsedInfo.data;
  const chatId = requireText(row, "chatId");
  const messageId = requireText(row, "id");
  const promptName = itemField(promptData, "promptName");
  return {
    info: {
      chat_id: chatId,
      message_id: messageId,
      prompt_name: nullableTextField(promptName, "promptName"),
    },
    toggles: relatedList(promptData, "promptToggles").map((item, position) =>
      toggleRow(chatId, messageId, item, position),
    ),
    items: relatedList(promptData, "promptText").map((item, position) => ({
      chat_id: chatId,
      message_id: messageId,
      position,
      payload: openAIChatSchema.parse(item),
    })),
  };
}

/** Splits one message document into its relational rows. */
export function splitMessage(row: MessageSplitInput): MessageSplitResult {
  const source = splitSource(row.data);
  const parsed = rawMessageSourceSchema.parse(pickMessageFields(source));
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
    return Buffer.from(binary).toString("utf16le");
  }
  const text = row.content_text;
  return text === null || text === undefined ? "" : text;
}

function applySimpleColumns(message: RebuiltMessage, row: StoredMessageRow): void {
  if (row.saying_character_id != null) {
    message.saying = row.saying_character_id;
  }
  if (row.sent_time != null) message.time = Number(row.sent_time);
  if (row.sender_name != null) message.name = row.sender_name;
  if (row.other_user != null) message.otherUser = Boolean(row.other_user);
  if (row.is_comment != null) message.isComment = Boolean(row.is_comment);
}

function applyDisabledScope(message: RebuiltMessage, row: StoredMessageRow): void {
  const scope = row.disabled_scope;
  if (scope === null || scope === undefined) return;
  if (scope === "false") {
    message.disabled = false;
  } else if (scope === "true") {
    message.disabled = true;
  } else {
    message.disabled = "allBefore";
  }
}

function generationSummary(
  generation: StoredGenerationRow,
): MessageGenerationInfo {
  const info: MessageGenerationInfo = {};
  if (generation.model != null) info.model = generation.model;
  if (generation.generation_id != null) {
    info.generationId = generation.generation_id;
  }
  if (generation.input_tokens != null) {
    info.inputTokens = generation.input_tokens;
  }
  if (generation.output_tokens != null) {
    info.outputTokens = generation.output_tokens;
  }
  if (generation.max_context != null) {
    info.maxContext = generation.max_context;
  }
  return info;
}

function generationTiming(
  generation: StoredGenerationRow,
): LegacyStageTiming | undefined {
  const timing: LegacyStageTiming = {};
  if (generation.stage1_time != null) timing.stage1 = generation.stage1_time;
  if (generation.stage2_time != null) timing.stage2 = generation.stage2_time;
  if (generation.stage3_time != null) timing.stage3 = generation.stage3_time;
  if (generation.stage4_time != null) timing.stage4 = generation.stage4_time;
  return Object.keys(timing).length ? timing : undefined;
}

function applyGenerationInfo(
  message: RebuiltMessage,
  generation: StoredGenerationRow | null | undefined,
): void {
  if (!generation) return;
  const info = generationSummary(generation);
  const timing = generationTiming(generation);
  if (timing) info.stageTiming = timing;
  message.generationInfo = info;
}

function applyPromptInfo(
  message: RebuiltMessage,
  promptInfo: StoredPromptInfoRow | null | undefined,
  promptToggles: readonly StoredPromptToggleRow[] | undefined,
  promptItems: readonly StoredPromptItemRow[] | undefined,
): void {
  if (!promptInfo) return;
  const prompt: RebuiltPromptInfo = {};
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
      openAIChatSchema.parse(decodeJson(item.payload)),
    );
  }
  message.promptInfo = prompt;
}

/** Reassembles one message from its core row and relation rows. */
export function rebuildMessage(
  row: object,
  related: StoredMessageRelated = {},
): RebuiltMessage {
  const parsedRow = storedMessageRowSchema.parse(row);
  const parsedRelated = storedMessageRelatedSchema.parse(related);
  const message: RebuiltMessage = {
    chatId: parsedRow.id,
    illustrations: [],
    role: parsedRow.role,
    data: messageContent(parsedRow),
    saying: "",
    time: 0,
    generationInfo: {},
    promptInfo: {},
    name: "",
    otherUser: false,
    disabled: false,
    isComment: false,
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
  const result = applyAttributes(message, parsedRelated.attributes);
  result.chatId = parsedRow.id;
  return result;
}
