import { describe, expect, it } from "vitest";
import {
  addFetchLog,
  getFetchLogs,
  pipeFetchLog,
} from "../../frontend/ts/core/globalApi/network/fetchLog";

describe("pipeFetchLog", () => {
  it("handles errored response streams without emitting an unhandled rejection", async () => {
    const logIndex = addFetchLog({
      body: { ping: true },
      headers: {},
      response: "Streaming...",
      success: true,
      url: "https://example.invalid/stream",
      resType: "stream",
    });
    const entry = getFetchLogs()[logIndex];

    const unhandled: string[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(String(reason));
    };
    process.on("unhandledRejection", onUnhandled);

    try {
      const failingStream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.error(new TypeError("Failed to fetch"));
        },
      });

      const callerStream = pipeFetchLog(logIndex, failingStream);

      // Concurrent log additions shift indices; the captured entry must still receive the failure.
      // 동시 로그 추가로 인덱스가 밀려도 처음 잡은 로그 항목에 실패가 기록되어야 함.
      addFetchLog({
        body: { other: true },
        headers: {},
        response: "ok",
        success: true,
        url: "https://example.invalid/other",
      });

      await expect(new Response(callerStream).text()).rejects.toThrow(
        "Failed to fetch",
      );

      // Flush microtasks/macrotasks so the tee'd background reader settles.
      // 분기된 백그라운드 리더가 완료될 수 있도록 태스크를 비움.
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(unhandled).toEqual([]);
      expect(entry.success).toBe(false);
      expect(entry.response).toContain("Failed to fetch");
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});
