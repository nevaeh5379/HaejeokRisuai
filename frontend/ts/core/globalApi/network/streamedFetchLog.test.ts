import { describe, expect, it } from "vitest";
import {
  attachFetchLogToResponse,
  isBinaryContentType,
  StreamedFetchLogCollector,
  type FetchLogEntry,
} from "./streamedFetchLog";

function makeEntry(overrides: Partial<FetchLogEntry> = {}): FetchLogEntry {
  return {
    body: "{}",
    header: "{}",
    response: "Streamed Fetch",
    success: true,
    date: "12:00:00",
    url: "https://api.example.com/v1/chat/completions",
    responseType: "stream",
    ...overrides,
  };
}

function streamFromChunks(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

describe("streamedFetchLog", () => {
  it("detects binary content types", () => {
    expect(isBinaryContentType("image/png")).toBe(true);
    expect(isBinaryContentType("application/zip; charset=binary")).toBe(true);
    expect(isBinaryContentType("application/octet-stream")).toBe(true);
    expect(isBinaryContentType("text/event-stream; charset=utf-8")).toBe(false);
    expect(isBinaryContentType("application/json")).toBe(false);
    expect(isBinaryContentType(null)).toBe(false);
  });

  it("summarizes OpenAI Chat Completions SSE with cached_tokens and accumulated content", async () => {
    const sseChunks = [
      'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1700000000,"model":"gpt-4o","choices":[{"index":0,"delta":{"role":"assistant","content":"Hello"},"finish_reason":null}]}\n\n',
      'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1700000000,"model":"gpt-4o","choices":[{"index":0,"delta":{"content":" world"},"finish_reason":null}]}\n\n',
      'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1700000000,"model":"gpt-4o","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
      'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","created":1700000000,"model":"gpt-4o","choices":[],"usage":{"prompt_tokens":1500,"completion_tokens":20,"total_tokens":1520,"prompt_tokens_details":{"cached_tokens":1024}}}\n\n',
      "data: [DONE]\n\n",
    ];

    const entry = makeEntry();
    const res = attachFetchLogToResponse(
      entry,
      new Response(streamFromChunks(sseChunks), {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8" },
      }),
    );

    const consumerText = await res.text();
    expect(consumerText).toContain("Hello");
    await flushMicrotasks();

    expect(entry.status).toBe(200);
    expect(entry.success).toBe(true);
    const parsed = JSON.parse(entry.response);
    expect(parsed.id).toBe("chatcmpl-1");
    expect(parsed.model).toBe("gpt-4o");
    expect(parsed.choices[0].message.role).toBe("assistant");
    expect(parsed.choices[0].message.content).toBe("Hello world");
    expect(parsed.choices[0].finish_reason).toBe("stop");
    expect(parsed.usage.prompt_tokens_details.cached_tokens).toBe(1024);
  });

  it("summarizes OpenAI Responses API SSE using response.completed payload", () => {
    const collector = new StreamedFetchLogCollector("text/event-stream");
    collector.push(
      'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_1","status":"in_progress"}}\n\n',
    );
    collector.push(
      'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Hi"}\n\n',
    );
    collector.push(
      'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_1","model":"gpt-5","status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"Hi"}]}],"usage":{"input_tokens":2048,"input_tokens_details":{"cached_tokens":1536},"output_tokens":12,"total_tokens":2060}}}\n\n',
    );

    const parsed = JSON.parse(collector.finish());
    expect(parsed.id).toBe("resp_1");
    expect(parsed.status).toBe("completed");
    expect(parsed.usage.input_tokens_details.cached_tokens).toBe(1536);
  });

  it("summarizes Anthropic Messages SSE preserving cache_read_input_tokens and output_tokens", () => {
    const collector = new StreamedFetchLogCollector("text/event-stream");
    collector.push(
      'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","type":"message","role":"assistant","model":"claude-sonnet-4-5","content":[],"usage":{"input_tokens":100,"cache_creation_input_tokens":200,"cache_read_input_tokens":4096}}}\n\n',
    );
    collector.push(
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    );
    collector.push(
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello"}}\n\n',
    );
    collector.push(
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":42}}\n\n',
    );
    collector.push('event: message_stop\ndata: {"type":"message_stop"}\n\n');

    const parsed = JSON.parse(collector.finish());
    expect(parsed.id).toBe("msg_1");
    expect(parsed.stop_reason).toBe("end_turn");
    expect(parsed.content[0].text).toBe("Hello");
    expect(parsed.usage.cache_read_input_tokens).toBe(4096);
    expect(parsed.usage.cache_creation_input_tokens).toBe(200);
    expect(parsed.usage.output_tokens).toBe(42);
  });

  it("summarizes Gemini SSE preserving usageMetadata.cachedContentTokenCount", () => {
    const collector = new StreamedFetchLogCollector("text/event-stream");
    collector.push(
      'data: {"candidates":[{"index":0,"content":{"role":"model","parts":[{"text":"Part 1"}]}}],"usageMetadata":{"promptTokenCount":500,"candidatesTokenCount":5,"cachedContentTokenCount":400},"modelVersion":"gemini-2.5-pro"}\n\n',
    );
    collector.push(
      'data: {"candidates":[{"index":0,"content":{"role":"model","parts":[{"text":" and 2"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":500,"candidatesTokenCount":12,"totalTokenCount":512,"cachedContentTokenCount":400},"modelVersion":"gemini-2.5-pro"}\n\n',
    );

    const parsed = JSON.parse(collector.finish());
    expect(parsed.modelVersion).toBe("gemini-2.5-pro");
    expect(parsed.candidates[0].content.parts[0].text).toBe("Part 1 and 2");
    expect(parsed.candidates[0].finishReason).toBe("STOP");
    expect(parsed.usageMetadata.cachedContentTokenCount).toBe(400);
  });

  it("skips buffering binary responses and records binary placeholder", async () => {
    const entry = makeEntry();
    const bytes = new Uint8Array([137, 80, 78, 71]);
    const res = attachFetchLogToResponse(
      entry,
      new Response(bytes, {
        status: 200,
        headers: { "content-type": "image/png" },
      }),
    );

    expect(entry.response).toBe("[Binary response: image/png]");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
  });

  it("records non-2xx JSON error responses with success=false and status", async () => {
    const entry = makeEntry();
    const res = attachFetchLogToResponse(
      entry,
      new Response(JSON.stringify({ error: { message: "rate limited" } }), {
        status: 429,
        headers: { "content-type": "application/json" },
      }),
    );

    await res.text();
    await flushMicrotasks();

    expect(entry.status).toBe(429);
    expect(entry.success).toBe(false);
    expect(JSON.parse(entry.response)).toEqual({
      error: { message: "rate limited" },
    });
  });
});
