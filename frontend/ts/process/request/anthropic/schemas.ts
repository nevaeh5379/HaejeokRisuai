import { z } from "zod";

type AnthropicToolInputValue =
  | string
  | number
  | boolean
  | null
  | AnthropicToolInputValue[]
  | { [key: string]: AnthropicToolInputValue };

const anthropicToolInputValueSchema: z.ZodType<AnthropicToolInputValue> = z.lazy(
  () =>
    z.union([
      z.string(),
      z.number(),
      z.boolean(),
      z.null(),
      z.array(anthropicToolInputValueSchema),
      z.record(z.string(), anthropicToolInputValueSchema),
    ]),
);

const anthropicToolInputSchema = z.record(
  z.string(),
  anthropicToolInputValueSchema,
);

const anthropicErrorDetailsSchema = z.strictObject({
  type: z.string().optional(),
  message: z.string().optional(),
});

const anthropicResponseContentSchema = z.strictObject({
  type: z.string(),
  text: z.string().optional(),
  thinking: z.string().optional(),
  id: z.string().optional(),
  name: z.string().optional(),
  input: anthropicToolInputSchema.optional(),
});

export const anthropicMessageResponseSchema = z.strictObject({
  content: z.array(anthropicResponseContentSchema).optional(),
  error: anthropicErrorDetailsSchema.optional(),
});

export type AnthropicResponseContent = z.infer<
  typeof anthropicResponseContentSchema
>;
export type AnthropicMessageResponse = z.infer<
  typeof anthropicMessageResponseSchema
>;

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
