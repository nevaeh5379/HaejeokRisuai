import { hypaModelSchema, hypaStartRequestSchema } from "./types.ts";
import type { HypaModel, HypaStartRequest } from "./types.ts";

/** Normalizes an embedding model, falling back to the default. 임베딩 모델을 정규화하며 실패 시 기본값 사용. */
export function normalizeHypaModel(model: unknown): HypaModel {
  const parsed = hypaModelSchema.safeParse(model);
  return parsed.success ? parsed.data : "openai3small";
}

/** Parses and validates the whole start request body. 시작 요청 본문 전체를 파싱하고 검증하는 함수. */
export function parseStartRequest(input: unknown): HypaStartRequest {
  const parsed = hypaStartRequestSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues.at(0);
    throw new TypeError(issue?.message ?? "Invalid Hypa memory request");
  }
  return parsed.data;
}
