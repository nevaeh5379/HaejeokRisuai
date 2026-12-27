import { afterEach, describe, expect, it, vi } from "vitest";
import * as m from "src/paraglide/messages";
import {
  CAPTURED_ALERT_STACK_MARKER,
  CAPTURED_FETCH_STACK_MARKER,
  translateStackTrace,
} from "../../frontend/ts/util/sourcemap";
import {
  resolveErrorSubmsg,
  resolveErrorText,
  selectNetworkFetchSubmsg,
} from "../../frontend/ts/gui/alert";

describe("translateStackTrace", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns not-applicable for empty stack traces", async () => {
    const result = await translateStackTrace("");
    expect(result).toEqual({
      stackTrace: "",
      status: "not-applicable",
    });
  });

  it("returns not-applicable when stack trace has no bundled .js URLs", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const result = await translateStackTrace("TypeError: Failed to fetch");

    expect(result).toEqual({
      stackTrace: "TypeError: Failed to fetch",
      status: "not-applicable",
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns failed when original bundled .js frames exist but sourcemap fetch fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("Not Found", { status: 404, statusText: "Not Found" }),
    );
    const stack =
      "TypeError: Failed to fetch\n    at foo (https://localhost/assets/index-abc.js:1:42)";

    const result = await translateStackTrace(stack);

    expect(result).toEqual({
      stackTrace: stack,
      status: "failed",
    });
  });

  it("returns not-applicable when only supplemental captured frames have bundled .js URLs and sourcemaps are unavailable", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("Not Found", { status: 404, statusText: "Not Found" }),
    );
    for (const marker of [
      CAPTURED_ALERT_STACK_MARKER,
      `${CAPTURED_FETCH_STACK_MARKER} GET https://example.com`,
    ]) {
      const stack = [
        "TypeError: Failed to fetch",
        marker,
        "    at rejectHandler (https://localhost/assets/index-abc.js:1:42)",
      ].join("\n");

      const result = await translateStackTrace(stack);

      expect(result).toEqual({
        stackTrace: stack,
        status: "not-applicable",
      });
    }
  });
});

describe("translateStackTrace fetch markers", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns failed when original bundled frames precede a fetch marker and ignores marker lines during map collection", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("Not Found", { status: 404, statusText: "Not Found" }),
    );
    const stack = [
      "TypeError: Failed to fetch",
      "    at realCaller (https://localhost/assets/app-abc.js:12:3)",
      `${CAPTURED_FETCH_STACK_MARKER} GET https://example.com/fake.js:1:2`,
    ].join("\n");

    const result = await translateStackTrace(stack);

    expect(result).toEqual({
      stackTrace: stack,
      status: "failed",
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]?.[0]).toBe(
      "https://localhost/assets/app-abc.js.map",
    );
  });
});

describe("translateStackTrace cancellation", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("aborts in-flight sourcemap fetches when the caller signal aborts", async () => {
    const controller = new AbortController();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        }),
    );

    const stack =
      "TypeError: Failed to fetch\n    at foo (https://localhost/assets/index-abc.js:1:42)";
    const promise = translateStackTrace(stack, controller.signal);
    controller.abort();

    const result = await promise;
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      stackTrace: stack,
      status: "not-applicable",
    });
  });
});

describe("resolveErrorText", () => {
  it("appends caller stack frames without internal alert helpers when Error.stack has no frames", () => {
    const err = new TypeError("Failed to fetch");
    err.stack = "TypeError: Failed to fetch";

    const resolved = resolveErrorText(err);

    expect(resolved.text).toBe("Failed to fetch");
    expect(resolved.stackTrace).toContain("TypeError: Failed to fetch");
    expect(resolved.stackTrace).toContain(CAPTURED_ALERT_STACK_MARKER);
    expect(resolved.stackTrace).not.toContain("captureCallerStackFrames");
    expect(resolved.stackTrace).not.toContain("ensureStackTraceHasFrames");
  });

  it("preserves V8 Error.stack verbatim when frames are already present", () => {
    const err = new TypeError("Failed to fetch");
    const existingStack =
      "TypeError: Failed to fetch\n    at doRequest (https://localhost/assets/app.js:10:5)\n";
    err.stack = existingStack;

    const resolved = resolveErrorText(err);

    expect(resolved.text).toBe("Failed to fetch");
    expect(resolved.stackTrace).toBe(existingStack);
  });

  it("preserves anonymous and Safari space-labeled frames without appending fallback frames", () => {
    for (const existingStack of [
      "@https://example.com/assets/app.js:10:5",
      "global code@https://example.com/app.js:1:42",
    ]) {
      const err = new TypeError("Failed to fetch");
      err.stack = existingStack;

      const resolved = resolveErrorText(err);

      expect(resolved.stackTrace).toBe(existingStack);
      expect(resolved.stackTrace).not.toContain(CAPTURED_ALERT_STACK_MARKER);
    }
  });

  it("handles stacks with thousands of blank lines without regex backtracking", () => {
    const err = new Error("Server error\n" + "\n".repeat(16_000) + "x");
    const resolved = resolveErrorText(err);

    expect(resolved.stackTrace).toBe(err.stack);
  });
});

describe("resolveErrorText edge cases", () => {
  it("does not misclassify URL credentials with @host:port as a stack frame and redacts them from alert text", () => {
    const err = new TypeError("Failed to fetch https://user:secret@host:8080/path?key=1");
    err.stack = "TypeError: Failed to fetch https://user:secret@host:8080/path?key=1";

    const resolved = resolveErrorText(err);

    expect(resolved.stackTrace).toContain(CAPTURED_ALERT_STACK_MARKER);
    expect(resolved.stackTrace).not.toContain("secret");
    expect(resolved.stackTrace).not.toContain("key=1");
    expect(resolved.text).toBe("Failed to fetch https://host:8080");
    expect(resolved.text).not.toContain("secret");
    expect(resolved.text).not.toContain("key=1");
  });
});

describe("selectNetworkFetchSubmsg & resolveErrorSubmsg", () => {
  it("returns web CORS guidance only for browser web builds", () => {
    expect(
      selectNetworkFetchSubmsg({
        isTauri: false,
        isCapacitor: false,
        isNodeServer: false,
        usePlainFetch: false,
      }),
    ).toBe(m.errors_networkFetchWeb());
  });

  it("returns local network guidance (not web CORS) on Capacitor Android", () => {
    expect(
      selectNetworkFetchSubmsg({
        isTauri: false,
        isCapacitor: true,
        isNodeServer: false,
        usePlainFetch: false,
      }),
    ).toBe(m.errors_networkFetch());

    expect(
      selectNetworkFetchSubmsg({
        isTauri: false,
        isCapacitor: true,
        isNodeServer: false,
        usePlainFetch: true,
      }),
    ).toBe(m.errors_networkFetchPlain());
  });

  it("returns empty string for non-network error texts", async () => {
    expect(await resolveErrorSubmsg("Something unrelated")).toBe("");
  });
});
