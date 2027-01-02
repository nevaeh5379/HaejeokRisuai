// Legacy message splitter/rebuilder: flattens one message document into
// `chat.messages` rows and reassembles a message from its relation rows.

import { z } from "zod";
import {
  storedMessageRelatedSchema,
  type StoredGenerationRow,
  type StoredMessageRelated,
  type StoredPromptInfoRow,
  type StoredPromptItemRow,
  type StoredPromptToggleRow,
} from "../messageRelationSchemas.ts";
import { openAIChatSchema } from "../domainSchemas.ts";
import type { ContextTokenBreakdown } from "../../../shared/protocol/domain/databaseRecords.ts";
import type {
  Message,
  MessageGenerationInfo,
  MessagePresetInfo,
} from "../../../shared/protocol/domain/legacy/chat.ts";
import type { MessageFields } from "../../../shared/protocol/domain/message.ts";
import type { Illustration } from "../../../shared/protocol/src/illustration.ts";
import {
  decodeUtf16LeBytes,
  encodeUtf16LeBytes,
} from "../../sqlite/kysely/binaryEncoding.ts";
import type {
  MessageAttributeValueRow,
  MessageCoreRow,
  MessageGenerationRow,
  MessagePromptSplit,
  MessagePromptToggleRow,
  MessageSplit,
} from "../relationalRows.ts";
import { messageAttributeRows } from "./attributeRows.ts";
import { containsNul, orNull } from "./relationalCodecCore.ts";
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
 * Rejects NUL characters in optional message metadata text and returns the stored column value.
 * 선택적 메시지 메타데이터 텍스트의 NUL 문자를 거부하고 저장 컬럼 값을 반환한다.
 */
function metadataText(value: string | undefined): string | null {
  if (value === undefined) return null;
  if (value.includes("\0")) throw new Error("includes \\0.");
  return value;
}

/** Maps the runtime disabled flag to its stored scope column value. 런타임 비활성 플래그를 저장 스코프 컬럼 값으로 매핑한다. */
function disabledScope(
  value: MessageFields["disabled"] | undefined,
): DisabledScope | null {
  if (value === undefined) return null;
  if (value === false) return "false";
  if (value === true) return "true";
  return "allBefore";
}

/** Builds the core `chat.messages` row columns from typed message fields. 타입된 메시지 필드에서 핵심 `chat.messages` 행 컬럼을 생성한다. */
function messageCoreRow(row: MessageSplitInput): MessageCoreSplitRow {
  const data = row.data;
  const content = data.data ?? "";
  const hasNul = content.includes("\0");
  return {
    chat_id: row.chatId,
    id: row.id,
    position: row.position,
    role: data.role === "char" ? "char" : "user",
    content_text: hasNul ? null : content,
    content_binary: hasNul ? encodeUtf16LeBytes(content) : null,
    saying_character_id: metadataText(data.saying),
    sent_time: data.time ?? null,
    sender_name: metadataText(data.name),
    other_user: data.otherUser ?? null,
    disabled_scope: disabledScope(data.disabled),
    is_comment: data.isComment ?? null,
  };
}

/** Builds the optional generation row, rejecting NUL characters in its metadata. 선택적 생성 행을 만들고 메타데이터의 NUL 문자를 거부한다. */
function generationRow(row: MessageSplitInput): MessageGenerationRow | null {
  const raw = row.data.generationInfo;
  if (raw === undefined) return null;
  if (containsNul(raw)) throw new Error("includes \\0.");
  const timing = raw.stageTiming;
  return {
    chat_id: row.chatId,
    message_id: row.id,
    model: orNull(raw.model),
    generation_id: orNull(raw.generationId),
    input_tokens: orNull(raw.inputTokens),
    output_tokens: orNull(raw.outputTokens),
    max_context: orNull(raw.maxContext),
    stage1_time: orNull(timing?.stage1),
    stage2_time: orNull(timing?.stage2),
    stage3_time: orNull(timing?.stage3),
    stage4_time: orNull(timing?.stage4),
  };
}

/** Builds one prompt-toggle row from a typed toggle entry. 타입된 토글 항목에서 프롬프트 토글 행 하나를 생성한다. */
function toggleRow(
  chatId: string,
  messageId: string,
  item: { key: string; value: string },
  position: number,
): MessagePromptToggleRow {
  return {
    chat_id: chatId,
    message_id: messageId,
    position,
    toggle_key: item.key,
    toggle_value: item.value,
  };
}

