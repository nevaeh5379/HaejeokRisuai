import { z } from "zod";
export { illustrationJobResponseSchema } from "@risuai/protocol/src/illustration.ts";

type SubmodelBodyValue =
  | string
  | number
  | boolean
  | null
  | SubmodelBodyValue[]
  | { [key: string]: SubmodelBodyValue };

const submodelBodyValueSchema: z.ZodType<SubmodelBodyValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(submodelBodyValueSchema),
    z.record(z.string(), submodelBodyValueSchema),
  ]),
);

const preparedSubmodelRequestBodySchema = z.record(
  z.string(),
  submodelBodyValueSchema,
);

export const preparedSubmodelRequestSchema = z.strictObject({
  url: z.string().min(1),
  headers: z.record(z.string(), z.string()).optional(),
  body: preparedSubmodelRequestBodySchema,
});
