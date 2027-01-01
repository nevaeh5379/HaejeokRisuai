import { z } from "zod";
import type { IllustrationTagRequest } from "@risuai/protocol/src/illustration.ts";

const preparedSubmodelEnvelopeSchema = z.object({
  url: z.string().min(1),
  headers: z.record(z.string(), z.string()).optional(),
});

/** Finds the plain object `body` property on a decoded submodel preview payload. 디코딩된 보조 모델 미리보기 페이로드에서 일반 객체 `body` 속성을 찾음. */
function extractPlainBodyObject(raw: object): object | null {
  for (const [key, value] of Object.entries(raw)) {
    if (key === "body") {
      const candidate: unknown = value;
      return candidate &&
        typeof candidate === "object" &&
        !Array.isArray(candidate)
        ? candidate
        : null;
    }
  }
  return null;
}

/**
 * Parses a prepared submodel preview-body JSON string into a wire-safe {@link IllustrationTagRequest}.
 * 준비된 보조 모델 미리보기 본문 JSON 문자열을 와이어 안전 {@link IllustrationTagRequest}로 파싱함.
 *
 * @param text - Raw JSON text returned by `requestChatDataMain({ previewBody: true })`. `requestChatDataMain({ previewBody: true })`가 반환한 원시 JSON 텍스트.
 * @returns Normalized tag request with serialized JSON body. 직렬화된 JSON 본문을 포함한 정규화 태그 요청.
 */
export function parsePreparedSubmodelRequestText(
  text: string,
): IllustrationTagRequest {
  const raw: unknown = JSON.parse(text);
  const envelope = preparedSubmodelEnvelopeSchema.safeParse(raw);
  if (!envelope.success || !raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(
      "This submodel cannot prepare a server illustration request",
    );
  }
  const bodyEntry = extractPlainBodyObject(raw);
  if (!bodyEntry) {
    throw new Error(
      "This submodel cannot prepare a server illustration request",
    );
  }
  return {
    url: envelope.data.url,
    headers: envelope.data.headers ?? {},
    body: JSON.stringify(bodyEntry),
  };
}
