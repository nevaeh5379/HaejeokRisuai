import { onBoundaryError } from "../boundaries/error.ts";

/** Sink that applies Web Streams backpressure to each written chunk. 각 청크에 Web Streams 배압을 적용하는 싱크. */
export type ByteSink = (chunk: Uint8Array) => Promise<void>;

/**
 * Builds a streaming `Response` from an async writer.
 * 비동기 작성 함수로 스트리밍 `Response`를 생성한다.
 *
 * @param write - Producer writing bytes to the sink until the body ends. 본문 종료 시까지 싱크에 바이트를 쓰는 생산 함수.
 * @param init - Response status and headers. 응답 상태와 헤더.
 * @returns Web Response whose body is produced lazily. 본문을 지연 생성하는 Web Response.
 */
export function streamResponse(
  write: (sink: ByteSink) => Promise<void>,
  init: ResponseInit = {},
): Response {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const sink: ByteSink = async (chunk) => {
    await writer.write(chunk);
  };

  void write(sink)
    .then(() => writer.close())
    .catch(
      onBoundaryError(async (error) => {
        try {
          await writer.abort(error);
        } catch {
          // The stream may already be aborted; nothing left to clean up.
        }
      }),
    );
  return new Response(readable, init);
}

/**
 * Builds an NDJSON response from an async producer.
 * 비동기 생산 함수로 NDJSON 응답을 생성한다.
 *
 * @param write - Producer receiving a JSON-line emitter. JSON 줄 방출 함수를 받는 생산 함수.
 * @param init - Response status and headers. 응답 상태와 헤더.
 * @returns Streaming `application/x-ndjson` response. `application/x-ndjson` 스트리밍 응답.
 */
export function ndjsonResponse(
  write: (emit: (value: object) => Promise<void>) => Promise<void>,
  init: ResponseInit = {},
): Response {
  const headers = new Headers(init.headers);
  if (!headers.has("Content-Type")) {
    headers.set("Content-Type", "application/x-ndjson");
  }
  const encoder = new TextEncoder();
  return streamResponse(
    async (sink) => {
      await write(async (value) => {
        await sink(encoder.encode(`${JSON.stringify(value)}\n`));
      });
    },
    { ...init, headers },
  );
}
