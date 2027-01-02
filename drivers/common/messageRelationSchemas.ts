import { z } from "zod";
import { contextTokenBreakdownSchema } from "../../shared/protocol/domain/restoreRecord.ts";
import { illustrationSchema } from "../../shared/protocol/src/illustration.ts";
import { openAIChatSchema } from "./domainSchemas.ts";

const storedGenerationSchema = z.strictObject({
  chat_id: z.string().optional(),
  message_id: z.string().optional(),
  archive_id: z.string().optional(),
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

export type StoredGenerationRow = z.infer<typeof storedGenerationSchema>;

const storedPromptInfoSchema = z.strictObject({
  chat_id: z.string().optional(),
  message_id: z.string().optional(),
  archive_id: z.string().optional(),
  prompt_name: z.string().nullable().optional(),
});

export type StoredPromptInfoRow = z.infer<typeof storedPromptInfoSchema>;

const storedPromptToggleSchema = z.strictObject({
  chat_id: z.string().optional(),
  message_id: z.string().optional(),
  archive_id: z.string().optional(),
  position: z.number().optional(),
  toggle_key: z.string(),
  toggle_value: z.string().nullable().optional(),
});

export type StoredPromptToggleRow = z.infer<typeof storedPromptToggleSchema>;

const storedPromptItemSchema = z.strictObject({
  chat_id: z.string().optional(),
  message_id: z.string().optional(),
  archive_id: z.string().optional(),
  position: z.number().optional(),
  payload: openAIChatSchema,
});

export type StoredPromptItemRow = z.infer<typeof storedPromptItemSchema>;

const storedMessageAttributeSchema = z.discriminatedUnion("key", [
  z.strictObject({
    chat_id: z.string().optional(),
    message_id: z.string().optional(),
    archive_id: z.string().optional(),
    key: z.literal("illustrations"),
    value: z.array(illustrationSchema),
  }),
  z.strictObject({
    chat_id: z.string().optional(),
    message_id: z.string().optional(),
    archive_id: z.string().optional(),
    key: z.literal("generationInfo.contextBreakdown"),
    value: contextTokenBreakdownSchema,
  }),
]);

/**
 * Zod schema validating related rows passed to `rebuildMessage`.
 * `rebuildMessage`에 전달되는 관계 행 묶음을 검증하는 Zod 스키마.
 */
export const storedMessageRelatedSchema = z.strictObject({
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
