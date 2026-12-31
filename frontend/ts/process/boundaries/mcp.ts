import { z } from "zod";
import type { JsonRPC } from "../mcp/mcplib";

export type JsonRpcPayload =
  | string
  | number
  | boolean
  | null
  | JsonRpcPayload[]
  | { [key: string]: JsonRpcPayload };

export const jsonRpcPayloadSchema: z.ZodType<JsonRpcPayload> = z.lazy(() =>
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

export const rpcMessageSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).nullish(),
  method: z.string().nullish(),
  params: jsonRpcPayloadSchema.optional(),
  result: jsonRpcPayloadSchema.optional(),
  error: rpcErrorSchema.nullish(),
});

type ParsedRpcError = z.infer<typeof rpcErrorSchema>;
type ParsedRpcMessage = z.infer<typeof rpcMessageSchema>;

/**
 * Normalizes a validated JSON-RPC error payload into the internal `JsonRPC` error shape.
 * 검증된 JSON-RPC 오류 페이로드를 내부 `JsonRPC` 오류 형태로 정규화함.
 */
function buildRpcError(
  value: ParsedRpcError | null | undefined,
): JsonRPC["error"] | undefined {
  if (value === undefined || value === null) return undefined;
  const error: NonNullable<JsonRPC["error"]> = {
    code: value.code,
    message: value.message,
  };
  if (value.data !== undefined) error.data = value.data;
  return error;
}

/**
 * Copies optional `params`, `result`, and `error` fields onto a `JsonRPC` object.
 * 선택적 `params`, `result`, `error` 필드를 `JsonRPC` 객체에 복사함.
 */
function assignOptionalRpcPayloads(
  rpc: JsonRPC,
  data: ParsedRpcMessage,
): void {
  if (data.params !== undefined) rpc.params = data.params;
  if (data.result !== undefined) rpc.result = data.result;
  const error = buildRpcError(data.error);
  if (error !== undefined) rpc.error = error;
}

/**
 * Converts a Zod-validated JSON-RPC message into a `JsonRPC` object.
 * Zod로 검증된 JSON-RPC 메시지를 `JsonRPC` 객체로 변환함.
 *
 * @param data - Validated RPC message. 검증된 RPC 메시지.
 * @returns Normalized `JsonRPC` message. 정규화된 `JsonRPC` 메시지.
 */
export function buildRpcMessage(data: ParsedRpcMessage): JsonRPC {
  const rpc: JsonRPC = { jsonrpc: "2.0" };
  if (data.id !== undefined && data.id !== null) rpc.id = data.id;
  if (data.method !== undefined && data.method !== null) {
    rpc.method = data.method;
  }
  assignOptionalRpcPayloads(rpc, data);
  return rpc;
}

/**
 * Parses an untrusted boundary value into a `JsonRPC` message.
 * 신뢰할 수 없는 경계 값을 `JsonRPC` 메시지로 파싱함.
 *
 * @param value - Raw decoded RPC message. 원시 디코딩된 RPC 메시지.
 * @returns Parsed `JsonRPC` message, or `null` when invalid. 파싱된 `JsonRPC` 메시지 또는 유효하지 않으면 `null`.
 */
export function parseRpcMessage(value: unknown): JsonRPC | null {
  const parsed = rpcMessageSchema.safeParse(value);
  if (!parsed.success) return null;
  return buildRpcMessage(parsed.data);
}

/**
 * Parses raw JSON text into a `JsonRPC` message.
 * 원시 JSON 텍스트를 `JsonRPC` 메시지로 파싱함.
 *
 * @param text - Raw JSON text. 원시 JSON 텍스트.
 * @returns Parsed `JsonRPC` message, or `null` when invalid. 파싱된 `JsonRPC` 메시지 또는 유효하지 않으면 `null`.
 */
export function parseRpcFromText(text: string): JsonRPC | null {
  try {
    const raw: unknown = JSON.parse(text);
    return parseRpcMessage(raw);
  } catch {
    return null;
  }
}
