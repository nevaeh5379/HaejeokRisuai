//TODO Files requiring code review
import type { BackendApiRouter } from "../../api/router.ts";

/** Serialized HTTP request sent across a MessageChannel to the worker server. */
export interface WorkerFetchRequestMessage {
  url: string;
  method: string;
  headers: [string, string][];
  body: ArrayBuffer | null;
}

/** Serialized HTTP response returned across a MessageChannel from the worker server. */
export interface WorkerFetchResponseMessage {
  status: number;
  headers: [string, string][];
  body: ArrayBuffer;
}

/**
 * Binds a {@link BackendApiRouter} to a Dedicated Web Worker message listener
 * so the frontend can communicate with it using the exact same HTTP
 * `Request -> Response` protocol as an external Node server.
 *
 * @param router - Platform-agnostic backend API router.
 * @param workerScope - Worker global scope (`self`).
 */
export function attachWorkerApiServer(
  router: BackendApiRouter,
  workerScope: Pick<Worker, "addEventListener"> = self as unknown as Worker,
): void {
  workerScope.addEventListener("message", async (event: MessageEvent) => {
    const port = event.ports?.[0];
    if (!port) return;

    const payload = event.data as WorkerFetchRequestMessage;
    try {
      const request = new Request(payload.url, {
        method: payload.method,
        headers: payload.headers,
        body: payload.body ?? undefined,
      });
      const response = await router.fetch(request);
      const body = await response.arrayBuffer();
      const message: WorkerFetchResponseMessage = {
        status: response.status,
        headers: Array.from(response.headers.entries()),
        body,
      };
      port.postMessage(message, [body]);
    } catch (error) {
      const encoded = new TextEncoder().encode(
        JSON.stringify({
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      const body = encoded.buffer.slice(
        encoded.byteOffset,
        encoded.byteOffset + encoded.byteLength,
      );
      port.postMessage(
        {
          status: 500,
          headers: [["content-type", "application/json; charset=utf-8"]],
          body,
        } satisfies WorkerFetchResponseMessage,
        [body],
      );
    }
  });
}
