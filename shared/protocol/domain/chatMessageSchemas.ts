import { z } from "zod";
import type { MultiModal, OpenAIChat } from "../../chat/types.ts";

/**
 * Allowed chat roles in normalized OpenAI-style conversation messages.
 * 정규화된 OpenAI 형식 대화 메시지에서 허용되는 채팅 역할 스키마.
 */
export const chatRoleSchema = z.enum([
  "system",
  "user",
  "assistant",
  "function",
]);

/**
 * Role value inferred from {@link chatRoleSchema}.
 * {@link chatRoleSchema}에서 추론한 채팅 역할 타입.
 */
export type ChatRole = z.infer<typeof chatRoleSchema>;

/**
 * Allowed attachment modalities carried on formatted chat messages.
 * 형식화된 채팅 메시지에 포함되는 첨부 멀티모달 유형 스키마.
 */
export const multiModalTypeSchema = z.enum([
  "image",
  "video",
  "audio",
  "signature",
]);

/**
 * Multimodal attachment metadata carried on formatted chat messages.
 * 형식화된 채팅 메시지에 포함되는 멀티모달 첨부 메타데이터 스키마.
 */
export const multiModalSchema = z.strictObject({
  type: multiModalTypeSchema,
  base64: z.string(),
  height: z.number().optional(),
  width: z.number().optional(),
}) satisfies z.ZodType<MultiModal>;

/**
 * Normalized OpenAI-compatible chat message payload shared across protocol,
 * storage restore, Lua/trigger scripts, and request pipelines.
 * 프로토콜, 스토리지 복원, Lua/트리거 스크립트, 요청 파이프라인이 공유하는
 * 정규화된 OpenAI 호환 채팅 메시지 페이로드 스키마.
 */
export const openAIChatSchema = z.strictObject({
  role: chatRoleSchema,
  content: z.string(),
  memo: z.string().optional(),
  name: z.string().optional(),
  removable: z.boolean().optional(),
  attr: z.array(z.string()).optional(),
  multimodals: z.array(multiModalSchema).optional(),
  thoughts: z.array(z.string()).optional(),
  cachePoint: z.boolean().optional(),
}) satisfies z.ZodType<OpenAIChat>;
