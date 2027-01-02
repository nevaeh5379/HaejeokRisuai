import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createInstrumentedFetch,
  installFetchErrorStackCapture,
  redactUrlsInErrorMessageLine,
  resolveFetchMethod,
  sanitizeFetchUrl,
  uninstallFetchErrorStackCapture,
} from "../../frontend/ts/util/fetchDiagnostics";
import { CAPTURED_FETCH_STACK_MARKER } from "../../frontend/ts/util/stackTrace";

class HostileStackError extends TypeError {
  constructor(message: string) {
    super(message);
    // Delete the own `stack` property created by V8 so prototype accessors run.
    // V8이 생성한 자체 `stack` 속성을 제거해 프로토타입 접근자가 실행되게 함.
    delete this.stack;
  }
  override get stack(): string {
    throw new Error("hostile getter");
  }
  override set stack(_value: string | undefined) {
    throw new Error("hostile setter");
  }
}

describe("sanitizeFetchUrl, redactUrlsInErrorMessageLine & resolveFetchMethod", () => {
  it("reduces HTTP(S) URLs to origin only so credentials, path tokens, queries, and hashes are stripped", () => {
    expect(
      sanitizeFetchUrl(
        "https://user:pass@api.example.com:8443/v1/models?key=SECRET_KEY#section",
      ),
    ).toBe("https://api.example.com:8443");

    expect(
      sanitizeFetchUrl(
        "https://api.telegram.org/botSECRET_TOKEN/sendMessage",
      ),
    ).toBe("https://api.telegram.org");

    expect(
      sanitizeFetchUrl(new URL("https://example.com/a/b?token=xyz")),
    ).toBe("https://example.com");

    expect(
      sanitizeFetchUrl(
        new Request("https://example.com/req/path?secret=1", {
          method: "POST",
        }),
      ),
    ).toBe("https://example.com");
  });

  it("omits unparseable URLs and redacts non-HTTP(S) schemes", () => {
    expect(sanitizeFetchUrl("https://user:SECRET@bad host/p?q=1")).toBe("");
    expect(sanitizeFetchUrl("data:text/plain;base64,SGVsbG8=")).toBe("data:");
    expect(sanitizeFetchUrl("blob:https://localhost/1234-5678")).toBe("blob:");
  });
});

describe("redactUrlsInErrorMessageLine & resolveFetchMethod", () => {
  it("redacts embedded URLs in error message lines including uppercase schemes and balanced parentheses", () => {
    expect(
      redactUrlsInErrorMessageLine(
        "TypeError: Request cannot be constructed from a URL that includes credentials: https://user:pass@example.org/a?key=SECRET",
      ),
    ).toBe(
      "TypeError: Request cannot be constructed from a URL that includes credentials: https://example.org",
    );
    expect(
      redactUrlsInErrorMessageLine(
        "TypeError: HTTPS://user:pass@example.org/path?key=SECRET",
      ),
    ).toBe("TypeError: https://example.org");
    expect(
      redactUrlsInErrorMessageLine(
        "TypeError: https://example.org/a(b)?key=SECRET",
      ),
    ).toBe("TypeError: https://example.org");
    expect(
      redactUrlsInErrorMessageLine(
        "TypeError: (https://user:pass@example.org/a(b)?key=SECRET)",
      ),
    ).toBe("TypeError: (https://example.org)");
  });

  it("redacts URLs containing internal single or double quotes without leaking trailing tokens", () => {
    expect(
      redactUrlsInErrorMessageLine(
        "TypeError: https://user:pass@example.org/O'Brien?key=SECRET",
      ),
    ).toBe("TypeError: https://example.org");
    expect(
      redactUrlsInErrorMessageLine(
        "TypeError: 'https://user:pass@example.org/O'Brien?key=SECRET'",
      ),
    ).toBe("TypeError: 'https://example.org'");
    expect(
      redactUrlsInErrorMessageLine(
        'TypeError: https://user:pass@example.org/a"b?key=SECRET',
      ),
    ).toBe("TypeError: https://example.org");
    expect(
      redactUrlsInErrorMessageLine(
        'TypeError: "https://user:pass@example.org/a"b?key=SECRET"',
      ),
    ).toBe('TypeError: "https://example.org"');
  });
});

