import { z } from "zod";

const illustrationErrorDetailsSchema = z.object({
  stage: z.enum(["prepare", "tags", "image", "save", "status"]),
  code: z.enum([
    "connection",
    "timeout",
    "auth",
    "rateLimit",
    "server",
    "http",
    "configuration",
    "contextLimit",
    "emptyTags",
    "noImage",
    "invalidResponse",
    "unknown",
  ]),
  status: z.number().optional(),
  providerDiagnostic: z.string().optional(),
});

const illustrationBatchEntrySchema = z.object({
  tags: z.string().optional(),
  prompt: z.string().optional(),
  negativePrompt: z.string().optional(),
  imageId: z.string().optional(),
});

const illustrationSchema = z.object({
  id: z.string(),
  token: z.string(),
  status: z.enum([
    "queued",
    "tagging",
    "generating",
    "complete",
    "failed",
    "interrupted",
  ]),
  version: z.number(),
  sourceHash: z.string(),
  branchId: z.string().optional(),
  executor: z.enum(["app", "server"]),
  runId: z.string(),
  progress: z.number().optional(),
  tags: z.string().optional(),
  prompt: z.string().optional(),
  negativePrompt: z.string().optional(),
  imageId: z.string().optional(),
  imageIds: z.array(z.string()).optional(),
  imageTags: z.record(z.string(), z.string()).optional(),
  batch: z
    .object({
      version: z.number(),
      count: z.number(),
      entries: z.array(illustrationBatchEntrySchema),
    })
    .optional(),
  error: z.string().optional(),
  errorDetails: illustrationErrorDetailsSchema.optional(),
});

export const illustrationJobResponseSchema = z.object({
  runId: z.string(),
  illustration: illustrationSchema,
});

export const preparedSubmodelRequestSchema = z.object({
  url: z.string().min(1),
  headers: z.record(z.string(), z.string()).optional(),
  body: z.object({}).catchall(z.json()),
});
