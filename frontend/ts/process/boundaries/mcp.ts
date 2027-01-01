import { z } from "zod";
import { safeParseJsonWithSchema } from "@risuai/protocol/boundaries/json.ts";

/**
 * Concrete JSON-RPC 2.0 params payloads sent by the MCP client.
 * MCP 클라이언트가 전송하는 구체적인 JSON-RPC 2.0 params 페이로드.
 */
export type McpRpcParams =
  | {
      protocolVersion: string;
      capabilities: Record<string, never>;
      clientInfo: { name: string; version: string };
    }
  | { name: string }
  | { cursor?: string }
  | { name: string; arguments: object | null }
  | Record<string, never>
  | null;

/**
 * Normalized JSON-RPC 2.0 error object carrying opaque `data` as JSON text.
 * 불투명 `data`를 JSON 텍스트로 보관하는 정규화된 JSON-RPC 2.0 오류 객체.
 */
export type McpRpcError = {
  code: number;
  message: string;
  dataJson?: string;
};

/**
 * JSON-RPC 2.0 message exchanged with MCP transports.
 * MCP 전송 계층과 주고받는 JSON-RPC 2.0 메시지.
 */
export type JsonRPC = {
  jsonrpc: "2.0";
  id?: number | string;
  method?: string;
  params?: McpRpcParams;
  resultJson?: string;
  error?: McpRpcError;
};

const rpcErrorMetaSchema = z.object({
  code: z.number(),
  message: z.string(),
});

const rpcEnvelopeMetaSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).nullish(),
  method: z.string().nullish(),
});

/** Reads an own property from a plain object. 일반 객체에서 자체 속성을 읽음. */
function readOwnProp(source: object, key: string): unknown {
  if (!Object.hasOwn(source, key)) return undefined;
  for (const [entryKey, entryValue] of Object.entries(source)) {
    if (entryKey === key) return entryValue;
  }
  return undefined;
}

/** Parses an optional JSON-RPC error object at the boundary. 경계에서 선택적 JSON-RPC 오류 객체를 파싱함. */
function parseRpcError(rawError: unknown): McpRpcError | undefined | null {
  if (rawError === undefined || rawError === null) return undefined;
  const meta = rpcErrorMetaSchema.safeParse(rawError);
  if (!meta.success || typeof rawError !== "object") return null;
  const error: McpRpcError = {
    code: meta.data.code,
    message: meta.data.message,
  };
  const rawData = readOwnProp(rawError, "data");
  if (rawData !== undefined) error.dataJson = JSON.stringify(rawData);
  return error;
}

/** Copies validated optional envelope fields (`id`, `method`, `resultJson`, `error`) onto a `JsonRPC` object. 검증된 선택적 봉투 필드(`id`, `method`, `resultJson`, `error`)를 `JsonRPC` 객체에 복사함. */
function assignRpcFields(
  rpc: JsonRPC,
  meta: z.infer<typeof rpcEnvelopeMetaSchema>,
  rawValue: object,
  error: McpRpcError | undefined,
): void {
  if (meta.id !== undefined && meta.id !== null) rpc.id = meta.id;
  if (meta.method !== undefined && meta.method !== null) {
    rpc.method = meta.method;
  }
  const rawResult = readOwnProp(rawValue, "result");
  if (rawResult !== undefined) rpc.resultJson = JSON.stringify(rawResult);
  if (error !== undefined) rpc.error = error;
}

/**
 * Parses an untrusted boundary value into a {@link JsonRPC} message.
 * 신뢰할 수 없는 경계 값을 {@link JsonRPC} 메시지로 파싱함.
 *
 * @param value - Raw decoded RPC message. 원시 디코딩된 RPC 메시지.
 * @returns Parsed `JsonRPC` message, or `null` when invalid. 파싱된 `JsonRPC` 메시지 또는 유효하지 않으면 `null`.
 */
export function parseRpcMessage(value: unknown): JsonRPC | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const meta = rpcEnvelopeMetaSchema.safeParse(value);
  if (!meta.success) return null;
  const error = parseRpcError(readOwnProp(value, "error"));
  if (error === null) return null;

  const rpc: JsonRPC = { jsonrpc: "2.0" };
  assignRpcFields(rpc, meta.data, value, error);
  return rpc;
}

/**
 * Parses raw JSON text into a {@link JsonRPC} message.
 * 원시 JSON 텍스트를 {@link JsonRPC} 메시지로 파싱함.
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

/**
 * Reads a Fetch JSON response and parses it into a {@link JsonRPC} message.
 * Fetch JSON 응답을 읽어 {@link JsonRPC} 메시지로 파싱함.
 *
 * @param response - Fetch response object. Fetch 응답 객체.
 * @returns Parsed `JsonRPC` message, or `null` when invalid. 파싱된 `JsonRPC` 메시지 또는 유효하지 않으면 `null`.
 */
export async function readRpcResponse(
  response: Pick<Response, "json">,
): Promise<JsonRPC | null> {
  try {
    const raw: unknown = await response.json();
    return parseRpcMessage(raw);
  } catch {
    return null;
  }
}

/**
 * Validates a serialized JSON-RPC `resultJson` string against a concrete schema.
 * 직렬화된 JSON-RPC `resultJson` 문자열을 구체 스키마로 검증함.
 *
 * @param resultJson - Serialized result JSON text. 직렬화된 결과 JSON 텍스트.
 * @param schema - Concrete Zod schema. 구체 Zod 스키마.
 * @returns Zod safeParse result, or `null` when absent or invalid JSON. Zod safeParse 결과, 없거나 잘못된 JSON이면 `null`.
 */
