import type { z } from "zod";
import {
  anthropicMessageResponseSchema,
  type AnthropicMessageResponse,
  type AnthropicResponseContent,
} from "../request/anthropic/schemas";
import {
  googleFunctionCallSchema,
  googleResponsePayloadSchema,
  googleResponseSchema,
  storedGoogleFunctionCallsSchema,
  type GoogleFunctionCallPayload,
  type GoogleResponse,
} from "../request/google/schemas";

/** Returns `value` as a plain non-array object, or `null`. 배열이 아닌 일반 객체이면 `value`, 아니면 `null`을 반환함. */
function toPlainObject(value: unknown): object | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value
    : null;
}

/** Reads an own property value from a plain object. 일반 객체에서 자체 속성 값을 읽음. */
function readOwnProp(source: object, key: string): unknown {
  if (!Object.hasOwn(source, key)) return undefined;
  for (const [entryKey, entryValue] of Object.entries(source)) {
    if (entryKey === key) return entryValue;
  }
  return undefined;
}

/** Checks that every key of a plain object belongs to `allowed`. 일반 객체의 모든 키가 `allowed`에 속하는지 확인함. */
function hasOnlyKeys(source: object, allowed: ReadonlySet<string>): boolean {
  for (const key of Object.keys(source)) {
    if (!allowed.has(key)) return false;
  }
  return true;
}

const ANTHROPIC_CONTENT_KEYS = new Set([
  "type",
  "text",
  "thinking",
  "id",
  "name",
  "input",
]);

/** Hydrates optional plain-object `input` onto parsed Anthropic content blocks. 파싱된 Anthropic 콘텐츠 블록에 선택적 일반 객체 `input`을 복원함. */
function hydrateAnthropicContentInputs(
  rawContent: unknown,
  parsedContent: AnthropicResponseContent[] | undefined,
): boolean {
  if (!parsedContent) return true;
  if (!Array.isArray(rawContent)) return false;
  for (let i = 0; i < parsedContent.length; i++) {
    const rawBlock = toPlainObject(rawContent[i]);
    if (!rawBlock || !hasOnlyKeys(rawBlock, ANTHROPIC_CONTENT_KEYS)) {
      return false;
    }
    const rawInput = readOwnProp(rawBlock, "input");
    if (rawInput === undefined) continue;
    const plainInput = toPlainObject(rawInput);
    if (!plainInput) return false;
    parsedContent[i].input = plainInput;
  }
  return true;
}

/**
 * Parses an untrusted Anthropic Messages response payload and preserves opaque tool-use `input` objects.
 * 신뢰할 수 없는 Anthropic Messages 응답 페이로드를 파싱하고 불투명 tool-use `input` 객체를 보존함.
 *
 * @param value - Raw response payload. 원시 응답 페이로드.
 * @returns Parsed response, or `null` when invalid. 파싱된 응답, 유효하지 않으면 `null`.
 */
export function parseAnthropicMessageResponse(
  value: unknown,
): AnthropicMessageResponse | null {
  const rawObj = toPlainObject(value);
  if (!rawObj) return null;
  const parsed = anthropicMessageResponseSchema.safeParse(rawObj);
  if (!parsed.success) return null;
  const result: AnthropicMessageResponse = parsed.data;
  if (!hydrateAnthropicContentInputs(readOwnProp(rawObj, "content"), result.content)) {
    return null;
  }
  return result;
}

/**
 * Parses an Anthropic response payload and returns the serialized raw text when invalid.
 * Anthropic 응답 페이로드를 파싱하고 유효하지 않으면 직렬화된 원본 텍스트를 반환함.
 *
 * @param value - Raw response payload. 원시 응답 페이로드.
 * @returns Parsed response or `null` alongside raw text. 파싱된 응답 또는 `null`과 원본 텍스트.
 */
