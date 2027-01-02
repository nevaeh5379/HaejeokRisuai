import { z } from "zod";
import {
  hypaActionReplySchema,
  hypaModelSchema,
  hypaStartRequestSchema,
  type HypaActionReply,
  type HypaModel,
  type HypaStartRequest,
} from "../executors/hypaMemory/types.ts";

const continuationBodySchema = z.strictObject({
  actionId: z.string().min(1),
  value: hypaActionReplySchema.optional(),
});

/**
 * Normalizes an embedding model, falling back to the default.
 * 임베딩 모델을 정규화하며 실패 시 기본값을 사용한다.
 *
 * @param model - Untrusted model candidate. 신뢰할 수 없는 모델 후보.
 * @returns Normalized Hypa model. 정규화된 Hypa 모델.
 */
export function normalizeHypaModel(model: unknown): HypaModel {
  const parsed = hypaModelSchema.safeParse(model);
  return parsed.success ? parsed.data : "openai3small";
}

/**
 * Parses and validates the whole Hypa start request body.
 * Hypa 시작 요청 본문 전체를 파싱하고 검증한다.
 *
 * @param input - Untrusted start request body. 신뢰할 수 없는 시작 요청 본문.
 * @returns Validated start request. 검증된 시작 요청.
 */
export function parseStartRequest(input: unknown): HypaStartRequest {
  const parsed = hypaStartRequestSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues.at(0);
    throw new TypeError(issue?.message ?? "Invalid Hypa memory request");
  }
  return parsed.data;
}

/**
 * Parses the Hypa continue request body into action id and typed reply value.
 * Hypa 이어 요청 본문을 동작 id와 타입이 지정된 응답 값으로 파싱한다.
 *
 * @param body - Untrusted continue body. 신뢰할 수 없는 이어 요청 본문.
 * @returns Extracted action id and optional reply value. 추출된 동작 id와 선택적 응답 값.
 */
export function parseHypaContinuationBody(body: unknown): {
  actionId: string | undefined;
  value: HypaActionReply | undefined;
} {
  const parsed = continuationBodySchema.safeParse(body);
  if (!parsed.success) return { actionId: undefined, value: undefined };
  return {
    actionId: parsed.data.actionId,
    value: parsed.data.value,
  };
}
