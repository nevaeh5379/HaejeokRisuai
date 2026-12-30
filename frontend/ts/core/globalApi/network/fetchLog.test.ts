import { beforeEach, describe, expect, it } from "vitest";
import {
  attachDeferredFetchLog,
  createFetchLogEntry,
  getFetchLogs,
} from "./fetchLog";

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

function createControlledStream(initialChunk: string) {
  const encoder = new TextEncoder();
  const holder: {
    controller?: ReadableStreamDefaultController<Uint8Array>;
  } = {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      holder.controller = controller;
      controller.enqueue(encoder.encode(initialChunk));
    },
  });
  return {
    stream,
    push: (chunk: string) => holder.controller?.enqueue(encoder.encode(chunk)),
    close: () => holder.controller?.close(),
  };
}

function makeStreamingEntry(chatId?: string) {
  return createFetchLogEntry({
    body: { model: "gpt-4o", stream: true },
    headers: { "content-type": "application/json" },
    response: "",
    success: true,
    url: "https://api.example.com/v1/chat/completions",
    resType: "stream",
    chatId,
  });
}

describe("attachDeferredFetchLog", () => {
  beforeEach(() => {
    getFetchLogs().length = 0;
  });

  it("defers recording a streaming response until the stream finishes", async () => {
    const controlled = createControlledStream('data: {"delta":"Hello"}\n\n');
    const response = attachDeferredFetchLog(
      makeStreamingEntry("chat-1"),
      new Response(controlled.stream, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      }),
    );

    const reader = response.body?.getReader();
    expect(reader).toBeDefined();
    if (!reader) return;

    expect((await reader.read()).done).toBe(false);
    await flushMicrotasks();
    expect(getFetchLogs()).toHaveLength(0);

    controlled.push('data: {"delta":" world"}\n\n');
    controlled.close();
    while (!(await reader.read()).done) {
      // drain consumer stream
    }
    await flushMicrotasks();

    const logs = getFetchLogs();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      status: 200,
      success: true,
      chatId: "chat-1",
      response: 'data: {"delta":"Hello"}\n\ndata: {"delta":" world"}\n\n',
    });
  });

  it("records a failed entry when the response stream errors", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => controller.error(new Error("stream broken")),
    });
    const response = attachDeferredFetchLog(
      makeStreamingEntry(),
      new Response(stream, { status: 200 }),
    );

    await expect(response.text()).rejects.toThrow("stream broken");
    await flushMicrotasks();

    const logs = getFetchLogs();
    expect(logs).toHaveLength(1);
    expect(logs[0].success).toBe(false);
    expect(logs[0].response).toContain("stream broken");
  });
});
