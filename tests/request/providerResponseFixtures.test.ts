import { describe, expect, it } from "vitest";
import {
  openAIChatCompletionResponseSchema,
  openAICompletionResponseSchema,
  openAIStreamChunkSchema,
  responsesApiResponseSchema,
  responsesStreamEventSchema,
} from "../../frontend/ts/process/request/openAI/schemas.ts";
import {
  anthropicBatchCreateResponseSchema,
  anthropicBatchResultLineSchema,
  anthropicBatchStatusResponseSchema,
  anthropicStreamEventSchema,
} from "../../frontend/ts/process/request/anthropic/schemas.ts";
import { vertexTokenResponseSchema } from "../../frontend/ts/process/request/google/schemas.ts";
import {
  parseAnthropicMessageResponse,
  parseGoogleResponsePayload,
  parseGoogleResponseText,
} from "../../frontend/ts/process/boundaries/providerResponses.ts";

const OPENAI_CHAT_FIXTURE = {
  id: "chatcmpl-123",
  object: "chat.completion",
  created: 1700000000,
  model: "gpt-4o-2024-11-20",
  system_fingerprint: "fp_abc123",
  service_tier: "default",
  usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
  choices: [
    {
      index: 0,
      finish_reason: "tool_calls",
      logprobs: null,
      message: {
        role: "assistant",
        content: null,
        refusal: null,
        annotations: [],
        tool_calls: [
          {
            index: 0,
            id: "call_1",
            type: "function",
            function: { name: "roll_dice", arguments: "{\"sides\":20}" },
          },
        ],
      },
    },
  ],
};

const OPENAI_STREAM_FIXTURE = {
  id: "chatcmpl-stream-1",
  object: "chat.completion.chunk",
  created: 1700000001,
  model: "gpt-4o",
  usage: null,
  choices: [
    {
      index: 0,
      finish_reason: null,
      delta: {
        role: "assistant",
        content: null,
        reasoning_content: "step 1",
        tool_calls: [
          {
            index: 0,
            id: "call_1",
            type: "function",
            function: { name: "roll_dice", arguments: "" },
          },
        ],
      },
    },
  ],
};

const OPENAI_RESPONSES_FIXTURE = {
  id: "resp_123",
  object: "response",
  created_at: 1700000002,
  model: "gpt-5",
  status: "completed",
  error: null,
  incomplete_details: null,
  temperature: 1,
  usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
  output: [
    {
      type: "message",
      id: "msg_1",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text: "Done", annotations: [] }],
    },
  ],
};

const ANTHROPIC_MESSAGE_FIXTURE = {
  id: "msg_01XYZ",
  type: "message",
  role: "assistant",
  model: "claude-sonnet-4-5",
  stop_reason: "tool_use",
  stop_sequence: null,
  usage: { input_tokens: 100, output_tokens: 50 },
  content: [
    { type: "thinking", thinking: "pondering", signature: "sig_abc" },
    { type: "text", text: "Calling tool", citations: [] },
    {
      type: "tool_use",
      id: "toolu_01",
      name: "search",
      input: { query: "risu", filters: { limit: 5 } },
    },
  ],
};

const GEMINI_RESPONSE_FIXTURE = {
  responseId: "resp-gem-1",
  modelVersion: "gemini-2.5-pro",
  usageMetadata: {
    promptTokenCount: 25,
    candidatesTokenCount: 10,
    totalTokenCount: 35,
  },
  candidates: [
    {
      index: 0,
      finishReason: "STOP",
      safetyRatings: [
        { category: "HARM_CATEGORY_HATE_SPEECH", probability: "NEGLIGIBLE" },
      ],
      content: {
        role: "model",
        parts: [
          { thought: true, text: "thinking", thoughtSignature: "sig123" },
          {
            functionCall: {
              id: "fc-1",
              name: "lookup",
              args: { nested: { id: 7 } },
            },
          },
        ],
      },
    },
  ],
};

