import { z } from "zod";
import type { JsonRPC } from "./mcplib";

const rpcErrorSchema = z.looseObject({
  code: z.number(),
  message: z.string(),
});

const rpcMessageSchema = z.looseObject({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).nullish(),
  method: z.string().nullish(),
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
  if ("data" in value && value.data !== undefined) error.data = value.data;
  return error;
}

function assignOptionalRpcPayloads(
  rpc: JsonRPC,
  data: z.infer<typeof rpcMessageSchema>,
): void {
  if ("params" in data && data.params !== undefined) rpc.params = data.params;
  if ("result" in data && data.result !== undefined) rpc.result = data.result;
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
