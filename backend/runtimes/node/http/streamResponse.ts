/** A sink that applies Web Streams backpressure to each written chunk. 각 청크에 Web Streams 배압을 적용하는 싱크입니다. */
export type ByteSink = (chunk: Uint8Array) => Promise<void>;

/**
 * Builds a streaming Response from an async writer.
 * 비동기 작성 함수로 스트리밍 Response를 만듭니다.
 *
 * @param write - Producer that writes bytes to the sink and resolves when the
 *   response body ends. 싱크에 바이트를 쓰고 본문이 끝나면 완료되는 생산
 *   함수입니다.
 * @param init - Response status and headers. 응답 상태와 헤더입니다.
 * @returns A Web Response whose body is produced lazily. 본문을 지연 생성하는
 *   Web Response입니다.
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
    .catch(async (error) => {
      try {
        await writer.abort(error);
      } catch {
        // The stream may already be aborted; nothing left to clean up.
      }
    });
  return new Response(readable, init);
}

/**
 * Builds an NDJSON response from an async producer.
 * 비동기 생산 함수로 NDJSON 응답을 만듭니다.
 *
 * @param write - Producer that receives one JSON-line emitter. JSON 줄 하나를
 *   보내는 함수를 받는 생산 함수입니다.
 * @param init - Response status and headers. 응답 상태와 헤더입니다.
 * @returns A streaming `application/x-ndjson` response.
 *   `application/x-ndjson` 스트리밍 응답입니다.
 */
export function ndjsonResponse(
  write: (emit: (value: unknown) => Promise<void>) => Promise<void>,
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
