import { z } from "zod";

/**
 * Body of `POST /api/tokenize-count`: texts to count and encoding name.
 * `POST /api/tokenize-count` 본문: 개수를 셀 텍스트 목록과 인코딩 이름.
 */
export const tokenizeCountRequestSchema = z.object({
  texts: z.array(z.unknown()).optional(),
  encoding: z.unknown().optional(),
});

/**
 * Body of `POST /api/lore-match-batch`: chat messages and lore scan requests.
 * Non-array values fall back to empty lists.
 * `POST /api/lore-match-batch` 본문: 채팅 메시지와 로어 스캔 요청 목록.
 * 배열이 아닌 값은 빈 목록으로 대체한다.
 */
export const loreMatchBatchRequestSchema = z.object({
  messages: z.array(z.unknown()).catch([]),
  requests: z.array(z.unknown()).catch([]),
  username: z.unknown().optional(),
  charName: z.unknown().optional(),
});

/**
 * Body of `POST /api/lore-resolve`: chat messages and lore entries.
 * `POST /api/lore-resolve` 본문: 채팅 메시지와 로어 항목.
 */
export const loreResolveRequestSchema = z.object({
  messages: z.unknown().optional(),
  entries: z.unknown().optional(),
  username: z.unknown().optional(),
  charName: z.unknown().optional(),
});

/**
 * Body shared by the vector-index POST routes.
 * vector-index POST 라우트가 공유하는 본문.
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
