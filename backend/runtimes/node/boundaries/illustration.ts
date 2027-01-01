import { z } from "zod";
import { measureJsonPayloadBytes } from "./json.ts";
import {
  illustrationActionSchema,
  illustrationTargetSchema,
  type IllustrationAction,
  type IllustrationTagRequest,
  type IllustrationTarget,
} from "../../../../shared/protocol/src/illustration.ts";
import type { ImageGenerationResponseData } from "../../../../shared/protocol/src/imageGeneration.ts";

const FORBIDDEN_SUBMODEL_HEADERS_REGEX =
  /^(host|connection|content-length|risu-auth|x-risu-client-id)$/i;
const HEADER_NEWLINE_REGEX = /[\r\n]/;
const MAX_TAG_REQUEST_BYTES = 16 * 1024 * 1024;

const tagRequestHeadersSchema = z
  .record(z.string(), z.string())
  .nullable()
  .optional();

const tagRequestEnvelopeSchema = z.strictObject({
  url: z.string(),
  headers: tagRequestHeadersSchema,
  body: z.string(),
});

/** Parsed tag request envelope before header sanitization. 헤더 정제 전 파싱된 태그 요청 봉투. */
export type ParsedIllustrationTagRequest = z.infer<
  typeof tagRequestEnvelopeSchema
>;

const illustrationJobInputSchema = illustrationTargetSchema.extend({
  version: z.number().int().min(1),
  action: illustrationActionSchema.optional(),
  tagRequest: tagRequestEnvelopeSchema.optional(),
  selectedImageId: z.string().optional(),
});

const retryBodySchema = illustrationJobInputSchema.partial();

/** Partial retry body returned by the retry route normalizer. retry 라우트 정규화 함수가 반환하는 부분 재시도 본문. */
export type IllustrationRetryBody = z.infer<typeof retryBodySchema>;

/** Parsed illustration job acceptance input. 파싱된 삽화 작업 접수 입력. */
export interface ParsedIllustrationJobInput {
  target: IllustrationTarget;
  version: number;
  action?: IllustrationAction;
  tagRequest: ParsedIllustrationTagRequest | undefined;
  selectedImageId?: string;
}

/**
 * Validates target, version, and action of an illustration acceptance request.
 * 삽화 접수 요청의 대상, 버전, 액션을 검증한다.
 *
 * @param raw - Untrusted job acceptance payload. 신뢰할 수 없는 작업 접수 페이로드.
 * @returns Validated job input. 검증된 작업 입력.
 */
export function parseIllustrationJobInput(
  raw: unknown,
): ParsedIllustrationJobInput {
  const parsed = illustrationJobInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw new TypeError("Invalid illustration request");
  }
  const {
    characterId,
    chatId,
    messageId,
    illustrationId,
    version,
    action,
    tagRequest,
    selectedImageId,
  } = parsed.data;
  return {
    target: { characterId, chatId, messageId, illustrationId },
    version,
    action,
    tagRequest,
    selectedImageId,
  };
}

/**
 * Ensures the retry-route body carries an illustration action, defaulting to `"retry"`.
 * retry 라우트 본문에 삽화 액션을 보장하며 기본값은 `"retry"`로 설정한다.
 *
 * @param body - Untrusted retry request body. 신뢰할 수 없는 재시도 요청 본문.
 * @returns Retry body with action populated. 액션이 채워진 재시도 본문.
 */
export function withIllustrationRetryAction(
  body: unknown,
): IllustrationRetryBody {
  const parsed = retryBodySchema.safeParse(body);
  if (!parsed.success) {
    return { action: "retry" };
  }
  return { ...parsed.data, action: parsed.data.action ?? "retry" };
}

function parseTagRequestHeaders(
  value: Record<string, string> | null | undefined,
): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (value === undefined || value === null) return headers;
  for (const [key, text] of Object.entries(value)) {
    if (HEADER_NEWLINE_REGEX.test(`${key}${text}`)) {
      throw new TypeError("Invalid submodel header");
    }
    if (!FORBIDDEN_SUBMODEL_HEADERS_REGEX.test(key)) {
      headers[key.toLowerCase()] = text;
    }
  }
  return headers;
}

/**
 * Deferred illustration acceptance input that keeps raw JSON behind the boundary.
 * 원시 JSON을 경계 안쪽에 유지하는 지연 파싱 삽화 접수 입력.
 */
export interface PreparedIllustrationAcceptance {
  readonly requestBytes: number;
  parse(): ParsedIllustrationJobInput;
}

