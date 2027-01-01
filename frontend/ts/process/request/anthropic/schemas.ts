import { z } from "zod";

const anthropicErrorDetailsSchema = z.object({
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

export const anthropicMessageResponseSchema = z.object({
  id: z.string().optional(),
  type: z.string().optional(),
  role: z.string().optional(),
  model: z.string().optional(),
  stop_reason: z.string().nullable().optional(),
  stop_sequence: z.string().nullable().optional(),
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

export const anthropicStreamEventSchema = z.object({
  type: z.string().optional(),
  index: z.number().optional(),
  delta: z
    .object({
      type: z.string().optional(),
      text: z.string().optional(),
      thinking: z.string().optional(),
      partial_json: z.string().optional(),
      stop_reason: z.string().nullable().optional(),
      stop_sequence: z.string().nullable().optional(),
    })
    .optional(),
  error: anthropicErrorDetailsSchema.optional(),
});

export type AnthropicStreamEvent = z.infer<typeof anthropicStreamEventSchema>;

export const anthropicBatchCreateResponseSchema = z.object({
  id: z.string().optional(),
  type: z.string().optional(),
  processing_status: z.string().optional(),
});

export type AnthropicBatchCreateResponse = z.infer<
  typeof anthropicBatchCreateResponseSchema
>;

export const anthropicBatchStatusResponseSchema = z.object({
  id: z.string().optional(),
  type: z.string().optional(),
  processing_status: z.string().optional(),
  results_url: z.string().nullable().optional(),
});

const anthropicBatchContentSchema = z.object({
  type: z.string(),
  text: z.string().optional(),
  thinking: z.string().optional(),
});

const anthropicBatchErrorSchema = z.object({
  type: z.string().optional(),
  error: anthropicErrorDetailsSchema.optional(),
});

export const anthropicBatchResultLineSchema = z.object({
  custom_id: z.string().optional(),
  result: z
    .object({
      type: z.string(),
      message: z
        .object({
          id: z.string().optional(),
          role: z.string().optional(),
          model: z.string().optional(),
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
