// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia !== "function"
  ) {
    window.matchMedia = (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    });
  }
});

import {
  SafeDocument,
  SafeMutationObserver,
  clearPluginEventListeners,
} from "../../frontend/ts/plugins/apiV3/safeDom";

async function trackUnhandledRejections(run: () => Promise<void>): Promise<number> {
  let unhandledCount = 0;
  const onUnhandled = () => {
    unhandledCount += 1;
  };
  process.on("unhandledRejection", onUnhandled);
  try {
    await run();
    await new Promise((resolve) => setTimeout(resolve, 20));
    return unhandledCount;
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
}

describe("SafeElement & SafeMutationObserver callback rejection isolation", () => {
  afterEach(() => {
    clearPluginEventListeners();
    vi.restoreAllMocks();
  });

  it("isolates async rejections thrown inside SafeElement event listeners", async () => {
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    const unhandledCount = await trackUnhandledRejections(async () => {
      const safeDoc = new SafeDocument(document);
      await safeDoc.addEventListener("click", () =>
        Promise.reject(new TypeError("Failed to fetch")),
      );
      document.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(unhandledCount).toBe(0);
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      "[Plugin event:click] Unhandled callback rejection:",
      expect.any(TypeError),
    );
  });

  it("isolates async rejections thrown inside SafeMutationObserver callbacks", async () => {
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const host = document.createElement("div");
    document.body.appendChild(host);
    let observer: SafeMutationObserver | null = null;

    try {
      const unhandledCount = await trackUnhandledRejections(async () => {
        const safeDoc = new SafeDocument(document);
        observer = new SafeMutationObserver(() =>
          Promise.reject(new TypeError("Failed to fetch")),
        );
        observer.observe(safeDoc, { childList: true, subtree: true });
        host.appendChild(document.createElement("span"));
      });

      expect(unhandledCount).toBe(0);
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        "[Plugin MutationObserver] Unhandled callback rejection:",
        expect.any(TypeError),
      );
    } finally {
      observer?.disconnect();
      host.remove();
    }
  });
});
