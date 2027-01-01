import { z } from "zod";
import {
  googleModelStatusSchema,
  googlePromptFeedbackSchema,
  googleUsageMetadataSchema,
  providerInlineDataSchema,
} from "@risuai/protocol/providerExecution.ts";

export const googleFunctionCallSchema = z.object({
  id: z.string().optional(),
  name: z.string(),
});

export const googlePartSchema = z.object({
  text: z.string().optional(),
  thought: z.boolean().optional(),
  thoughtSignature: z.string().optional(),
  inlineData: providerInlineDataSchema.optional(),
  functionCall: googleFunctionCallSchema.optional(),
});

export const googleResponseSchema = z.object({
  candidates: z
    .array(
      z.object({
        index: z.number().optional(),
        finishReason: z.string().optional(),
        content: z
          .object({
            role: z.string().optional(),
            parts: z.array(googlePartSchema).optional(),
          })
          .optional(),
      }),
    )
    .optional(),
  usageMetadata: googleUsageMetadataSchema.optional(),
  modelStatus: googleModelStatusSchema.optional(),
  promptFeedback: googlePromptFeedbackSchema.optional(),
  modelVersion: z.string().optional(),
  responseId: z.string().optional(),
});

export const googleResponsePayloadSchema = z.union([
  googleResponseSchema,
  z.array(googleResponseSchema),
]);

export type GoogleFunctionCallPayload = z.infer<
  typeof googleFunctionCallSchema
> & {
  args: object | null;
};
export type GoogleResponsePart = Omit<
  z.infer<typeof googlePartSchema>,
  "functionCall"
> & {
  functionCall?: GoogleFunctionCallPayload;
};
export type GoogleResponse = Omit<
  z.infer<typeof googleResponseSchema>,
  "candidates"
> & {
  candidates?: {
    index?: number;
    finishReason?: string;
    content?: { role?: string; parts?: GoogleResponsePart[] };
  }[];
};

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

export const vertexTokenResponseSchema = z.object({
  access_token: z.string().optional(),
  expires_in: z.number().optional(),
  token_type: z.string().optional(),
});

export const storedGoogleFunctionCallsSchema = z.array(
  googleFunctionCallSchema,
);
