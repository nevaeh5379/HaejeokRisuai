import { z } from "zod";
import type { Message } from "./databaseRecords.ts";
import type { Message as LegacyMessage } from "./legacy/chat.ts";

/**
 * Portable wire shape of a message using the legacy `chatId` identifier.
 * 레거시 `chatId` 식별자를 사용하는 포터블 메시지 전송 형식.
 */
export type PortableMessage = Omit<Message, "id"> & { chatId: string };

/**
 * Required boolean/union status fields on a domain {@link Message}.
 * 도메인 {@link Message}의 필수 상태 필드.
 */
export type MessageStatusFields = Pick<
  Message,
  "otherUser" | "disabled" | "isComment"
>;

/**
 * Zod schema for valid message roles.
 * 유효한 메시지 역할에 대한 Zod 스키마.
 */
export const messageRoleSchema = z.enum(["user", "char"]);

/**
 * Zod schema for the message `disabled` state.
 * 메시지의 `disabled` 상태에 대한 Zod 스키마.
 */
export const messageDisabledSchema = z.union([
  z.boolean(),
  z.literal("allBefore"),
]);

/**
 * Wire-boundary schema accepting both current `id` and legacy `chatId`
 * identifiers along with optional status fields.
 * 현재 `id`와 레거시 `chatId` 식별자 및 선택적 상태 필드를 모두 수용하는 경계 스키마.
 */
export const portableMessageWireSchema = z.looseObject({
  role: messageRoleSchema,
  data: z.string(),
  id: z.string().optional(),
  chatId: z.string().optional(),
  saying: z.string().optional(),
  time: z.number().optional(),
  name: z.string().optional(),
  otherUser: z.boolean().optional(),
  disabled: messageDisabledSchema.optional(),
  isComment: z.boolean().optional(),
});

/**
 * Domain message schema requiring canonical `id` and normalized status fields.
 * 정규 `id`와 정규화된 상태 필드를 요구하는 도메인 메시지 스키마.
 */
export const domainMessageSchema = z.looseObject({
  id: z.string(),
  role: messageRoleSchema,
  data: z.string(),
  saying: z.string().optional(),
  time: z.number().optional(),
  name: z.string().optional(),
  otherUser: z.boolean(),
  disabled: messageDisabledSchema,
  isComment: z.boolean(),
});

const messageIdentitySchema = z.looseObject({
  id: z.string().optional(),
  chatId: z.string().optional(),
});

/**
 * Selects the canonical message id from wire `id` and legacy `chatId`.
 * 전송 형식의 `id`와 레거시 `chatId`에서 정규 메시지 id를 선택함.
 *
 * @param id - Canonical wire id when present. 정규 전송 id(있는 경우).
 * @param chatId - Legacy wire chatId when present. 레거시 전송 chatId(있는 경우).
 * @returns Selected identifier string. 선택된 식별자 문자열.
 */
function selectWireMessageId(
  id: string | undefined,
  chatId: string | undefined,
): string {
  if (id && id.length > 0) return id;
  if (chatId && chatId.length > 0) return chatId;
  return id ?? chatId ?? "";
}

/**
 * Bidirectional Zod v4 codec translating between portable/legacy wire messages
 * (`chatId`, optional status fields) and domain messages (`id`, required status fields).
 * 포터블·레거시 메시지(`chatId`, 선택적 상태 필드)와 도메인 메시지(`id`, 필수 상태 필드)
 * 사이를 양방향으로 변환하는 Zod v4 코덱.
 */
export const portableMessageCodec = z.codec(
  portableMessageWireSchema,
  domainMessageSchema,
  {
    decode: (wire) => {
      const { id, chatId, otherUser, disabled, isComment, ...rest } = wire;
      return {
        ...rest,
        id: selectWireMessageId(id, chatId),
        otherUser: otherUser ?? false,
        disabled: disabled ?? false,
        isComment: isComment ?? false,
      };
    },
    encode: (message) => {
      const { id, ...rest } = message;
      return {
        ...rest,
        chatId: id,
      };
    },
  },
);