describe("OpenAI Chat and Stream fixtures", () => {
  it("accepts full chat completion, legacy completion, and stream chunks", () => {
    const chat = openAIChatCompletionResponseSchema.parse(OPENAI_CHAT_FIXTURE);
    expect(chat.choices?.[0].message?.tool_calls?.[0].id).toBe("call_1");

    const legacy = openAICompletionResponseSchema.parse({
      id: "cmpl-123",
      object: "text_completion",
      created: 1700000000,
      model: "gpt-3.5-turbo-instruct",
      usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
      choices: [{ index: 0, text: "hello", finish_reason: "stop", logprobs: null }],
    });
    expect(legacy.choices[0].text).toBe("hello");

    const chunk = openAIStreamChunkSchema.parse(OPENAI_STREAM_FIXTURE);
    expect(chunk.choices?.[0].delta?.reasoning_content).toBe("step 1");
  });

  it("accepts Responses API responses with null error and stream events", () => {
    const resp = responsesApiResponseSchema.parse(OPENAI_RESPONSES_FIXTURE);
    expect(resp.error).toBeNull();
    expect(resp.output?.[0].content?.[0].text).toBe("Done");

    const event = responsesStreamEventSchema.parse({
      type: "response.output_text.delta",
      sequence_number: 3,
      item_id: "msg_1",
      output_index: 0,
      content_index: 0,
      delta: "Hel",
      obfuscation: "xyz",
    });
    expect(event.delta).toBe("Hel");
  });
});

describe("Anthropic response, stream, and batch fixtures", () => {
  it("accepts Messages responses with thinking signature and nested tool input", () => {
    const parsed = parseAnthropicMessageResponse(ANTHROPIC_MESSAGE_FIXTURE);
    expect(parsed?.content?.[2].input).toEqual({
      query: "risu",
      filters: { limit: 5 },
    });
  });

  it("accepts Anthropic stream events and batch API envelopes", () => {
    const sse = anthropicStreamEventSchema.parse({
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: "hi" },
    });
    expect(sse.delta?.text).toBe("hi");

    const created = anthropicBatchCreateResponseSchema.parse({
      id: "msgbatch_01",
      type: "message_batch",
      processing_status: "in_progress",
      request_counts: { processing: 1 },
    });
    expect(created.id).toBe("msgbatch_01");

    const status = anthropicBatchStatusResponseSchema.parse({
      id: "msgbatch_01",
      type: "message_batch",
      processing_status: "ended",
      results_url: "https://api.anthropic.com/v1/messages/batches/msgbatch_01/results",
    });
    expect(status.processing_status).toBe("ended");

    const line = anthropicBatchResultLineSchema.parse({
      custom_id: "req-1",
      result: {
        type: "succeeded",
        message: {
          id: "msg_01",
          role: "assistant",
          model: "claude-sonnet-4-5",
          usage: { input_tokens: 10, output_tokens: 4 },
          content: [{ type: "text", text: "Batch OK", citations: null }],
        },
      },
    });
    expect(line.result?.message?.content?.[0].text).toBe("Batch OK");
  });
});

describe("Google Gemini and Vertex OAuth fixtures", () => {
  it("accepts Gemini responses with metadata and hydrated functionCall args", () => {
    const parsed = parseGoogleResponsePayload(GEMINI_RESPONSE_FIXTURE);
    if (!parsed || Array.isArray(parsed)) {
      throw new Error("Expected single Gemini response");
    }
    const candidate = parsed.candidates?.[0];
    expect(candidate?.finishReason).toBe("STOP");
    expect(candidate?.content?.parts?.[1].functionCall?.args).toEqual({
      nested: { id: 7 },
    });
  });

  it("accepts Gemini SSE chunks and Vertex OAuth tokens", () => {
    const streamParsed = parseGoogleResponseText(
      JSON.stringify(GEMINI_RESPONSE_FIXTURE),
    );
    expect(streamParsed?.candidates?.[0].finishReason).toBe("STOP");

    const token = vertexTokenResponseSchema.parse({
      access_token: "ya29.token",
      expires_in: 3599,
      token_type: "Bearer",
    });
    expect(token.access_token).toBe("ya29.token");
  });
});
