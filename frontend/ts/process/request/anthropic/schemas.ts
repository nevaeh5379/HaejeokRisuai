import { z } from "zod";

const anthropicResponseContentSchema = z.object({
  type: z.string(),
  text: z.string().optional(),
  thinking: z.string().optional(),
  id: z.string().optional(),
  name: z.string().optional(),
  input: z.json().optional(),
});

export const anthropicMessageResponseSchema = z.object({
  content: z.array(anthropicResponseContentSchema).optional(),
  error: z.json().optional(),
});

export type AnthropicResponseContent = z.infer<
  typeof anthropicResponseContentSchema
>;
export type AnthropicMessageResponse = z.infer<
  typeof anthropicMessageResponseSchema
>;

export const anthropicStreamEventSchema = z.object({
  type: z.string().optional(),
  delta: z
    .object({
      type: z.string().optional(),
      text: z.string().optional(),
      thinking: z.string().optional(),
    })
    .optional(),
  error: z
    .object({
      type: z.string().optional(),
      message: z.string().optional(),
    })
    .optional(),
});

export type AnthropicStreamEvent = z.infer<typeof anthropicStreamEventSchema>;

export const anthropicBatchCreateResponseSchema = z.object({
  id: z.string().optional(),
});

export const anthropicBatchStatusResponseSchema = z.object({
  processing_status: z.string().optional(),
});

const anthropicBatchContentSchema = z.object({
  type: z.string(),
  text: z.string().optional(),
  thinking: z.string().optional(),
});

const anthropicBatchErrorSchema = z
  .object({
    error: z
      .object({
        type: z.string().optional(),
        message: z.string().optional(),
      })
      .optional(),
  })
  .catchall(z.json());

export const anthropicBatchResultLineSchema = z.object({
  result: z
    .object({
      type: z.string(),
      message: z
        .object({
          content: z.array(anthropicBatchContentSchema).optional(),
        })
        .optional(),
      error: anthropicBatchErrorSchema.optional(),
    })
    .optional(),
});

export type AnthropicBatchResultLine = z.infer<
  typeof anthropicBatchResultLineSchema
>;
export type AnthropicBatchContent = z.infer<typeof anthropicBatchContentSchema>;