export function parseAnthropicResponseWithRaw(value: unknown): {
  parsed: AnthropicMessageResponse | null;
  rawText: string;
} {
  const parsed = parseAnthropicMessageResponse(value);
  if (parsed) return { parsed, rawText: "" };
  return { parsed: null, rawText: JSON.stringify(value) };
}

const GOOGLE_FUNCTION_CALL_KEYS = new Set(["id", "name", "args"]);

/** Hydrates `args` (`object | null`) on one parsed Google function call. 파싱된 Google 함수 호출 하나에 `args` (`object | null`)를 복원함. */
function hydrateOneGoogleCall(
  rawCallValue: unknown,
  parsedCall: GoogleFunctionCallPayload,
): boolean {
  const rawCall = toPlainObject(rawCallValue);
  if (!rawCall || !hasOnlyKeys(rawCall, GOOGLE_FUNCTION_CALL_KEYS)) {
    return false;
  }
  const rawArgs = readOwnProp(rawCall, "args");
  if (rawArgs === undefined || rawArgs === null) {
    parsedCall.args = null;
    return true;
  }
  const plainArgs = toPlainObject(rawArgs);
  if (!plainArgs) return false;
  parsedCall.args = plainArgs;
  return true;
}

/** Hydrates `functionCall.args` on one candidate's parsed parts list. 후보 하나의 파싱된 파트 목록에서 `functionCall.args`를 복원함. */
function hydrateGoogleCandidateParts(
  rawCandidateValue: unknown,
  parsedParts: NonNullable<
    NonNullable<GoogleResponse["candidates"]>[number]["content"]
  >["parts"],
): boolean {
  if (!parsedParts) return true;
  const rawCandidate = toPlainObject(rawCandidateValue);
  const rawContent = rawCandidate
    ? toPlainObject(readOwnProp(rawCandidate, "content"))
    : null;
  const rawParts = rawContent ? readOwnProp(rawContent, "parts") : undefined;
  if (!Array.isArray(rawParts)) return false;

  for (let j = 0; j < parsedParts.length; j++) {
    const parsedCall = parsedParts[j].functionCall;
    if (!parsedCall) continue;
    const rawPart = toPlainObject(rawParts[j]);
    if (
      !rawPart ||
      !hydrateOneGoogleCall(readOwnProp(rawPart, "functionCall"), parsedCall)
    ) {
      return false;
    }
  }
  return true;
}

/** Hydrates `functionCall.args` on one parsed Google response object. 파싱된 Google 응답 객체 하나에서 `functionCall.args`를 복원함. */
function hydrateGoogleResponse(
  rawRespValue: unknown,
  parsedResp: GoogleResponse,
): boolean {
  const rawResp = toPlainObject(rawRespValue);
  if (!rawResp) return false;
  const parsedCandidates = parsedResp.candidates;
  if (!parsedCandidates) return true;
  const rawCandidates = readOwnProp(rawResp, "candidates");
  if (!Array.isArray(rawCandidates)) return false;

  for (let i = 0; i < parsedCandidates.length; i++) {
    if (
      !hydrateGoogleCandidateParts(
        rawCandidates[i],
        parsedCandidates[i].content?.parts,
      )
    ) {
      return false;
    }
  }
  return true;
}

/** Converts a Zod-parsed Google response into a hydratable `GoogleResponse` with `args: null` defaults. Zod 파싱 Google 응답을 `args: null` 기본값이 있는 복원 가능 `GoogleResponse`로 변환함. */
function toHydratableGoogleResponse(
  parsed: z.infer<typeof googleResponseSchema>,
): GoogleResponse {
  return {
    ...parsed,
    candidates: parsed.candidates?.map((candidate) => ({
      content: candidate.content
        ? {
            parts: candidate.content.parts?.map((part) => ({
              ...part,
              functionCall: part.functionCall
                ? { ...part.functionCall, args: null }
                : undefined,
            })),
          }
        : undefined,
    })),
  };
}

