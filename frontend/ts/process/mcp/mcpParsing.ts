import { z } from "zod";
import type { JsonRPC } from "./mcplib";

type JsonRpcPayload =
  | string
  | number
  | boolean
  | null
  | JsonRpcPayload[]
  | { [key: string]: JsonRpcPayload };

const jsonRpcPayloadSchema: z.ZodType<JsonRpcPayload> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonRpcPayloadSchema),
    z.record(z.string(), jsonRpcPayloadSchema),
  ]),
);

const rpcErrorSchema = z.object({
  code: z.number(),
  message: z.string(),
  data: jsonRpcPayloadSchema.optional(),
});

const rpcMessageSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).nullish(),
  method: z.string().nullish(),
  params: jsonRpcPayloadSchema.optional(),
  result: jsonRpcPayloadSchema.optional(),
  error: rpcErrorSchema.nullish(),
});

function buildRpcError(
  value: z.infer<typeof rpcErrorSchema> | null | undefined,
): JsonRPC["error"] | undefined {
  if (value === undefined || value === null) return undefined;
  const error: NonNullable<JsonRPC["error"]> = {
    code: value.code,
    message: value.message,
  };
  if (value.data !== undefined) error.data = value.data;
  return error;
}

function assignOptionalRpcPayloads(
  rpc: JsonRPC,
  data: z.infer<typeof rpcMessageSchema>,
): void {
  if (data.params !== undefined) rpc.params = data.params;
  if (data.result !== undefined) rpc.result = data.result;
  const error = buildRpcError(data.error);
  if (error !== undefined) rpc.error = error;
}

export function parseRpcMessage(value: unknown): JsonRPC | null {
  const parsed = rpcMessageSchema.safeParse(value);
  if (!parsed.success) return null;
  const data = parsed.data;
  const rpc: JsonRPC = { jsonrpc: "2.0" };
  if (data.id !== undefined && data.id !== null) rpc.id = data.id;
  if (data.method !== undefined && data.method !== null) rpc.method = data.method;
  assignOptionalRpcPayloads(rpc, data);
  return rpc;
}

export function parseRpcFromText(text: string): JsonRPC | null {
  try {
    const raw: unknown = JSON.parse(text);
    return parseRpcMessage(raw);
  } catch {
    return null;
  }
}
