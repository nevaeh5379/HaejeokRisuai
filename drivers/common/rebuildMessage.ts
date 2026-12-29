import { z } from "zod";
import type { OpenAIChat } from "../../shared/chat/types.ts";
import type {
  Message,
  MessageGenerationInfo,
  MessagePresetInfo,
} from "../../shared/protocol/domain/database.ts";
import {
  domainMessageSchema,
  messageRoleSchema,
} from "../../shared/protocol/domain/messageCodec.ts";
import {
  storedMessageRelatedSchema,
  type StoredGenerationRow,
  type StoredMessageRelated,
  type StoredPromptInfoRow,
  type StoredPromptItemRow,
  type StoredPromptToggleRow,
} from "./messageRelationSchemas.ts";

const storedMessageRowSchema = z.looseObject({
  id: z.string(),
  role: messageRoleSchema,
  content_binary: z.instanceof(Uint8Array).nullable().optional(),
  content_text: z.string().nullable().optional(),
  saying_character_id: z.string().nullable().optional(),
  sent_time: z.union([z.number(), z.string()]).nullable().optional(),
  sender_name: z.string().nullable().optional(),
  other_user: z.union([z.boolean(), z.number()]).nullable().optional(),
  disabled_scope: z.string().nullable().optional(),
  is_comment: z.union([z.boolean(), z.number()]).nullable().optional(),
});

type StoredMessageRow = z.infer<typeof storedMessageRowSchema>;

const multiModalSchema = z.looseObject({
  type: z.enum(["image", "video", "audio", "signature"]),
  base64: z.string(),
  height: z.number().optional(),
  width: z.number().optional(),
});

const openAIChatSchema: z.ZodType<OpenAIChat> = z.looseObject({
  role: z.enum(["system", "user", "assistant", "function"]),
  content: z.string(),
  memo: z.string().optional(),
  name: z.string().optional(),
  removable: z.boolean().optional(),
  attr: z.array(z.string()).optional(),
  multimodals: z.array(multiModalSchema).optional(),
  thoughts: z.array(z.string()).optional(),
  cachePoint: z.boolean().optional(),
});

/**
 * Driver-specific decoding hooks for rebuilding a stored message row.
 * 저장된 메시지 행을 복원할 때 사용하는 드라이버별 디코딩 훅.
 */
export interface RebuildMessageAdapters {
  decodeBinary: (bytes: Uint8Array) => string;
  decodeJson: (value: unknown) => unknown;
}

function readMessageContent(
  row: StoredMessageRow,
  decodeBinary: (bytes: Uint8Array) => string,
): string {
  if (row.content_binary instanceof Uint8Array) {
    return decodeBinary(row.content_binary);
  }
  return row.content_text ?? "";
}

function readDisabledScope(scope: string | null | undefined): Message["disabled"] {
  if (scope === "true") return true;
  if (scope === "allBefore") return "allBefore";
  return false;
}

function buildStageTiming(
  generation: StoredGenerationRow,
): MessageGenerationInfo["stageTiming"] | undefined {
  const timing: NonNullable<MessageGenerationInfo["stageTiming"]> = {};
  if (generation.stage1_time != null) timing.stage1 = generation.stage1_time;
  if (generation.stage2_time != null) timing.stage2 = generation.stage2_time;
  if (generation.stage3_time != null) timing.stage3 = generation.stage3_time;
  if (generation.stage4_time != null) timing.stage4 = generation.stage4_time;
  return Object.keys(timing).length > 0 ? timing : undefined;
}

function buildGenerationInfo(
  generation: StoredGenerationRow | null | undefined,
): MessageGenerationInfo | undefined {
  if (!generation) return undefined;
  const info: MessageGenerationInfo = {};
  if (generation.model != null) info.model = generation.model;
  if (generation.generation_id != null) {
    info.generationId = generation.generation_id;
  }
  if (generation.input_tokens != null) info.inputTokens = generation.input_tokens;
  if (generation.output_tokens != null) {
    info.outputTokens = generation.output_tokens;
  }
  if (generation.max_context != null) info.maxContext = generation.max_context;
  const stageTiming = buildStageTiming(generation);
  if (stageTiming) info.stageTiming = stageTiming;
  return info;
}

function buildPromptInfo(
  promptInfo: StoredPromptInfoRow | null | undefined,
  promptToggles: readonly StoredPromptToggleRow[] | undefined,
  promptItems: readonly StoredPromptItemRow[] | undefined,
  decodeJson: (value: unknown) => unknown,
): MessagePresetInfo | undefined {
  if (!promptInfo) return undefined;
  const prompt: MessagePresetInfo = {};
  if (promptInfo.prompt_name != null) prompt.promptName = promptInfo.prompt_name;
  if (promptToggles && promptToggles.length > 0) {
    prompt.promptToggles = promptToggles.map((item) => ({
      key: item.toggle_key,
      value: item.toggle_value ?? "",
    }));
  }
  if (promptItems && promptItems.length > 0) {
    prompt.promptText = promptItems.map((item) =>
      openAIChatSchema.parse(decodeJson(item.payload)),
    );
  }
  return prompt;
}

function buildBaseMessage(
  row: StoredMessageRow,
  related: StoredMessageRelated,
  adapters: RebuildMessageAdapters,
): Message {
  const message: Message = {
    id: row.id,
    role: row.role,
    data: readMessageContent(row, adapters.decodeBinary),
    otherUser: row.other_user != null ? Boolean(row.other_user) : false,
    disabled: readDisabledScope(row.disabled_scope),
    isComment: row.is_comment != null ? Boolean(row.is_comment) : false,
  };
  if (row.saying_character_id != null) message.saying = row.saying_character_id;
  if (row.sent_time != null) message.time = Number(row.sent_time);
  if (row.sender_name != null) message.name = row.sender_name;
  const generationInfo = buildGenerationInfo(related.generation);
  if (generationInfo) message.generationInfo = generationInfo;
  const promptInfo = buildPromptInfo(
    related.promptInfo,
    related.promptToggles,
    related.promptItems,
    adapters.decodeJson,
  );
  if (promptInfo) message.promptInfo = promptInfo;
  return message;
}

/**
 * Reassembles a typed domain {@link Message} from its core SQL row and relation rows.
 * 핵심 SQL 행과 관계 행으로부터 타입이 보장된 도메인 {@link Message}를 복원함.
 *
 * @param row - Raw message table row. 원본 메시지 테이블 행.
 * @param related - Related rows (attributes, generation, prompt info). 관계 행 묶음.
 * @param adapters - Driver-specific binary and JSON decoders. 드라이버별 바이너리·JSON 디코더.
 * @returns Reassembled domain message. 복원된 도메인 메시지.
 */
export function rebuildStoredMessage(
  row: object,
  related: StoredMessageRelated,
  adapters: RebuildMessageAdapters,
): Message {
  const parsedRow = storedMessageRowSchema.parse(row);
  const parsedRelated = storedMessageRelatedSchema.parse(related);
  const baseMessage = buildBaseMessage(parsedRow, parsedRelated, adapters);
  const attributes = parsedRelated.attributes;
  if (!attributes || attributes.length === 0) return baseMessage;

  const extraEntries: Array<[string, unknown]> = [];
  for (const attr of attributes) {
    if (attr.key === "chatId" || attr.key === "id") continue;
    extraEntries.push([attr.key, adapters.decodeJson(attr.value)]);
  }
  if (extraEntries.length === 0) return baseMessage;

  return domainMessageSchema.parse({
    ...Object.fromEntries(extraEntries),
    ...baseMessage,
  });
}
