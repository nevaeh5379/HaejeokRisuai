import { z } from "zod";

type GoogleToolArgValue =
  | string
  | number
  | boolean
  | null
  | GoogleToolArgValue[]
  | { [key: string]: GoogleToolArgValue };

const googleToolArgValueSchema: z.ZodType<GoogleToolArgValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(googleToolArgValueSchema),
    z.record(z.string(), googleToolArgValueSchema),
  ]),
);

const googleFunctionCallArgsSchema = z.record(
  z.string(),
  googleToolArgValueSchema,
);

const googleModalityTokenCountSchema = z.strictObject({
  modality: z.string().optional(),
  tokenCount: z.number().optional(),
});

const googleUsageMetadataSchema = z.strictObject({
  promptTokenCount: z.number().optional(),
  cachedContentTokenCount: z.number().optional(),
  candidatesTokenCount: z.number().optional(),
  toolUsePromptTokenCount: z.number().optional(),
  thoughtsTokenCount: z.number().optional(),
  totalTokenCount: z.number().optional(),
  trafficType: z.string().optional(),
  promptTokensDetails: z.array(googleModalityTokenCountSchema).optional(),
  cacheTokensDetails: z.array(googleModalityTokenCountSchema).optional(),
  candidatesTokensDetails: z.array(googleModalityTokenCountSchema).optional(),
  toolUsePromptTokensDetails: z.array(googleModalityTokenCountSchema).optional(),
});

const googleModelStatusSchema = z.strictObject({
  modelStage: z.string().optional(),
  retirementTime: z.string().optional(),
  message: z.string().optional(),
});

const googleSafetyRatingSchema = z.strictObject({
  category: z.string().optional(),
  probability: z.string().optional(),
  blocked: z.boolean().optional(),
  severity: z.string().optional(),
  probabilityScore: z.number().optional(),
  severityScore: z.number().optional(),
});

const googlePromptFeedbackSchema = z.strictObject({
  blockReason: z.string().optional(),
  blockReasonMessage: z.string().optional(),
  safetyRatings: z.array(googleSafetyRatingSchema).optional(),
});

export const googleFunctionCallSchema = z.strictObject({
  id: z.string().optional(),
  name: z.string(),
  args: googleFunctionCallArgsSchema.nullable().default(null),
});

export const googlePartSchema = z.strictObject({
  text: z.string().optional(),
  thought: z.boolean().optional(),
  thoughtSignature: z.string().optional(),
  inlineData: z
    .strictObject({
      mimeType: z.string(),
      data: z.string(),
    })
    .optional(),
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
