import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createInstrumentedFetch,
  installFetchErrorStackCapture,
  resolveFetchMethod,
  sanitizeFetchUrl,
  uninstallFetchErrorStackCapture,
} from "../../frontend/ts/util/fetchDiagnostics";
import { CAPTURED_FETCH_STACK_MARKER } from "../../frontend/ts/util/stackTrace";

describe("sanitizeFetchUrl & resolveFetchMethod", () => {
  it("strips credentials, query strings, and hash fragments from HTTP(S) URLs", () => {
    expect(
      sanitizeFetchUrl(
        "https://user:pass@api.example.com:8443/v1/models?key=SECRET_KEY#section",
      ),
    ).toBe("https://api.example.com:8443/v1/models");

    expect(
      sanitizeFetchUrl(new URL("https://example.com/a/b?token=xyz")),
    ).toBe("https://example.com/a/b");

    expect(
      sanitizeFetchUrl(
        new Request("https://example.com/req/path?secret=1", {
          method: "POST",
        }),
      ),
    ).toBe("https://example.com/req/path");
  });

  it("redacts non-HTTP(S) schemes to protocol only", () => {
    expect(sanitizeFetchUrl("data:text/plain;base64,SGVsbG8=")).toBe("data:");
    expect(sanitizeFetchUrl("blob:https://localhost/1234-5678")).toBe("blob:");
  });

  it("resolves uppercase HTTP method from init, Request, or GET default", () => {
    expect(resolveFetchMethod("https://example.com")).toBe("GET");
    expect(
      resolveFetchMethod("https://example.com", { method: "post" }),
    ).toBe("POST");
    expect(
      resolveFetchMethod(
        new Request("https://example.com", { method: "delete" }),
      ),
    ).toBe("DELETE");
    expect(
      resolveFetchMethod(
        new Request("https://example.com", { method: "delete" }),
        { method: "patch" },
      ),
    ).toBe("PATCH");
  });
});

describe("createInstrumentedFetch", () => {
  it("attaches call-site stack and sanitized request summary to frameless fetch rejections", async () => {
    const baseFetch: typeof globalThis.fetch = () => {
      const err = new TypeError("Failed to fetch");
      err.stack = "TypeError: Failed to fetch";
      return Promise.reject(err);
    };
    const instrumented = createInstrumentedFetch(baseFetch);

    async function invokeFromNamedCaller() {
      return await instrumented(
        "https://api.example.com/v1/chat?key=TOP_SECRET",
        { method: "post" },
      );
    }

    let caught: unknown = null;
    try {
      await invokeFromNamedCaller();
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(TypeError);
    const stack = caught instanceof Error ? (caught.stack ?? "") : "";
    expect(stack).toContain("TypeError: Failed to fetch");
    expect(stack).toContain(
      `${CAPTURED_FETCH_STACK_MARKER} POST https://api.example.com/v1/chat`,
    );
    expect(stack).not.toContain("TOP_SECRET");
    expect(stack).toContain("invokeFromNamedCaller");
  });

  it("preserves existing error frames and appends only the sanitized fetch marker", async () => {
    const existingStack =
      "TypeError: Failed to fetch\n    at existingFrame (https://localhost/assets/app.js:12:3)";
    const baseFetch: typeof globalThis.fetch = () => {
      const err = new TypeError("Failed to fetch");
      err.stack = existingStack;
      return Promise.reject(err);
    };
    const instrumented = createInstrumentedFetch(baseFetch);

    await expect(
      instrumented("https://api.example.com/v1/chat?token=SECRET"),
    ).rejects.toSatisfy((error: unknown) => {
      return (
        error instanceof Error &&
        error.stack ===
          `${existingStack}\n${CAPTURED_FETCH_STACK_MARKER} GET https://api.example.com/v1/chat`
      );
    });
  });

  it("returns the response unchanged when fetch resolves", async () => {
    const response = new Response("ok", { status: 200 });
    const baseFetch: typeof globalThis.fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(response);
    const instrumented = createInstrumentedFetch(baseFetch);

    const result = await instrumented("https://api.example.com/ok");
    expect(result).toBe(response);
  });
});

describe("installFetchErrorStackCapture", () => {
  afterEach(() => {
    uninstallFetchErrorStackCapture();
    vi.restoreAllMocks();
  });

  it("installs idempotently and restores the original global fetch on uninstall", () => {
    const original = globalThis.fetch;

    installFetchErrorStackCapture();
    const wrappedOnce = globalThis.fetch;
    expect(wrappedOnce).not.toBe(original);

    installFetchErrorStackCapture();
    expect(globalThis.fetch).toBe(wrappedOnce);

    uninstallFetchErrorStackCapture();
    expect(globalThis.fetch).toBe(original);
  });
});
