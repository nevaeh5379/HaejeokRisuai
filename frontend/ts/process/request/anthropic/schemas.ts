import { z } from "zod";

const nullishString = () =>
  z
    .string()
    .nullish()
    .transform((v) => v ?? undefined);

const anthropicResponseContentSchema = z.object({
  type: z.string(),
  text: nullishString(),
  thinking: nullishString(),
  id: nullishString(),
  name: nullishString(),
  input: z.json().optional(),
});

export const anthropicMessageResponseSchema = z.object({
  content: z
    .array(anthropicResponseContentSchema)
    .nullish()
    .transform((v) => v ?? undefined),
  error: z.json().optional(),
});

export type AnthropicResponseContent = z.infer<
  typeof anthropicResponseContentSchema
>;
export type AnthropicMessageResponse = z.infer<
  typeof anthropicMessageResponseSchema
>;

export const anthropicStreamEventSchema = z.object({
  type: nullishString(),
  delta: z
    .object({
      type: nullishString(),
      text: nullishString(),
      thinking: nullishString(),
    })
    .nullish()
    .transform((v) => v ?? undefined),
  error: z
    .object({
      type: nullishString(),
      message: nullishString(),
    })
    .nullish()
    .transform((v) => v ?? undefined),
});

export type AnthropicStreamEvent = z.infer<typeof anthropicStreamEventSchema>;

export const anthropicBatchCreateResponseSchema = z.object({
  id: nullishString(),
});

export const anthropicBatchStatusResponseSchema = z.object({
  processing_status: nullishString(),
});

const anthropicBatchContentSchema = z.object({
  type: z.string(),
  text: nullishString(),
  thinking: nullishString(),
});

const anthropicBatchErrorSchema = z
  .object({
    error: z
      .object({
        type: nullishString(),
        message: nullishString(),
      })
      .nullish()
      .transform((v) => v ?? undefined),
  })
  .catchall(z.json());

export const anthropicBatchResultLineSchema = z.object({
  result: z
    .object({
      type: z.string(),
      message: z
        .object({
          content: z
            .array(anthropicBatchContentSchema)
            .nullish()
            .transform((v) => v ?? undefined),
        })
        .nullish()
        .transform((v) => v ?? undefined),
      error: anthropicBatchErrorSchema
        .nullish()
        .transform((v) => v ?? undefined),
    })
    .nullish()
    .transform((v) => v ?? undefined),
});

export type AnthropicBatchResultLine = z.infer<
  typeof anthropicBatchResultLineSchema
>;
export type AnthropicBatchContent = z.infer<typeof anthropicBatchContentSchema>;
