import { z } from "zod";
import {
  googleModelStatusSchema,
  googlePromptFeedbackSchema,
  googleUsageMetadataSchema,
  providerInlineDataSchema,
  toolArgumentsSchema,
} from "@risuai/protocol/providerExecution.ts";

export const googleFunctionCallSchema = z.strictObject({
  id: z.string().optional(),
  name: z.string(),
  args: toolArgumentsSchema.nullable().default(null),
});

export const googlePartSchema = z.strictObject({
  text: z.string().optional(),
  thought: z.boolean().optional(),
  thoughtSignature: z.string().optional(),
  inlineData: providerInlineDataSchema.optional(),
  functionCall: googleFunctionCallSchema.optional(),
});

export const googleResponseSchema = z.strictObject({
  candidates: z
    .array(
      z.strictObject({
        content: z
          .strictObject({
            parts: z.array(googlePartSchema).optional(),
          })
          .optional(),
      }),
    )
    .optional(),
  usageMetadata: googleUsageMetadataSchema.optional(),
  modelStatus: googleModelStatusSchema.optional(),
  promptFeedback: googlePromptFeedbackSchema.optional(),
});

export const googleResponsePayloadSchema = z.union([
  googleResponseSchema,
  z.array(googleResponseSchema),
]);

export type GoogleResponse = z.infer<typeof googleResponseSchema>;
export type GoogleResponsePart = z.infer<typeof googlePartSchema>;
export type GoogleFunctionCallPayload = z.infer<typeof googleFunctionCallSchema>;

export const storedInlaySignatureSchema = z.strictObject({
  source: z.string(),
  signatures: z
    .array(
      z.strictObject({
        content: z.string(),
      }),
    )
    .min(1),
});

export const vertexTokenResponseSchema = z.strictObject({
  access_token: z.string().optional(),
});

export const storedGoogleFunctionCallsSchema = z.array(
  googleFunctionCallSchema,
);
