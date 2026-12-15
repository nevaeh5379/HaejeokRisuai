// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { SandboxHost } from "./factory";

describe("SandboxHost AbortSignal propagation", () => {
  it("keeps host AbortController alive while a returned Response stream is still open", async () => {
    const iframe = document.createElement("iframe");
    document.body.appendChild(iframe);

    let capturedSignal: AbortSignal | undefined;
    let streamController: ReadableStreamDefaultController<Uint8Array> | null =
      null;

    const host = new SandboxHost({
      nativeFetch: async (_url: string, options: { signal?: AbortSignal }) => {
        capturedSignal = options.signal;
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            streamController = controller;
          },
        });
        return new Response(body, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      },
    });

    const posted: Array<{ message: any; transfer?: Transferable[] }> = [];
    host.run(iframe, "");
    vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(
      (message: any, _targetOrigin: any, transfer?: any) => {
        posted.push({ message, transfer });
      },
    );

    try {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: iframe.contentWindow,
          data: {
            type: "CALL_ROOT",
            method: "nativeFetch",
            reqId: "req-stream-1",
            args: [
              "https://api.example.com/stream",
              {
                signal: {
                  __type: "ABORT_SIGNAL_REF",
                  abortId: "abort-stream-1",
                  aborted: false,
                },
              },
            ],
          },
        }),
      );

      await vi.waitFor(() => expect(posted).toHaveLength(1));
      expect(posted[0].message.type).toBe("RESPONSE");
      expect(capturedSignal).toBeInstanceOf(AbortSignal);
      expect(capturedSignal?.aborted).toBe(false);

      // Simulate guest forwarding ABORT_SIGNAL AFTER nativeFetch already resolved its headers
      window.dispatchEvent(
        new MessageEvent("message", {
          source: iframe.contentWindow,
          data: {
            type: "ABORT_SIGNAL",
            abortId: "abort-stream-1",
          },
        }),
      );

      expect(capturedSignal?.aborted).toBe(true);
      streamController?.close();
    } finally {
      host.terminate();
      iframe.remove();
      vi.restoreAllMocks();
    }
  });

  it("forwards host AbortSignal to guest callback via ABORT_SIGNAL message", async () => {
    const iframe = document.createElement("iframe");
    document.body.appendChild(iframe);

    let registeredProvider:
      | ((arg: any, signal?: AbortSignal) => Promise<any>)
      | null = null;
    const host = new SandboxHost({
      addProvider: (
        _name: string,
        fn: (arg: any, signal?: AbortSignal) => Promise<any>,
      ) => {
        registeredProvider = fn;
      },
    });

    const posted: any[] = [];
    host.run(iframe, "");
    vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(
      (message: any) => {
        posted.push(message);
      },
    );

    try {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: iframe.contentWindow,
          data: {
            type: "CALL_ROOT",
            method: "addProvider",
            reqId: "req-register",
            args: ["test-provider", { __type: "CALLBACK_REF", id: "cb_1" }],
          },
        }),
      );

      await vi.waitFor(() => expect(registeredProvider).not.toBeNull());

      const controller = new AbortController();
      const pendingCall = registeredProvider!(
        { prompt_chat: [] },
        controller.signal,
      );

      await vi.waitFor(() =>
        expect(posted.some((m) => m.type === "INVOKE_CALLBACK")).toBe(true),
      );
      const invokeMsg = posted.find((m) => m.type === "INVOKE_CALLBACK");
      const abortRef = invokeMsg.args[1];
      expect(abortRef.__type).toBe("ABORT_SIGNAL_REF");
      expect(abortRef.aborted).toBe(false);

      controller.abort();

      const abortMsg = posted.find((m) => m.type === "ABORT_SIGNAL");
      expect(abortMsg).toEqual({
        type: "ABORT_SIGNAL",
        abortId: abortRef.abortId,
      });

      window.dispatchEvent(
        new MessageEvent("message", {
          source: iframe.contentWindow,
          data: {
            type: "CALLBACK_RETURN",
            reqId: invokeMsg.reqId,
            result: { success: false, content: "Aborted" },
          },
        }),
      );
      await expect(pendingCall).resolves.toEqual({
        success: false,
        content: "Aborted",
      });
    } finally {
      host.terminate();
      iframe.remove();
      vi.restoreAllMocks();
    }
  });
});
