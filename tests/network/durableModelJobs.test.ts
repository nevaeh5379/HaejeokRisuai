import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchViaDurableModelJob,
  registerDurableGenerationContext,
  unregisterDurableGenerationContext,
} from "../../frontend/ts/network/durableModelJobs";
import type { DurableModelJobRecord } from "../../shared/protocol/modelJobs";

vi.mock("../../frontend/ts/storage/files/nodeStorage", () => ({
  getNodeServerProxyAuth: () => Promise.resolve("test-auth"),
}));

const encoder = new TextEncoder();

function buildCompletedJobRecord(jobId: string): DurableModelJobRecord {
  return {
    id: jobId,
    chatId: "chat-1",
    generationId: "gen-1",
    protocol: "openai",
    model: "gpt-test",
    speakerId: null,
    targetOrigin: "https://api.example.com/v1/chat/completions",
    streaming: true,
    recoverable: true,
    status: "done",
    upstreamStatus: 200,
    contentType: "text/event-stream",
    error: null,
    createdAt: 1700000000000,
    endedAt: 1700000001000,
    bytes: 11,
    claimed: false,
    sourceClientId: "client-1",
  };
}

function buildStreamResponse(payload: string): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(payload));
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: {
      "content-type": "text/event-stream",
      "x-model-job-upstream-status": "200",
    },
  });
}

describe("fetchViaDurableModelJob", () => {
  afterEach(() => {
    unregisterDurableGenerationContext("gen-1");
    vi.unstubAllGlobals();
  });

  it("closes cleanly when GET /api/model-jobs/:id returns a full done record", async () => {
    registerDurableGenerationContext({
      realChatId: "chat-1",
      generationId: "gen-1",
      model: "gpt-test",
    });

    const jobRecord = buildCompletedJobRecord("job-123");
    const fetchMock = vi.fn((input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/model-jobs") {
        return Promise.resolve(Response.json({ jobId: "job-123" }));
      }
      if (url === "/api/model-jobs/job-123/stream") {
        return Promise.resolve(buildStreamResponse("hello world"));
      }
      if (url === "/api/model-jobs/job-123") {
        return Promise.resolve(Response.json(jobRecord));
      }
      if (url === "/api/model-jobs/job-123/claim") {
        return Promise.resolve(Response.json({ ok: true }));
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await fetchViaDurableModelJob(
      "https://api.example.com/v1/chat/completions",
      {
        body: JSON.stringify({ stream: true }),
        generationId: "gen-1",
        interceptor: "openai_stream",
      },
    );

    expect(await response.text()).toBe("hello world");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/model-jobs/job-123",
      expect.objectContaining({ headers: expect.any(Object) }),
    );
  });
});
