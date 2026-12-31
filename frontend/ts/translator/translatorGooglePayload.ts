import { z } from "zod";
import { parseJsonWithSchema } from "@risuai/protocol/boundaries/json.ts";

/**
 * Recursive metadata value allowed in trailing slots of Google Translate guest
 * endpoint array responses.
 * Google Translate 게스트 엔드포인트 배열 응답의 후속 슬롯에 허용되는
 * 재귀 메타데이터 값.
 */
type GoogleTranslateMeta =
  | string
  | number
  | boolean
  | null
  | GoogleTranslateMeta[];

const googleTranslateMetaSchema: z.ZodType<GoogleTranslateMeta> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(googleTranslateMetaSchema),
  ]),
);

/**
 * Zod schema validating the Google Translate guest endpoint JSON response.
 * Google Translate 게스트 엔드포인트 JSON 응답을 검증하는 Zod 스키마.
 */
const googleTranslateGuestResponseSchema = z.union([
  z.string(),
  z
    .tuple([
      z
        .array(z.tuple([z.string().nullable()]).rest(googleTranslateMetaSchema))
        .min(1),
    ])
    .rest(googleTranslateMetaSchema),
]);

/**
 * Validated Google Translate guest endpoint response payload.
 * 검증된 Google Translate 게스트 엔드포인트 응답 페이로드.
 */
export type GoogleTranslateGuestResponse = z.infer<
  typeof googleTranslateGuestResponseSchema
>;

/**
 * Fetches and validates JSON from the Google Translate guest endpoint,
 * returning `null` on transport, body-read, or non-OK HTTP failures while
 * keeping JSON/schema parsing outside so malformed payloads still fail fast.
 * Google Translate 게스트 엔드포인트에서 JSON을 가져와 검증하며,
 * 전송·본문 수신·비정상 HTTP 실패 시 `null`을 반환하고 JSON/스키마 파싱은
 * 외부에 두어 잘못된 페이로드는 즉시 실패하게 함.
 *
 * @param url - Guest endpoint URL. / 게스트 엔드포인트 URL.
 * @returns Validated response payload, or `null` when the request or body stream fails. / 검증된 응답 페이로드, 요청 또는 본문 스트림 실패 시 `null`.
 */
export async function fetchGoogleTranslatePayload(
  url: string,
): Promise<GoogleTranslateGuestResponse | null> {
  let response: Response;
  try {
    response = await fetch(url, { method: "GET" });
  } catch (error) {
    console.warn("[Translator] Google Translate fetch failed:", error);
    return null;
  }
  if (!response.ok) {
    console.warn("[Translator] Google Translate HTTP error:", response.status);
    return null;
  }
  let bodyText: string;
  try {
    bodyText = await response.text();
  } catch (error) {
    console.warn("[Translator] Google Translate body read failed:", error);
    return null;
  }
  return parseJsonWithSchema(bodyText, googleTranslateGuestResponseSchema);
}

/**
 * Extracts translated text from a validated Google Translate guest response.
 * 검증된 Google Translate 게스트 응답에서 번역 텍스트를 추출함.
 *
 * @param parsed - Validated response payload. / 검증된 응답 페이로드.
 * @returns Extracted translated text. / 추출된 번역 텍스트.
 */
export function formatGoogleTranslatePayload(
  parsed: GoogleTranslateGuestResponse,
): string {
  if (typeof parsed === "string") return parsed;

  const segments: string[] = [];
  for (const entry of parsed[0]) {
    const value = entry[0];
    if (typeof value === "string" && value.length > 0) segments.push(value);
  }

  return segments
    .join("")
    .replace(/\* ([^*]+)\*/g, "*$1*")
    .replace(/\*([^*]+) \*/g, "*$1*");
}