/**
 * Parses an untrusted Google Gemini response payload (single object or array) while preserving `functionCall.args`.
 * `functionCall.args`를 보존하며 신뢰할 수 없는 Google Gemini 응답 페이로드(단일 객체 또는 배열)를 파싱함.
 *
 * @param value - Raw response payload. 원시 응답 페이로드.
 * @returns Parsed response or array, or `null` when invalid. 파싱된 응답 또는 배열, 유효하지 않으면 `null`.
 */
export function parseGoogleResponsePayload(
  value: unknown,
): GoogleResponse | GoogleResponse[] | null {
  const parsed = googleResponsePayloadSchema.safeParse(value);
  if (!parsed.success) return null;
  if (Array.isArray(parsed.data)) {
    if (!Array.isArray(value)) return null;
    const responses: GoogleResponse[] = parsed.data.map(
      toHydratableGoogleResponse,
    );
    for (let i = 0; i < responses.length; i++) {
      if (!hydrateGoogleResponse(value[i], responses[i])) return null;
    }
    return responses;
  }
  const single = toHydratableGoogleResponse(parsed.data);
  return hydrateGoogleResponse(value, single) ? single : null;
}

/**
 * Reads a Fetch JSON response as a Google Gemini response payload alongside its serialized raw text.
 * Fetch JSON 응답을 Google Gemini 응답 페이로드와 직렬화된 원본 텍스트로 함께 읽음.
 *
 * @param response - Fetch response object. Fetch 응답 객체.
 * @returns Parsed payload (or `null`) and raw serialized JSON text. 파싱된 페이로드(또는 `null`)와 직렬화된 원본 JSON 텍스트.
 */
export async function readGoogleResponseWithRaw(
  response: Pick<Response, "json">,
): Promise<{
  parsed: GoogleResponse | GoogleResponse[] | null;
  rawText: string;
}> {
  const rawJson: unknown = await response.json();
  return {
    parsed: parseGoogleResponsePayload(rawJson),
    rawText: JSON.stringify(rawJson),
  };
}

/**
 * Parses a single Google Gemini SSE chunk JSON string while preserving `functionCall.args`.
 * `functionCall.args`를 보존하며 단일 Google Gemini SSE 청크 JSON 문자열을 파싱함.
 *
 * @param dataStr - Raw JSON chunk text. 원시 JSON 청크 텍스트.
 * @returns Parsed Google response, or `null` when invalid. 파싱된 Google 응답, 유효하지 않으면 `null`.
 */
export function parseGoogleResponseText(dataStr: string): GoogleResponse | null {
  try {
    const raw: unknown = JSON.parse(dataStr);
    const parsed = googleResponseSchema.safeParse(raw);
    if (!parsed.success) return null;
    const response = toHydratableGoogleResponse(parsed.data);
    return hydrateGoogleResponse(raw, response) ? response : null;
  } catch {
    return null;
  }
}

/**
 * Parses a JSON string of stored Google function calls while preserving `args`.
 * `args`를 보존하며 저장된 Google 함수 호출 JSON 문자열을 파싱함.
 *
 * @param rawText - Raw JSON array text. 원시 JSON 배열 텍스트.
 * @returns Validated function call array, or empty array on failure. 검증된 함수 호출 배열, 실패 시 빈 배열.
 */
export function parseStoredGoogleFunctionCallsText(
  rawText: string | undefined,
): GoogleFunctionCallPayload[] {
  try {
    const raw: unknown = JSON.parse(rawText || "[]");
    const parsed = storedGoogleFunctionCallsSchema.safeParse(raw);
    if (!parsed.success || !Array.isArray(raw)) return [];
    const calls: GoogleFunctionCallPayload[] = parsed.data.map((item) => ({
      ...item,
      args: null,
    }));
    for (let i = 0; i < calls.length; i++) {
      if (!hydrateOneGoogleCall(raw[i], calls[i])) return [];
    }
    return calls;
  } catch {
    return [];
  }
}

export { googleFunctionCallSchema };