/** Builds the optional prompt split rows, rejecting NUL characters in the prompt metadata. 선택적 프롬프트 분리 행을 만들고 프롬프트 메타데이터의 NUL 문자를 거부한다. */
function promptSplit(row: MessageSplitInput): MessagePromptSplit | null {
  const raw = row.data.promptInfo;
  if (raw === undefined) return null;
  if (containsNul(raw)) throw new Error("includes \\0.");
  const toggles = raw.promptToggles ?? [];
  const items = raw.promptText ?? [];
  return {
    info: {
      chat_id: row.chatId,
      message_id: row.id,
      prompt_name: raw.promptName ?? null,
    },
    toggles: toggles.map((item, position) =>
      toggleRow(row.chatId, row.id, item, position),
    ),
    items: items.map((item, position) => ({
      chat_id: row.chatId,
      message_id: row.id,
      position,
      payload: openAIChatSchema.parse(item),
    })),
  };
}

/** Splits one message document into its relational rows. 메시지 문서 하나를 관계형 행으로 분해한다. */
export function splitMessage(row: MessageSplitInput): MessageSplitResult {
  const attributes: MessageAttributeValueRow[] = messageAttributeRows(row.data);
  return {
    core: messageCoreRow(row),
    attributes,
    generation: generationRow(row),
    prompt: promptSplit(row),
  };
}

// ---------------------------------------------------------------- rebuild

/** Decodes message content from the binary UTF-16LE column or the text column. 바이너리 UTF-16LE 컬럼 또는 텍스트 컬럼에서 메시지 본문을 디코딩한다. */
function messageContent(row: StoredMessageRow): string {
  const binary = row.content_binary;
  if (binary instanceof Uint8Array) {
    return decodeUtf16LeBytes(binary);
  }
  const text = row.content_text;
  return text === null || text === undefined ? "" : text;
}

/** Applies simple scalar message columns onto the rebuilt message. 단순 스칼라 메시지 컬럼을 재조립 메시지에 적용한다. */
function applySimpleColumns(
  message: RebuiltMessage,
  row: StoredMessageRow,
): void {
  if (row.saying_character_id != null) {
    message.saying = row.saying_character_id;
  }
  if (row.sent_time != null) message.time = Number(row.sent_time);
  if (row.sender_name != null) message.name = row.sender_name;
  if (row.other_user != null) message.otherUser = Boolean(row.other_user);
  if (row.is_comment != null) message.isComment = Boolean(row.is_comment);
}

/** Applies the stored disabled scope onto the rebuilt message. 저장된 비활성 스코프를 재조립 메시지에 적용한다. */
function applyDisabledScope(
  message: RebuiltMessage,
  row: StoredMessageRow,
): void {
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

/** Builds the summary fields of the generation metadata row. 생성 메타데이터 행의 요약 필드를 만든다. */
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

/** Builds the stage timing fields of the generation metadata row. 생성 메타데이터 행의 단계 타이밍 필드를 만든다. */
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

/** Applies generation metadata rows onto the rebuilt message. 생성 메타데이터 행을 재조립 메시지에 적용한다. */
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

/** Applies prompt info, toggle, and item rows onto the rebuilt message. 프롬프트 정보·토글·항목 행을 재조립 메시지에 적용한다. */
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
    prompt.promptText = promptItems.map((item) => item.payload);
  }
  message.promptInfo = prompt;
}

/** Extracts message illustrations from the concrete message attribute rows. 구체 메시지 속성 행에서 메시지 일러스트레이션을 추출한다. */
function messageIllustrations(
  attributes: StoredMessageRelated["attributes"],
): Illustration[] {
  for (const row of attributes ?? []) {
    if (row.key === "illustrations") return row.value;
  }
  return [];
}

/**
 * Extracts persisted context token breakdown from message attribute rows.
 * 메시지 속성 행에서 저장된 컨텍스트 토큰 분류를 추출한다.
 */
function messageContextBreakdown(
  attributes: StoredMessageRelated["attributes"],
): ContextTokenBreakdown | undefined {
  for (const row of attributes ?? []) {
    if (row.key === "generationInfo.contextBreakdown") return row.value;
  }
  return undefined;
}

/** Reassembles one message from its core row and relation rows. 핵심 행과 관계 행에서 메시지 하나를 재조립한다. */
export function rebuildMessage(
  row: object,
  related: StoredMessageRelated = {},
): RebuiltMessage {
  const parsedRow = storedMessageRowSchema.parse(row);
  const parsedRelated = storedMessageRelatedSchema.parse(related);
  const message: RebuiltMessage = {
    chatId: parsedRow.id,
    illustrations: messageIllustrations(parsedRelated.attributes),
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
  const breakdown = messageContextBreakdown(parsedRelated.attributes);
  if (breakdown !== undefined) {
    message.generationInfo = {
      ...message.generationInfo,
      contextBreakdown: breakdown,
    };
  }
  applyPromptInfo(
    message,
    parsedRelated.promptInfo,
    parsedRelated.promptToggles,
    parsedRelated.promptItems,
  );
  message.chatId = parsedRow.id;
  return message;
}
