import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

/**
 * Methods whose request body must be forwarded to the Web `Request`.
 *
 * `GET` and `HEAD` never carry one, and passing a stream for them would leave
 * the socket half-read.
 * Web `Request`로 본문을 넘겨야 하는 메서드입니다. `GET`과 `HEAD`는 본문을 갖지
 * 않으며, 스트림을 넘기면 소켓이 일부만 읽힌 채 남습니다.
 */
const METHODS_WITHOUT_BODY: ReadonlySet<string> = new Set(["GET", "HEAD"]);

/**
 * `RequestInit` plus the streaming flag undici accepts but lib.dom omits.
 *
 * A request body given as a stream requires `duplex: "half"`; without it the
 * Node fetch implementation throws.
 * undici는 받아들이지만 lib.dom에는 없는 스트리밍 플래그를 추가한 `RequestInit`입니다.
 * 본문을 스트림으로 넘기려면 `duplex: "half"`가 필요하며, 없으면 Node fetch
 * 구현이 예외를 던집니다.
 */
type StreamingRequestInit = RequestInit & { duplex?: "half" };

/**
 * Builds the origin used to parse the request target.
 *
 * The host header is attacker controlled, so it only decides the URL, never a
 * redirect target; the storage router ignores the origin entirely.
 * 요청 대상을 파싱할 때 쓰는 origin을 만듭니다. host 헤더는 공격자가 제어할 수
 * 있으므로 URL 결정에만 쓰이고 리다이렉트 대상으로는 쓰이지 않습니다. 저장소
 * 라우터는 origin을 사용하지 않습니다.
 *
 * @param req - Incoming Node request. 들어오는 Node 요청입니다.
 * @returns `http://` or `https://` origin string. `http://` 또는 `https://` origin 문자열입니다.
 */
export function requestOrigin(req: IncomingMessage): string {
  const forwardedProto = req.headers["x-forwarded-proto"];
  const proto =
    (Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto) ===
    "https"
      ? "https"
      : "http";
  const host = req.headers.host ?? "localhost";
  return `${proto}://${host}`;
}

/**
 * Converts an incoming Node request into a Web Standard `Request`.
 *
 * The body is streamed rather than buffered so a large storage commit keeps its
 * current memory profile.
 * 들어오는 Node 요청을 Web 표준 `Request`로 변환합니다. 본문을 버퍼링하지 않고
 * 스트리밍하므로 큰 저장소 커밋의 메모리 사용량이 지금과 같게 유지됩니다.
 *
 * @param req - Incoming Node request. 들어오는 Node 요청입니다.
 * @returns A Web `Request` carrying the same method, URL, headers, and body.
 *   같은 메서드·URL·헤더·본문을 가진 Web `Request`입니다.
 */
export function toWebRequest(req: IncomingMessage): Request {
  const method = (req.method ?? "GET").toUpperCase();
  // A mounted handler sees the prefix stripped from `url`, so the untouched
  // path comes from `originalUrl` whenever Express provides it. The property is
  // not part of the Node request type, hence the local read.
  // 마운트된 핸들러는 `url`에서 접두사가 잘린 값을 보므로, Express가 제공하는 경우
  // `originalUrl`에서 원래 경로를 가져옵니다. 이 속성은 Node 요청 타입에 없으므로
  // 지역적으로 읽습니다.
  const expressUrl: unknown = Reflect.get(req, "originalUrl");
  const target =
    typeof expressUrl === "string" && expressUrl.length > 0
      ? expressUrl
      : (req.url ?? "/");
  const url = new URL(target, requestOrigin(req));

  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(name, item);
      continue;
    }
    headers.set(name, value);
  }

  if (METHODS_WITHOUT_BODY.has(method)) {
    return new Request(url, { method, headers });
  }

  // `Readable.toWeb` yields the Node stream flavour of ReadableStream, which is
  // the same object the fetch body expects at runtime. The cast only bridges the
  // two lib.dom / @types/node declarations.
  // `Readable.toWeb`는 런타임에서 fetch 본문이 기대하는 것과 같은 스트림을
  // 반환하지만, 선언은 lib.dom과 @types/node로 나뉘어 있습니다. 이 캐스트는 두
  // 선언 사이의 간극만 메웁니다.
  const body = Readable.toWeb(req) as unknown as ReadableStream<Uint8Array>;
  const init: StreamingRequestInit = {
    method,
    headers,
    body,
    duplex: "half",
  };
  return new Request(url, init);
}

/**
 * Writes a Web `Response` back to the Node response stream.
 *
 * The body is piped, so a streamed storage export keeps working without
 * buffering the whole payload in memory.
 * Web `Response`를 Node 응답 스트림으로 기록합니다. 본문을 파이프하므로 스트리밍
 * 저장소 내보내기가 전체 페이로드를 메모리에 올리지 않고 동작합니다.
 *
 * @param res - Node response to write to. 기록 대상 Node 응답입니다.
 * @param response - Web response from the API router. API 라우터가 만든 Web 응답입니다.
 */
export async function sendWebResponse(
  res: ServerResponse,
  response: Response,
): Promise<void> {
  res.statusCode = response.status;
  response.headers.forEach((value, name) => {
    res.setHeader(name, value);
  });

  if (!response.body) {
    res.end();
    return;
  }

  // Same boundary as the request body: the runtime objects match, only the type
  // declarations differ.
  // 요청 본문과 같은 경계입니다. 런타임 객체는 같고 타입 선언만 다릅니다.
  const stream = Readable.fromWeb(
    response.body as unknown as Parameters<typeof Readable.fromWeb>[0],
  );
  await pipeline(stream, res);
}