export function parseMcpRpcResult<T>(
  resultJson: string | undefined,
  schema: z.ZodType<T>,
): z.ZodSafeParseResult<T> | null {
  if (resultJson === undefined) return null;
  return safeParseJsonWithSchema(resultJson, schema);
}

/**
 * Decodes serialized tool-call arguments JSON into a plain object or `null`.
 * 직렬화된 도구 호출 인자 JSON을 일반 객체 또는 `null`로 디코딩함.
 *
 * @param argsJson - Serialized JSON arguments string. 직렬화된 JSON 인자 문자열.
 * @returns Plain object, or `null` when absent or non-object. 일반 객체, 없거나 객체가 아니면 `null`.
 */
export function parseToolArgsObjectOrNull(
  argsJson: string | undefined,
): object | null {
  if (!argsJson) return null;
  try {
    const raw: unknown = JSON.parse(argsJson);
    if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw;
    return null;
  } catch {
    return null;
  }
}

/**
 * Builds the `tools/call` params object from a tool name and serialized JSON arguments.
 * 도구 이름과 직렬화된 JSON 인자로 `tools/call` params 객체를 생성함.
 *
 * @param toolName - MCP tool name. MCP 도구 이름.
 * @param argsJson - Serialized JSON arguments string. 직렬화된 JSON 인자 문자열.
 * @returns Typed `tools/call` params payload. 타입 지정된 `tools/call` params 페이로드.
 */
export function buildToolsCallParams(
  toolName: string,
  argsJson: string | undefined,
): { name: string; arguments: object | null } {
  return {
    name: toolName,
    arguments: parseToolArgsObjectOrNull(argsJson),
  };
}

/**
 * Parses serialized tool arguments JSON against a concrete Zod schema, defaulting absent/null input to `{}`.
 * 직렬화된 도구 인자 JSON을 구체 Zod 스키마로 파싱하며, 없거나 null인 입력은 `{}`로 기본 처리함.
 *
 * @param argsJson - Serialized JSON arguments string. 직렬화된 JSON 인자 문자열.
 * @param schema - Concrete Zod schema. 구체 Zod 스키마.
 * @returns Validated tool arguments. 검증된 도구 인자.
 */
export function parseToolArgsWithSchema<T>(
  argsJson: string | undefined,
  schema: z.ZodType<T>,
): T {
  if (argsJson === undefined) return schema.parse({});
  const raw: unknown = JSON.parse(argsJson);
  if (raw === null) return schema.parse({});
  return schema.parse(raw);
}

/**
 * Safely parses serialized tool arguments JSON against a concrete Zod schema.
 * 직렬화된 도구 인자 JSON을 구체 Zod 스키마로 안전하게 파싱함.
 *
 * @param argsJson - Serialized JSON arguments string. 직렬화된 JSON 인자 문자열.
 * @param schema - Concrete Zod schema. 구체 Zod 스키마.
 * @returns Zod safeParse result, or `null` on invalid JSON syntax. Zod safeParse 결과, 잘못된 JSON 구문 시 `null`.
 */
export function safeParseToolArgsWithSchema<T>(
  argsJson: string | undefined,
  schema: z.ZodType<T>,
): z.ZodSafeParseResult<T> | null {
  if (argsJson === undefined) return schema.safeParse({});
  try {
    const raw: unknown = JSON.parse(argsJson);
    return schema.safeParse(raw === null ? {} : raw);
  } catch {
    return null;
  }
}

/**
 * Serializes a tool arguments object to JSON text for MCP invocation and history storage.
 * MCP 호출 및 기록 저장을 위해 도구 인자 객체를 JSON 텍스트로 직렬화함.
 *
 * @param value - Tool arguments object or `null`. 도구 인자 객체 또는 `null`.
 * @returns JSON string, or `undefined` when absent. JSON 문자열, 없으면 `undefined`.
 */
export function serializeToolArgs(
  value: object | null | undefined,
): string | undefined {
  if (value === undefined) return undefined;
  return JSON.stringify(value);
}

/**
 * Injects a default `id` field into serialized JSON object arguments when `id` is absent or empty.
 * `id`가 없거나 비어 있을 때 직렬화된 JSON 객체 인자에 기본 `id` 필드를 주입함.
 *
 * @param argsJson - Serialized JSON arguments string. 직렬화된 JSON 인자 문자열.
 * @param defaultId - Default character identifier. 기본 캐릭터 식별자.
 * @returns Updated JSON arguments string, or the original string unchanged. 갱신된 JSON 인자 문자열 또는 원본 문자열.
 */
export function injectDefaultIdInArgsJson(
  argsJson: string | undefined,
  defaultId: string | undefined,
): string | undefined {
  if (!defaultId) return argsJson;
  if (argsJson === undefined) return JSON.stringify({ id: defaultId });
  try {
    const raw: unknown = JSON.parse(argsJson);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return argsJson;
    const existingId = readOwnProp(raw, "id");
    if (typeof existingId === "string" && existingId.length > 0) {
      return argsJson;
    }
    return JSON.stringify({ ...raw, id: defaultId });
  } catch {
    return argsJson;
  }
}

/**
 * Normalizes a persisted `localforage` tool-call argument value (string or legacy object) into JSON text.
 * 저장된 `localforage` 도구 호출 인자 값(문자열 또는 레거시 객체)을 JSON 텍스트로 정규화함.
 *
 * @param value - Persisted `arg` field. 저장된 `arg` 필드.
 * @returns Serialized JSON string, or `undefined`. 직렬화된 JSON 문자열 또는 `undefined`.
 */
export function normalizeStoredToolCallArg(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}