/**
 * Wraps an untrusted illustration request body so queue limits can run before schema parsing.
 * 스키마 파싱 전에 큐 한도를 검사할 수 있도록 신뢰할 수 없는 삽화 요청 본문을 감싼다.
 *
 * @param body - Untrusted HTTP JSON request body. 신뢰할 수 없는 HTTP JSON 요청 본문.
 * @param isRetry - Whether to default `action` to `"retry"`. `action` 기본값을 `"retry"`로 둘지 여부.
 * @returns Byte size and deferred parser. 바이트 크기와 지연 파서.
 */
export function prepareIllustrationAcceptance(
  body: unknown,
  isRetry: boolean,
): PreparedIllustrationAcceptance {
  const input = isRetry ? withIllustrationRetryAction(body) : body;
  return {
    requestBytes: measureJsonPayloadBytes(input),
    parse: () => parseIllustrationJobInput(input),
  };
}

/** Parses and normalizes a tag-request JSON body string, forcing `stream: false` when present. 태그 요청 JSON 본문 문자열을 파싱·정규화하며 `stream`이 있으면 `false`로 강제한다. */
function normalizeTagRequestBodyJson(rawBody: string): string {
  let decoded: unknown;
  try {
    decoded = JSON.parse(rawBody);
  } catch {
    throw new TypeError("Invalid submodel request");
  }
  if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
    throw new TypeError("Invalid submodel request");
  }
  if (!Object.hasOwn(decoded, "stream")) return rawBody;
  const parts: string[] = [];
  for (const [key, val] of Object.entries(decoded)) {
    const encoded = key === "stream" ? "false" : JSON.stringify(val);
    parts.push(`${JSON.stringify(key)}:${encoded}`);
  }
  return `{${parts.join(",")}}`;
}

/**
 * Parses the optional prepared submodel request from untrusted input.
 * 외부 입력에서 선택적 보조 모델 요청을 파싱한다.
 *
 * @param value - Raw `tagRequest` field. 원시 `tagRequest` 필드.
 * @returns Prepared request, or `undefined` when absent. 준비된 요청, 없으면 `undefined`.
 */
export function parseTagRequest(
  value: unknown,
): IllustrationTagRequest | undefined {
  if (value === undefined) return undefined;
  const parsed = tagRequestEnvelopeSchema.safeParse(value);
  if (!parsed.success) {
    throw new TypeError("Invalid submodel request");
  }
  const body = normalizeTagRequestBodyJson(parsed.data.body);
  const headers = parseTagRequestHeaders(parsed.data.headers);
  const request: IllustrationTagRequest = {
    url: parsed.data.url,
    headers,
    body,
  };
  if (Buffer.byteLength(JSON.stringify(request)) > MAX_TAG_REQUEST_BYTES) {
    throw new TypeError("Submodel request exceeds 16 MiB");
  }
  return request;
}

const echoBodySchema = z.strictObject({
  delayMs: z.union([z.number(), z.string()]).optional(),
  message: z.string().optional(),
});

/**
 * Extracts delay and message from an Echo tag-request body.
 * Echo 태그 요청 본문에서 지연 시간과 메시지를 추출한다.
 *
 * @param body - Untrusted Echo body (serialized JSON string or decoded object). 신뢰할 수 없는 Echo 본문(직렬화된 JSON 문자열 또는 디코딩 객체).
 * @returns Normalized delay (ms) and message text. 정규화된 지연(ms)과 메시지 문자열.
 */
export function parseEchoBody(body: unknown): {
  delayMs: number;
  message: string;
} {
  let candidate: unknown = body;
  if (typeof body === "string") {
    try {
      candidate = JSON.parse(body);
    } catch {
      candidate = undefined;
    }
  }
  const parsed = echoBodySchema.safeParse(candidate);
  const delayMs = Number(parsed.success ? parsed.data.delayMs : undefined) || 0;
  const message = parsed.success ? parsed.data.message : undefined;
  return { delayMs, message: message ?? "Echo Message" };
}

const textValueSchema = z.union([z.string(), z.number(), z.boolean()]);
type TextValue = z.infer<typeof textValueSchema>;

const outputTextPartSchema = z.strictObject({
  type: z.literal("output_text"),
  text: textValueSchema.optional(),
});

const responseBlockSchema = z.strictObject({
  type: z.string().optional(),
  thought: z.boolean().optional(),
  text: textValueSchema.optional(),
  content: z.array(outputTextPartSchema).optional(),
});
type ResponseBlock = z.infer<typeof responseBlockSchema>;

