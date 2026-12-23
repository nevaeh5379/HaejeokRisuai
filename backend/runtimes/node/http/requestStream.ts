/**
 * Converts a Web request body into an async iterable without buffering it.
 * Web 요청 본문을 버퍼링하지 않고 비동기 이터러블로 변환한다.
 *
 * @param request - Web Request carrying the body. 본문을 가진 Web Request.
 * @returns Async byte chunks (empty when there is no body). 비동기 바이트 청크 (본문 없으면 빈 스트림).
 */
export async function* requestChunks(
  request: Request,
): AsyncGenerator<Uint8Array> {
  if (!request.body) return;
  const reader = request.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    reader.releaseLock();
  }
}
