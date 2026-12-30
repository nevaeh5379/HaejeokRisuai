import { z } from "zod";

const nullishString = () =>
  z
    .string()
    .nullish()
    .transform((v) => v ?? undefined);

export const googleFunctionCallSchema = z.object({
  id: nullishString(),
  name: z.string(),
  args: z.json().default(null),
});

export const googlePartSchema = z.object({
  text: nullishString(),
  thought: z
    .boolean()
    .nullish()
    .transform((v) => v ?? undefined),
  thoughtSignature: nullishString(),
  inlineData: z
    .object({
      mimeType: z.string(),
      data: z.string(),
    })
    .nullish()
    .transform((v) => v ?? undefined),
  functionCall: googleFunctionCallSchema
    .nullish()
    .transform((v) => v ?? undefined),
});

export const googleResponseSchema = z.object({
  candidates: z
    .array(
      z.object({
        content: z
          .object({
            parts: z
              .array(googlePartSchema)
              .nullish()
              .transform((v) => v ?? undefined),
          })
          .nullish()
          .transform((v) => v ?? undefined),
      }),
    )
    .nullish()
    .transform((v) => v ?? undefined),
  usageMetadata: z.json().optional(),
  modelStatus: z.json().optional(),
  promptFeedback: z.json().optional(),
});

export const googleResponsePayloadSchema = z.union([
  googleResponseSchema,
  z.array(googleResponseSchema),
]);

export type GoogleResponse = z.infer<typeof googleResponseSchema>;
export type GoogleResponsePart = z.infer<typeof googlePartSchema>;
export type GoogleFunctionCallPayload = z.infer<typeof googleFunctionCallSchema>;

export const storedInlaySignatureSchema = z.object({
  source: z.string(),
  signatures: z
    .array(
      z.object({
        content: z.string(),
      }),
    )
    .min(1),
});

export const vertexTokenResponseSchema = z.object({
  access_token: z.string().optional(),
});

export const storedGoogleFunctionCallsSchema = z.array(
  googleFunctionCallSchema,
);
