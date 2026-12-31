import { z } from "zod";
import { safeReadJsonResponseWithSchema } from "@risuai/protocol/boundaries/json.ts";

const hubEnvelopeMetaSchema = z.strictObject({
  additionalHTML: z.string().nullish(),
});

export interface ParsedHubListEnvelope<TCard> {
  additionalHTML?: string | null;
  cards: TCard[];
}

/**
 * Parses a hub list response body that may be either a bare card array or an
 * envelope containing optional `additionalHTML` and `cards` fields.
 * 단순 카드 배열이거나 선택적 `additionalHTML` 및 `cards` 필드를 담은
 * 허브 목록 응답 본문을 파싱함.
 *
 * @param response - Fetch response object. Fetch 응답 객체.
 * @param parseCards - Callback converting raw card array entries into typed cards. 원시 카드 배열 항목을 타입된 카드로 변환하는 콜백.
 * @returns Parsed envelope or `null` when invalid. 파싱된 엔벨로프 또는 유효하지 않을 때 `null`.
 */
export async function readHubListResponse<TCard>(
  response: Pick<Response, "json">,
  parseCards: (items: Iterable<object | null | undefined>) => TCard[],
): Promise<ParsedHubListEnvelope<TCard> | null> {
  const raw: unknown = await response.json();
  if (Array.isArray(raw)) {
    return { cards: parseCards(raw) };
  }
  if (raw === null || typeof raw !== "object") {
    return null;
  }
  return parseHubEnvelopeObject(raw, parseCards);
}

/**
 * Parses an object-shaped hub list envelope containing optional
 * `additionalHTML` and `cards` fields.
 * 선택적 `additionalHTML` 및 `cards` 필드를 담은 객체형 허브 목록
 * 엔벨로프를 파싱함.
 *
 * @param raw - Envelope object. 엔벨로프 객체.
 * @param parseCards - Callback converting raw card array entries into typed cards. 원시 카드 배열 항목을 타입된 카드로 변환하는 콜백.
 * @returns Parsed envelope or `null` when invalid. 파싱된 엔벨로프 또는 유효하지 않을 때 `null`.
 */
function parseHubEnvelopeObject<TCard>(
  raw: object,
  parseCards: (items: Iterable<object | null | undefined>) => TCard[],
): ParsedHubListEnvelope<TCard> | null {
  let cards: TCard[] = [];
  let hasAdditionalHtml = false;
  let additionalHTML: unknown;
  for (const [key, value] of Object.entries(raw)) {
    const entryValue: unknown = value;
    if (key === "cards") {
      if (entryValue === null || entryValue === undefined) {
        cards = [];
      } else if (Array.isArray(entryValue)) {
        cards = parseCards(entryValue);
      } else {
        return null;
      }
    } else if (key === "additionalHTML") {
      hasAdditionalHtml = true;
      additionalHTML = entryValue;
    } else {
      return null;
    }
  }
  const metaCandidate = hasAdditionalHtml ? { additionalHTML } : {};
  const metaParsed = hubEnvelopeMetaSchema.safeParse(metaCandidate);
  if (!metaParsed.success) return null;
  return { additionalHTML: metaParsed.data.additionalHTML, cards };
}

/**
 * Decodes msgpack bytes with `decoder` and validates the result with `schema`.
 * `decoder`로 msgpack 바이트를 디코딩하고 `schema`로 검증함.
 *
 * @param decoder - Msgpack decode function. msgpack 디코드 함수.
 * @param bytes - Raw msgpack bytes. 원시 msgpack 바이트.
 * @param schema - Concrete Zod schema. 구체 Zod 스키마.
 * @returns Zod safeParse result. Zod safeParse 결과.
 */
export function safeDecodeMsgpackWithSchema<T>(
  decoder: (data: Uint8Array) => unknown,
  bytes: Uint8Array,
  schema: z.ZodType<T>,
): z.ZodSafeParseResult<T> {
  const decoded: unknown = decoder(bytes);
  return schema.safeParse(decoded);
}

export { safeReadJsonResponseWithSchema };
