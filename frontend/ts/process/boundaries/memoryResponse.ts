import { z } from "zod";

const embeddingSchema = z.strictObject({ embedding: z.array(z.number()) });
const embeddingsResponseSchema = z.strictObject({
  data: z.array(embeddingSchema),
});
const groupedEmbeddingsSchema = z.strictObject({
  data: z.array(z.strictObject({ data: z.array(embeddingSchema) })),
});
const choiceTextSchema = z.strictObject({
  choices: z.array(z.strictObject({ text: z.string() })),
});

/**
 * Validates an OpenAI-shaped embeddings payload at the system boundary and
 * returns the vector matrix, or null when the shape is invalid.
 * 시스템 경계에서 OpenAI 형태의 임베딩 응답을 검증하여 벡터 행렬을
 * 반환하며, 구조가 잘못되면 null을 반환함.
 *
 * @param data - Raw response payload. 원시 응답 페이로드.
 * @returns Embedding vector matrix, or `null`. 임베딩 벡터 행렬 또는 `null`.
 */
export function parseEmbeddingVectors(data: unknown): number[][] | null {
  const parsed = embeddingsResponseSchema.safeParse(data);
  if (!parsed.success) return null;
  return parsed.data.data.map((item) => item.embedding);
}

/**
 * Validates a single `{ embedding: [...] }` item at the system boundary.
 * 시스템 경계에서 개별 `{ embedding: [...] }` 항목을 검증함.
 *
 * @param data - Raw embedding item payload. 원시 임베딩 항목 페이로드.
 * @returns Embedding vector, or `null`. 임베딩 벡터 또는 `null`.
 */
export function parseEmbeddingItem(data: unknown): number[] | null {
  const parsed = embeddingSchema.safeParse(data);
  if (!parsed.success) return null;
  return parsed.data.embedding;
}

/**
 * Validates grouped contextual embeddings shaped like
 * `{ data: [{ data: [{ embedding }] }] }` at the system boundary.
 * `{ data: [{ data: [{ embedding }] }] }` 형태의 그룹 컨텍스트 임베딩을
 * 시스템 경계에서 검증함.
 *
 * @param data - Raw grouped embedding response. 원시 그룹 임베딩 응답.
 * @returns Grouped vector matrices, or `null`. 그룹 벡터 행렬 또는 `null`.
 */
export function parseGroupedEmbeddings(data: unknown): number[][][] | null {
  const parsed = groupedEmbeddingsSchema.safeParse(data);
  if (!parsed.success) return null;
  return parsed.data.data.map((group) =>
    group.data.map((item) => item.embedding),
  );
}

/**
 * Reads the first embedding of each group from a contextual query response
 * validated at the system boundary.
 * 시스템 경계에서 검증된 컨텍스트 쿼리 응답에서 각 그룹의 첫 임베딩을 읽음.
 *
 * @param data - Raw grouped query embedding response. 원시 그룹 쿼리 임베딩 응답.
 * @returns Query embedding vectors, or `null`. 쿼리 임베딩 벡터 또는 `null`.
 */
export function parseQueryEmbeddings(data: unknown): number[][] | null {
  const parsed = groupedEmbeddingsSchema.safeParse(data);
  if (!parsed.success) return null;

  const embeddings: number[][] = [];
  for (const group of parsed.data.data) {
    if (group.data.length === 0) return null;
    embeddings.push(group.data[0].embedding);
  }
  return embeddings;
}

/**
 * Reads `choices[0].text` from an OpenAI completions payload validated at the
 * system boundary, returning the trimmed text or null when blank.
 * 시스템 경계에서 검증된 OpenAI completions 응답에서 `choices[0].text`를
 * 읽어 트림된 텍스트를 반환하며, 비어 있으면 null을 반환함.
 *
 * @param data - Raw completions payload. 원시 completions 페이로드.
 * @returns Trimmed choice text, or `null`. 트림된 선택 텍스트 또는 `null`.
 */
export function parseChoiceText(data: unknown): string | null {
  const parsed = choiceTextSchema.safeParse(data);
  if (!parsed.success) return null;
  if (parsed.data.choices.length === 0) return null;

  const trimmed = parsed.data.choices[0].text.trim();
  return trimmed.length > 0 ? trimmed : null;
}
