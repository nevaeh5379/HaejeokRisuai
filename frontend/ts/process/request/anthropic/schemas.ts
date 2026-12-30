import { z } from "zod";

const nullishString = () =>
  z
    .string()
    .nullable()
    .transform((v) => v ?? undefined)
    .optional();

const nullishOpt = <T extends z.ZodType>(schema: T) =>
  schema
    .nullable()
    .transform((v) => v ?? undefined)
    .optional();

const anthropicResponseContentSchema = z.object({
  type: z.string(),
  text: nullishString(),
  thinking: nullishString(),
  id: nullishString(),
  name: nullishString(),
  input: z.json().optional(),
});

export const anthropicMessageResponseSchema = z.object({
  content: nullishOpt(z.array(anthropicResponseContentSchema)),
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
  delta: nullishOpt(
    z.object({
      type: nullishString(),
      text: nullishString(),
      thinking: nullishString(),
    }),
  ),
  error: nullishOpt(
    z.object({
      type: nullishString(),
      message: nullishString(),
    }),
  ),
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
    error: nullishOpt(
      z.object({
        type: nullishString(),
        message: nullishString(),
      }),
    ),
  })
  .catchall(z.json());

export const anthropicBatchResultLineSchema = z.object({
  result: nullishOpt(
    z.object({
      type: z.string(),
      message: nullishOpt(
        z.object({
          content: nullishOpt(z.array(anthropicBatchContentSchema)),
        }),
      ),
      error: nullishOpt(anthropicBatchErrorSchema),
    }),
  ),
});

export type AnthropicBatchResultLine = z.infer<
  typeof anthropicBatchResultLineSchema
>;
export type AnthropicBatchContent = z.infer<typeof anthropicBatchContentSchema>;
