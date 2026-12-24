import { z } from "zod";
export { illustrationJobResponseSchema } from "@risuai/protocol/src/illustration.ts";

export const preparedSubmodelRequestSchema = z.object({
  url: z.string().min(1),
  headers: z.record(z.string(), z.string()).optional(),
  body: z.object({}).catchall(z.json()),
});
