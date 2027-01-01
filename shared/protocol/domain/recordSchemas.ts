import type { z } from "zod";
import {
  backupCharacterSchema,
  chatUpdateObjectSchema,
  messageGenerationInfoSchema,
  messageSchema,
  moduleDataSchema,
  pluginDataSchema,
  presetDataSchema,
} from "./restoreRecord.ts";

/** Authoritative character or group payload schema for backup and sync records. 백업 및 동기화 레코드용 단일 진실 캐릭터·그룹 페이로드 스키마. */
export const characterDataSchema = backupCharacterSchema;
export type SqlCharacterData = z.infer<typeof characterDataSchema>;

/** Authoritative chat payload schema for backup and sync records. 백업 및 동기화 레코드용 단일 진실 채팅 페이로드 스키마. */
export const chatDataSchema = chatUpdateObjectSchema;
export type SqlChatData = z.infer<typeof chatDataSchema>;

export { messageGenerationInfoSchema };

/** Authoritative message payload schema for backup and sync records. 백업 및 동기화 레코드용 단일 진실 메시지 페이로드 스키마. */
export const messageDataSchema = messageSchema.partial();
export type SqlMessageData = z.infer<typeof messageDataSchema>;

export { moduleDataSchema, pluginDataSchema, presetDataSchema };
export type SqlPluginData = z.infer<typeof pluginDataSchema>;
