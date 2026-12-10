/**
 * Converts a Web request body into an async iterable without buffering it.
 * Web 요청 본문을 버퍼링하지 않고 비동기 이터러블로 변환합니다.
 *
 * @param request - Web Request carrying the body. 본문을 가진 Web Request입니다.
 * @returns Async byte chunks, empty when there is no body.
 *   본문이 없으면 비어 있는 비동기 바이트 청크입니다.
 */
export async function* requestChunks(
  request: Request,
): AsyncGenerator<Uint8Array> {
  if (!request.body) return;
  const reader = request.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      if (value) yield value;
    }
  } finally {
    reader.releaseLock();
  }
}
