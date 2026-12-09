import { z } from "zod";

/**
 * Body of `POST /api/tokenize-count`: the texts to count and the encoding
 * name. Element shapes stay open because the tokenizer validates them.
 * `POST /api/tokenize-count`의 본문: 개수를 셀 텍스트들과 인코딩 이름입니다.
 * 요소 형태는 토크나이저가 검증하므로 열려 있습니다.
 */
export const tokenizeCountRequestSchema = z.object({
  texts: z.array(z.unknown()).optional(),
  encoding: z.unknown().optional(),
});

/**
 * Body of `POST /api/lore-match-batch`: chat messages and lore scan
 * requests. Non-array values fall back to empty lists, like the express
 * route's Array.isArray guards.
 * `POST /api/lore-match-batch`의 본문: 채팅 메시지들과 로어 스캔 요청들입니다.
 * 배열이 아닌 값은 express 라우트의 Array.isArray 가드처럼 빈 목록으로
 * 대체됩니다.
 */
export const loreMatchBatchRequestSchema = z.object({
  messages: z.array(z.unknown()).catch([]),
  requests: z.array(z.unknown()).catch([]),
  username: z.unknown().optional(),
  charName: z.unknown().optional(),
});

/**
 * Body of `POST /api/lore-resolve`: chat messages and lore entries. The
 * resolver validates their shapes and throws a type error otherwise, so the
 * boundary stays open.
 * `POST /api/lore-resolve`의 본문: 채팅 메시지들과 로어 엔트리들입니다.
 * 리졸버가 형태를 검증하고 그 외에는 타입 오류를 던지므로 경계는 열려
 * 있습니다.
 */
export const loreResolveRequestSchema = z.object({
  messages: z.unknown().optional(),
  entries: z.unknown().optional(),
  username: z.unknown().optional(),
  charName: z.unknown().optional(),
});

/**
 * Body shared by the vector-index POST routes. The index identifier and
 * payload shapes stay open because the vector index module validates them.
 * vector-index POST 라우트들이 공유하는 본문입니다. 인덱스 식별자와 페이로드
 * 형태는 vector index 모듈이 검증하므로 열려 있습니다.
 */
export const vectorIndexRequestSchema = z.object({
  indexId: z.unknown().optional(),
  revision: z.unknown().optional(),
  descriptors: z.unknown().optional(),
  entries: z.unknown().optional(),
  queries: z.unknown().optional(),
  metric: z.unknown().optional(),
  topK: z.unknown().optional(),
});