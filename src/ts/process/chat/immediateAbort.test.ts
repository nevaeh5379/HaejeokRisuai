import { describe, expect, it, vi } from "vitest";
import { processChatResponse } from "./response.svelte";

describe("immediate chat abort without error popups", () => {
  it("suppresses throwError when a failed response returns after abort", async () => {
    const controller = new AbortController();
    controller.abort();
    const throwError = vi.fn();

    const result = await processChatResponse({
      req: { type: "fail", result: "The user aborted a request." },
      abortSignal: controller.signal,
      selectedChar: 0,
      selectedChat: 0,
      currentChar: {} as any,
      nowChatroom: {} as any,
      currentChat: { message: [] } as any,
      generationInfo: {} as any,
      promptInfo: {} as any,
      generationId: "gen-1",
      onModelComplete: vi.fn(),
      reformatContent: (s) => s,
      throwError,
    });

    expect(result.ok).toBe(false);
    expect(throwError).not.toHaveBeenCalled();
  });

  it("still calls throwError when a failed response is not aborted", async () => {
    const controller = new AbortController();
    const throwError = vi.fn();

    const result = await processChatResponse({
      req: { type: "fail", result: "HTTP 500" },
      abortSignal: controller.signal,
      selectedChar: 0,
      selectedChat: 0,
      currentChar: {} as any,
      nowChatroom: {} as any,
      currentChat: { message: [] } as any,
      generationInfo: {} as any,
      promptInfo: {} as any,
      generationId: "gen-2",
      onModelComplete: vi.fn(),
      reformatContent: (s) => s,
      throwError,
    });

    expect(result.ok).toBe(false);
    expect(throwError).toHaveBeenCalledWith("HTTP 500");
  });
});
