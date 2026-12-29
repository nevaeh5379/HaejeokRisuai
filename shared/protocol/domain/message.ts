import type { Message } from "./databaseRecords.ts";

/**
 * Persisted message fields selectable via `ISqlStorage["message"].read` / `readMany`.
 * `ISqlStorage["message"].read` / `readMany`로 조회할 수 있는 영속 메시지 필드.
 */
export type MessageFields = Message;

/**
 * Partial update payload for a message.
 * 메시지 부분 수정 페이로드.
 */
export type MessagePatch = Partial<Omit<MessageFields, "chatId">>;

/**
 * Constrains a message patch type so excess keys outside {@link MessagePatch} fail type-checking.
 * {@link MessagePatch}에 없는 초과 키를 컴파일 타임에 거부하도록 메시지 패치 타입을 제약함.
 */
export type MessageUpdate<T> = MessagePatch & {
  [K in Exclude<keyof T, keyof MessagePatch>]?: never;
};

/**
 * All field keys of {@link MessageFields} for full-record reads.
 * 전체 레코드 조회용 {@link MessageFields} 필드 키 목록.
 */
export const FULL_MESSAGE_KEYS = [
  "chatId",
  "illustrations",
  "role",
  "data",
  "saying",
  "time",
  "generationInfo",
  "promptInfo",
  "name",
  "otherUser",
  "disabled",
  "isComment",
] as const;
