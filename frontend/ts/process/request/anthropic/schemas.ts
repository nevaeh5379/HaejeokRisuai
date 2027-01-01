import { z } from "zod";

const anthropicErrorDetailsSchema = z.strictObject({
  type: z.string().optional(),
  message: z.string().optional(),
});

const anthropicResponseContentSchema = z.object({
  type: z.string(),
  text: z.string().optional(),
  thinking: z.string().optional(),
  id: z.string().optional(),
  name: z.string().optional(),
});

export const anthropicMessageResponseSchema = z.strictObject({
  content: z.array(anthropicResponseContentSchema).optional(),
  error: anthropicErrorDetailsSchema.optional(),
});

export type AnthropicResponseContent = z.infer<
  typeof anthropicResponseContentSchema
> & {
  input?: object;
};
export type AnthropicMessageResponse = Omit<
  z.infer<typeof anthropicMessageResponseSchema>,
  "content"
> & {
  content?: AnthropicResponseContent[];
};

export const anthropicStreamEventSchema = z.strictObject({
  type: z.string().optional(),
  delta: z
    .strictObject({
      type: z.string().optional(),
      text: z.string().optional(),
      thinking: z.string().optional(),
    })
    .optional(),
  error: anthropicErrorDetailsSchema.optional(),
});

export type AnthropicStreamEvent = z.infer<typeof anthropicStreamEventSchema>;

export const anthropicBatchCreateResponseSchema = z.strictObject({
  id: z.string().optional(),
});

export type AnthropicBatchCreateResponse = z.infer<
  typeof anthropicBatchCreateResponseSchema
>;

export const anthropicBatchStatusResponseSchema = z.strictObject({
  processing_status: z.string().optional(),
});

const anthropicBatchContentSchema = z.strictObject({
  type: z.string(),
  text: z.string().optional(),
  thinking: z.string().optional(),
});

const anthropicBatchErrorSchema = z.strictObject({
  error: anthropicErrorDetailsSchema.optional(),
});

export const anthropicBatchResultLineSchema = z.strictObject({
  result: z
    .strictObject({
      type: z.string(),
      message: z
        .strictObject({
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
