import { z } from "zod";

export const googleFunctionCallSchema = z.object({
  id: z.string().optional(),
  name: z.string(),
  args: z.json().default(null),
});

export const googlePartSchema = z.object({
  text: z.string().optional(),
  thought: z.boolean().optional(),
  thoughtSignature: z.string().optional(),
  inlineData: z
    .object({
      mimeType: z.string(),
      data: z.string(),
    })
    .optional(),
  functionCall: googleFunctionCallSchema.optional(),
});

export const googleResponseSchema = z.object({
  candidates: z
    .array(
      z.object({
        content: z
          .object({
            parts: z.array(googlePartSchema).optional(),
          })
          .optional(),
      }),
    )
    .optional(),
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