const responseContentSchema = z.union([
  textValueSchema,
  z.array(responseBlockSchema),
]);
type ResponseContent = z.infer<typeof responseContentSchema>;

const tagResponseChoiceSchema = z.strictObject({
  message: z
    .strictObject({ content: responseContentSchema.optional() })
    .optional(),
  text: responseContentSchema.optional(),
});

const tagResponseTextItemSchema = z.strictObject({
  text: textValueSchema.optional(),
});

const tagResponseCandidateSchema = z.strictObject({
  content: z
    .strictObject({ parts: z.array(responseBlockSchema).optional() })
    .optional(),
});

const tagResponseSchema = z.strictObject({
  choices: z.array(tagResponseChoiceSchema).optional(),
  message: z
    .strictObject({ content: responseContentSchema.optional() })
    .optional(),
  output_text: textValueSchema.optional(),
  text: textValueSchema.optional(),
  output: responseContentSchema.optional(),
  results: z.array(tagResponseTextItemSchema).optional(),
  generations: z.array(tagResponseTextItemSchema).optional(),
  data: z.array(responseContentSchema).optional(),
  content: responseContentSchema.optional(),
  candidates: z.array(tagResponseCandidateSchema).optional(),
});
type ParsedTagResponse = z.infer<typeof tagResponseSchema>;

const responseBlocksSchema = z.array(responseBlockSchema);

function extractBlockText(block: ResponseBlock): string | null {
  if (block.type === "thinking" || block.thought) return null;
  if (block.text !== undefined) return String(block.text);
  if (!block.content) return "";
  return block.content.flatMap((part) => [String(part.text ?? "")]).join("\n");
}

function firstText(
  items: readonly { text?: TextValue }[] | undefined,
): TextValue | undefined {
  return items?.at(0)?.text;
}

function firstCandidate(data: ParsedTagResponse): ResponseContent | undefined {
  const firstChoice = data.choices?.at(0);
  const candidates: (ResponseContent | undefined)[] = [
    firstChoice?.message?.content,
    firstChoice?.text,
    data.message?.content,
    data.output_text,
    data.text,
    data.output,
    firstText(data.results),
    firstText(data.generations),
    data.data?.at(0),
  ];
  return candidates.find((item) => item !== undefined);
}

function resolveBlocks(
  data: ParsedTagResponse,
  candidate: ResponseContent | undefined,
): ResponseBlock[] | null {
  const raw = Array.isArray(candidate)
    ? candidate
    : (data.content ?? data.candidates?.at(0)?.content?.parts);
  const parsed = responseBlocksSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * Validates a decoded image-generation provider JSON/binary payload at the boundary.
 * 디코딩된 이미지 생성 제공자 JSON/바이너리 페이로드를 경계에서 검증한다.
 *
 * @param data - Decoded provider payload. 디코딩된 제공자 페이로드.
 * @returns Typed provider response data. 타입이 검증된 제공자 응답 데이터.
 */
export function parseImageGenerationResponseData(
  data: unknown,
): ImageGenerationResponseData {
  if (
    data === null ||
    data === undefined ||
    typeof data === "string" ||
    typeof data === "number" ||
    typeof data === "boolean" ||
    data instanceof Uint8Array ||
    typeof data === "object"
  ) {
    return data;
  }
  throw new TypeError("Unsupported image generation response payload");
}

/**
 * Extracts tag text from supported provider response shapes, excluding thinking blocks.
 * 지원하는 제공자 응답 형식에서 사고 블록을 제외한 태그 텍스트를 추출한다.
 *
 * @param data - Parsed JSON response from the submodel. 보조 모델의 파싱된 JSON 응답.
 * @returns Joined visible text. 합쳐진 표시 텍스트.
 */
export function decodeIllustrationTagResponse(data: unknown): string {
  const parsed = tagResponseSchema.safeParse(data);
  if (!parsed.success) {
    throw new Error("The submodel returned no image tags");
  }
  const result = firstCandidate(parsed.data);
  if (typeof result === "string") return result;
  const blocks = resolveBlocks(parsed.data, result);
  if (!blocks) {
    throw new Error("The submodel returned no image tags");
  }
  const texts: string[] = [];
  for (const block of blocks) {
    const text = extractBlockText(block);
    if (text !== null) texts.push(text);
  }
  return texts.join("\n");
}