/**
 * Converts a typed domain {@link Message} into the portable wire shape (`id` to `chatId`).
 * 타입이 보장된 도메인 {@link Message}를 포터블 전송 형식(`id`에서 `chatId`로)으로 변환함.
 *
 * @param message - Domain message record. 도메인 메시지 레코드.
 * @returns Portable message carrying `chatId`. `chatId`를 포함한 포터블 메시지.
 */
export function toPortableMessage(message: Message): PortableMessage {
  const { id, ...rest } = message;
  return { ...rest, chatId: id };
}

/**
 * Normalizes optional message status fields into the required domain fields.
 * 선택적 메시지 상태 필드를 필수 도메인 필드로 정규화함.
 *
 * @param value - Source object with optional status fields. 선택적 상태 필드를 가진 원본 객체.
 * @param defaults - Optional fallback defaults when fields are absent. 필드가 없을 때 사용할 선택적 기본값.
 * @returns Normalized required status fields. 정규화된 필수 상태 필드.
 */
export function normalizeMessageStatusFields(
  value: Partial<MessageStatusFields>,
  defaults?: MessageStatusFields,
): MessageStatusFields {
  return {
    otherUser: value.otherUser ?? defaults?.otherUser ?? false,
    disabled: value.disabled ?? defaults?.disabled ?? false,
    isComment: value.isComment ?? defaults?.isComment ?? false,
  };
}

/**
 * Normalizes an unknown `disabled` value into the domain `Message["disabled"]` union.
 * 알 수 없는 `disabled` 값을 도메인 `Message["disabled"]` 유니언으로 정규화함.
 *
 * @param value - Raw disabled field value. 원본 disabled 필드 값.
 * @returns Valid domain disabled state. 유효한 도메인 disabled 상태.
 */
export function normalizeDisabledValue(value: unknown): Message["disabled"] {
  if (value === true || value === "allBefore") return value;
  return false;
}

/**
 * Converts a typed {@link LegacyMessage} snapshot into a domain {@link Message}.
 * 타입이 보장된 {@link LegacyMessage} 스냅샷을 도메인 {@link Message}로 변환함.
 *
 * @param legacy - Legacy message snapshot. 레거시 메시지 스냅샷.
 * @param fallbackId - Identifier used when `legacy.chatId` is absent or empty. `legacy.chatId`가 없거나 비어 있을 때 사용할 식별자.
 * @param defaults - Optional fallback status fields. 선택적 기본 상태 필드.
 * @returns Normalized domain message. 정규화된 도메인 메시지.
 */
export function fromLegacyMessage(
  legacy: LegacyMessage,
  fallbackId: string,
  defaults?: MessageStatusFields,
): Message {
  const { chatId, otherUser, disabled, isComment, ...rest } = legacy;
  const id = chatId && chatId.length > 0 ? chatId : fallbackId;
  return {
    ...rest,
    id,
    ...normalizeMessageStatusFields({ otherUser, disabled, isComment }, defaults),
  };
}

/**
 * Extracts a non-empty message identifier from an object carrying `id` or legacy `chatId`.
 * `id` 또는 레거시 `chatId`를 가진 객체에서 비어 있지 않은 메시지 식별자를 추출함.
 *
 * @param value - Candidate message payload. 후보 메시지 페이로드.
 * @returns Non-empty identifier, or `undefined` when absent. 비어 있지 않은 식별자(없으면 `undefined`).
 */
export function readMessageIdentity(value: unknown): string | undefined {
  const parsed = messageIdentitySchema.safeParse(value);
  if (!parsed.success) return undefined;
  if (parsed.data.id && parsed.data.id.length > 0) return parsed.data.id;
  if (parsed.data.chatId && parsed.data.chatId.length > 0) {
    return parsed.data.chatId;
  }
  return undefined;
}
