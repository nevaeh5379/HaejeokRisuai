import type { Context } from "hono";
import { IncomingMessage } from "node:http";
import { z } from "zod";
import {
  readJsonResponseWithSchema,
  safeParseJsonWithSchema,
  safeReadJsonResponseWithSchema,
} from "../../../../shared/protocol/boundaries/json.ts";

export { readJsonResponseWithSchema, safeReadJsonResponseWithSchema };

/**
 * Reads a Hono JSON request body and validates it with a Zod schema, returning `null` on failure.
 * Hono JSON 요청 본문을 읽어 Zod 스키마로 검증하며 실패 시 `null`을 반환한다.
 *
 * @param c - Hono context. Hono 컨텍스트.
 * @param schema - Concrete Zod schema. 구체 Zod 스키마.
 * @returns Validated value or `null`. 검증된 값 또는 `null`.
 */
export async function readHonoJson<T>(
  c: Context,
  schema: z.ZodType<T>,
): Promise<T | null> {
  try {
    const raw: unknown = await c.req.json();
    const parsed = schema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Reads a Hono JSON request body and returns its Zod `safeParse` result, or `null` when decoding fails.
 * Hono JSON 요청 본문을 읽어 Zod `safeParse` 결과를 반환하며 디코딩 실패 시 `null`을 반환한다.
 *
 * @param c - Hono context. Hono 컨텍스트.
 * @param schema - Concrete Zod schema. 구체 Zod 스키마.
 * @returns Zod safeParse result or `null`. Zod safeParse 결과 또는 `null`.
 */
export async function safeReadHonoJson<T>(
  c: Context,
  schema: z.ZodType<T>,
): Promise<z.ZodSafeParseResult<T> | null> {
  try {
    const raw: unknown = await c.req.json();
    return schema.safeParse(raw);
  } catch {
    return null;
  }
}

/**
 * Reads a Hono JSON request body and parses it with a schema, returning `undefined` on syntax failure.
 * Hono JSON 요청 본문을 읽어 스키마로 검증하며 구문 실패 시 `undefined`을 반환한다.
 *
 * @param c - Hono context. Hono 컨텍스트.
 * @param schema - Concrete Zod schema. 구체 Zod 스키마.
 * @returns Validated value or `undefined`. 검증된 값 또는 `undefined`.
 */
export async function readHonoJsonOrUndefined<T>(
  c: Context,
  schema: z.ZodType<T>,
): Promise<T | undefined> {
  const result = await readHonoJson(c, schema);
  return result === null ? undefined : result;
}

/**
 * Reads a Hono JSON request body with a schema and returns a 400 `Response` when invalid.
 * Hono JSON 요청 본문을 스키마로 읽고 올바르지 않으면 400 `Response`를 반환한다.
 *
 * @param c - Hono context. Hono 컨텍스트.
 * @param schema - Concrete Zod schema. 구체 Zod 스키마.
 * @returns Validated value or 400 Response. 검증된 값 또는 400 응답.
 */
export async function readHonoJsonOr400<T>(
  c: Context,
  schema: z.ZodType<T>,
): Promise<T | Response> {
  const parsed = await safeReadHonoJson(c, schema);
  if (parsed === null) {
    return c.json({ error: "Invalid JSON body" }, 400);
  }
  return parsed.success
    ? parsed.data
    : c.json({ error: z.prettifyError(parsed.error) }, 400);
}

/**
 * Reads a Hono JSON request body with a schema, returning the parsed value from `schema.parse(raw)`
 * (passing `null` when JSON decoding fails so schema validation fails consistently).
 * Hono JSON 요청 본문을 읽어 `schema.parse(raw)` 결과를 반환한다 (디코딩 실패 시 `null`을 전달해 스키마 오류로 통일한다).
 *
 * @param c - Hono context. Hono 컨텍스트.
 * @param schema - Concrete Zod schema. 구체 Zod 스키마.
 * @returns Validated value. 검증된 값.
 */
export async function parseHonoJsonOrNull<T>(
  c: Context,
  schema: z.ZodType<T>,
): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    raw = null;
  }
  return schema.parse(raw);
}

/**
 * Reads an optional JSON request body, treating an empty body as `{}`.
 * 선택적 JSON 요청 본문을 읽으며 빈 본문은 `{}`로 취급한다.
 *
 * @param c - Hono context. Hono 컨텍스트.
 * @param schema - Concrete Zod schema accepting `{}`. `{}`를 허용하는 구체 Zod 스키마.
 * @returns Validated value or 400 Response. 검증된 값 또는 400 응답.
 */
export async function readHonoJsonOrEmpty<T>(
  c: Context,
  schema: z.ZodType<T>,
): Promise<T | Response> {
  const rawText = await c.req.text();
  if (rawText.trim().length === 0) return schema.parse({});
  const parsed = safeParseJsonWithSchema(rawText, schema);
  if (parsed === null) {
    return c.json({ error: "Invalid JSON body" }, 400);
  }
  if (!parsed.success) {
    return c.json({ error: z.prettifyError(parsed.error) }, 400);
  }
  return parsed.data;
}

/**
 * Reads a Hono JSON body as an untrusted value and passes it to a boundary parser callback.
 * Hono JSON 본문을 신뢰할 수 없는 값으로 읽어 경계 파서 콜백에 전달한다.
 *
 * @param c - Hono context. Hono 컨텍스트.
 * @param consume - Boundary consumer receiving the decoded body. 디코딩된 본문을 받는 경계 소비자.
 * @returns Result returned by `consume`. `consume`의 반환 값.
 */
export async function withHonoJsonBody<T>(
  c: Context,
  consume: (body: unknown) => T | Promise<T>,
): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    raw = undefined;
  }
  return await consume(raw);
}

/**
 * Reads raw untrusted JSON from a Fetch `Response`.
 * Fetch `Response`에서 검증되지 않은 원시 JSON 값을 읽는다.
 *
 * @param response - Fetch response object. Fetch 응답 객체.
 * @returns Decoded JSON value. 디코딩된 JSON 값.
 */
export async function readUntrustedResponseJson(
  response: Pick<Response, "json">,
): Promise<unknown> {
  const raw: unknown = await response.json();
  return raw;
}

/**
 * Reads raw untrusted JSON from a Hono request, returning `undefined` on decode error.
 * Hono 요청에서 검증되지 않은 원시 JSON 값을 읽으며 디코딩 실패 시 `undefined`을 반환한다.
 *
 * @param c - Hono context. Hono 컨텍스트.
 * @returns Decoded JSON value or `undefined`. 디코딩된 JSON 값 또는 `undefined`.
 */
export async function readUntrustedHonoJson(c: Context): Promise<unknown> {
  try {
    const raw: unknown = await c.req.json();
    return raw;
  } catch {
    return undefined;
  }
}

/**
 * Extracts the raw HTTP/1 `IncomingMessage` from Hono `env` bindings.
 * Hono `env` 바인딩에서 원시 HTTP/1 `IncomingMessage`를 추출한다.
 *
 * @param c - Hono context. Hono 컨텍스트.
 * @returns IncomingMessage when present, otherwise `undefined`. 존재하면 `IncomingMessage`, 없으면 `undefined`.
 */
export function readIncomingMessage(c: Context): IncomingMessage | undefined {
  const env: unknown = c.env;
  if (typeof env !== "object" || env === null || !("incoming" in env)) {
    return undefined;
  }
  const incoming: unknown = env.incoming;
  return incoming instanceof IncomingMessage ? incoming : undefined;
}
