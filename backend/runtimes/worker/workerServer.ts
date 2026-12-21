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
 * Handles one serialized fetch request arriving on the worker message port.
 *
 * @param router - Platform-agnostic backend API router.
 * @param event - Message event carrying the serialized request and port.
 */
async function handleWorkerMessage(
  router: BackendApiRouter,
  event: MessageEvent<WorkerFetchRequestMessage>,
): Promise<void> {
  if (event.ports.length === 0) return;
  const port = event.ports[0];

  const payload = event.data;
  try {
    const parsedUrl = new URL(payload.url, "https://risuai.local");
    if (
      !parsedUrl.pathname.startsWith("/api/") ||
      parsedUrl.pathname.includes("..")
    ) {
      throw new Error("Unsupported worker request path");
    }
    const safeUrl = `https://risuai.local${parsedUrl.pathname}${parsedUrl.search}`;
    const request = new Request(safeUrl, { // NOSONAR — in-process Hono router Request only (no network fetch); path restricted to /api/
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
  workerScope: Pick<Worker, "addEventListener"> = self,
): void {
  workerScope.addEventListener(
    "message",
    (event: MessageEvent<WorkerFetchRequestMessage>) => {
      void handleWorkerMessage(router, event);
    },
  );
}
