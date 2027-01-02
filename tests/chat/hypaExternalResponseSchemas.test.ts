import { describe, expect, it } from "vitest";
import {
  completionChoiceTextSchema,
  embeddingsResponseSchema,
  voyageEmbeddingResponseSchema,
} from "../../shared/protocol/domain/hypaMemory.ts";

describe("Hypa external provider response schemas", () => {
  it("accepts OpenAI and custom embedding responses with provider metadata keys", () => {
    const parsed = embeddingsResponseSchema.parse({
      object: "list",
      model: "text-embedding-3-small",
      data: [
        {
          object: "embedding",
          index: 0,
          text: "sample chunk",
          embedding: [0.1, -0.25, 0.75],
        },
      ],
      usage: { prompt_tokens: 12, total_tokens: 12 },
    });

    expect(parsed.data).toEqual([{ embedding: [0.1, -0.25, 0.75] }]);
  });

  it("accepts Voyage contextualized embedding responses with metadata keys", () => {
    const parsed = voyageEmbeddingResponseSchema.parse({
      object: "list",
      model: "voyage-context-3",
      data: [
        {
          object: "list",
          index: 0,
          data: [
            {
              object: "embedding",
              index: 0,
              embedding: [0.5, 0.25],
            },
          ],
        },
      ],
      usage: { total_tokens: 8 },
    });

    expect(parsed.data).toEqual([{ data: [{ embedding: [0.5, 0.25] }] }]);
  });

  it("accepts OpenAI completion responses with extra choice and envelope metadata", () => {
    const parsed = completionChoiceTextSchema.parse({
      id: "cmpl-123",
      object: "text_completion",
      model: "gpt-3.5-turbo-instruct",
      choices: [{ text: "summary", index: 0, finish_reason: "stop" }],
      usage: { total_tokens: 10 },
    });

    expect(parsed.choices).toEqual([{ text: "summary" }]);
  });

  it("still rejects malformed embedding items missing finite numeric vectors", () => {
    expect(() =>
      embeddingsResponseSchema.parse({
        data: [{ embedding: ["bad"] }],
      }),
    ).toThrow();
  });
});