describe("resolveFetchMethod", () => {

  it("resolves uppercase HTTP method from init, Request, or GET default", () => {
    expect(resolveFetchMethod("https://example.com")).toBe("GET");
    expect(resolveFetchMethod("https://example.com", { method: "post" })).toBe(
      "POST",
    );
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

describe("createInstrumentedFetch stack attachment", () => {
  it("attaches call-site stack and origin-only request summary to frameless fetch rejections", async () => {
    const baseFetch: typeof globalThis.fetch = () => {
      const err = new TypeError("Failed to fetch");
      err.stack = "TypeError: Failed to fetch";
      return Promise.reject(err);
    };
    const instrumented = createInstrumentedFetch(baseFetch);

    async function invokeFromNamedCaller() {
      return await instrumented(
        "https://api.example.com/botTOP_SECRET/chat?key=TOP_SECRET",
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
      `${CAPTURED_FETCH_STACK_MARKER} POST https://api.example.com`,
    );
    expect(stack).not.toContain("TOP_SECRET");
    expect(stack).toContain("invokeFromNamedCaller");
  });

  it("redacts embedded credentials in error message headers while preserving existing frames", async () => {
    const existingStack = [
      "TypeError: Failed to load https://user:SECRET@example.org/secret?key=1",
      "    at existingFrame (https://localhost/assets/app.js:12:3)",
    ].join("\n");
    const baseFetch: typeof globalThis.fetch = () => {
      const err = new TypeError(
        "Failed to load https://user:SECRET@example.org/secret?key=1",
      );
      err.stack = existingStack;
      return Promise.reject(err);
    };
    const instrumented = createInstrumentedFetch(baseFetch);

    const expectedStack = [
      "TypeError: Failed to load https://example.org",
      "    at existingFrame (https://localhost/assets/app.js:12:3)",
      `${CAPTURED_FETCH_STACK_MARKER} GET https://api.example.com`,
    ].join("\n");

    await expect(
      instrumented("https://api.example.com/v1/chat?token=SECRET"),
    ).rejects.toSatisfy((error: unknown) => {
      return error instanceof Error && error.stack === expectedStack;
    });
  });
});

describe("createInstrumentedFetch error safety & performance", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("preserves the exact original error instance for frozen stacks, hostile getters, and sync throws", async () => {
    const frozenErr = new TypeError("Failed to fetch");
    frozenErr.stack = "TypeError: Failed to fetch";
    Object.freeze(frozenErr);
    const instrumentedFrozen = createInstrumentedFetch(() =>
      Promise.reject(frozenErr),
    );
    await expect(
      instrumentedFrozen("https://api.example.com/readonly"),
    ).rejects.toBe(frozenErr);

    const hostileErr = new HostileStackError("Failed to fetch");
    expect(() => hostileErr.stack).toThrow("hostile getter");
    const instrumentedHostile = createInstrumentedFetch(() =>
      Promise.reject(hostileErr),
    );
    await expect(
      instrumentedHostile("https://api.example.com/hostile"),
    ).rejects.toBe(hostileErr);

    const syncErr = new TypeError("Invalid fetch argument");
    const instrumentedSync = createInstrumentedFetch(() => {
      throw syncErr;
    });
    await expect(
      instrumentedSync("https://api.example.com/sync"),
    ).rejects.toBe(syncErr);
  });

  it("returns the response unchanged and avoids eager stack formatting on success", async () => {
    const captureSpy = vi.spyOn(Error, "captureStackTrace");
    const response = new Response("ok", { status: 200 });
    const baseFetch: typeof globalThis.fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(response);
    const instrumented = createInstrumentedFetch(baseFetch);

    const result = await instrumented("https://api.example.com/ok");
    expect(result).toBe(response);
    expect(captureSpy).toHaveBeenCalledTimes(1);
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
