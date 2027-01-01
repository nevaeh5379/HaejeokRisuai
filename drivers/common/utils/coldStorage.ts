import { z } from "zod";
import { splitMessage } from "../codecs/relationalCodec.ts";
import { PostgresPayloadError } from "../storageErrors.ts";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Normalizes and validates a cold-storage UUID key.
 * 콜드 스토리지 UUID 키를 정규화하고 검증한다.
 */
export function normalizeColdKey(
  key: string,
  label = "coldStorage key",
): string {
  const trimmed = key.trim().toLowerCase();
  if (!UUID_REGEX.test(trimmed)) {
    throw new PostgresPayloadError(`${label} must be a valid UUID: ${key}`);
  }
  return trimmed;
}

/**
 * Normalizes and deduplicates a list of cold-storage UUID keys.
 * 콜드 스토리지 UUID 키 목록을 정규화하고 중복을 제거한다.
 */
export function normalizeColdKeyList(
  keys: readonly string[],
  label = "keys",
): string[] {
  return [...new Set(keys.map((k) => normalizeColdKey(k, label)))];
}

/**
 * Validates non-negative integer pagination parameters for cold storage listings.
 * 콜드 스토리지 목록 조회의 음이 아닌 정수 페이지네이션 인자를 검증한다.
 */
export function normalizeColdPagination(options: {
  offset: number;
  limit: number;
}): {
  offset: number;
  limit: number;
} {
  const offset = Math.floor(options.offset);
  const limit = Math.floor(options.limit);
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new PostgresPayloadError("offset must be a non-negative integer");
  }
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new PostgresPayloadError("limit must be a non-negative integer");
  }
  return { offset, limit };
}

const coldMessageIdSchema = z.strictObject({
  chatId: z.string().nullish(),
});

/** Message stub extracted from a cold archive payload. 콜드 아카이브 페이로드에서 추출한 메시지 스텁. */
export type ColdMessagePayload = z.infer<typeof coldMessageIdSchema>;

const coldChatMirrorSchema = z.strictObject({
  id: z.string().nullish(),
  name: z.string().nullish(),
  note: z.string().nullish(),
  message: z.array(coldMessageIdSchema),
});

/** Chat mirror fields read from one cold archive payload. 콜드 아카이브 페이로드에서 읽은 채팅 미러 필드. */
export type ColdChatMirror = {
  chatId: string | null;
  name: string;
  note: string;
  messages: ColdMessagePayload[];
};

/**
 * Reads the optional embedded chat mirror of a cold archive string.
 * 콜드 아카이브 문자열에 내장된 선택적 채팅 미러를 읽는다.
 */
export function parseColdChatMirror(value: string): ColdChatMirror | null {
  try {
    const parsed = coldChatMirrorSchema.safeParse(JSON.parse(value));
    if (!parsed.success) return null;
    return {
      chatId: parsed.data.id ?? null,
      name: parsed.data.name ?? "",
      note: parsed.data.note ?? "",
      messages: parsed.data.message,
    };
  } catch {
    return null;
  }
}

/**
 * Splits a single cold archive message into `cold.messages` and optional
 * `cold.message_generation` insert rows.
 * 콜드 아카이브 메시지 하나를 `cold.messages` 및 선택적 `cold.message_generation`
 * 삽입 행으로 분리한다.
 */
export function buildColdMessageRows(
  archiveId: string,
  position: number,
  message: ColdMessagePayload,
) {
  const chatId = message.chatId ?? undefined;
  const msgId =
    chatId !== undefined && chatId.length > 0 ? chatId : `cold-msg-${position}`;
  const split = splitMessage({
    id: msgId,
    chatId: archiveId,
    position,
    data: { chatId: message.chatId ?? undefined },
  });
  const core = split.core;
  const messageRow = {
    archive_id: archiveId,
    chat_position: 0,
    position,
    original_message_id: core.id,
    role: core.role,
    content_text: core.content_text,
    content_binary: core.content_binary,
    saying_character_id: core.saying_character_id,
    sent_time: core.sent_time,
    sender_name: core.sender_name,
    other_user: core.other_user,
    disabled_scope: core.disabled_scope,
    is_comment: core.is_comment,
  };
  const generationRow = split.generation
    ? {
        archive_id: archiveId,
        chat_position: 0,
        message_position: position,
        model: split.generation.model,
        generation_id: split.generation.generation_id,
        input_tokens: split.generation.input_tokens,
        output_tokens: split.generation.output_tokens,
        max_context: split.generation.max_context,
        stage1_time: split.generation.stage1_time,
        stage2_time: split.generation.stage2_time,
        stage3_time: split.generation.stage3_time,
        stage4_time: split.generation.stage4_time,
      }
    : null;
  return { message: messageRow, generation: generationRow };
}
