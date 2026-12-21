import { z } from "zod";
import type { NodeApiClient } from "@risuai/storage-remote/nodeApiClient";

export type NodeRealtimeWebSocketFrame = {
  id?: number;
  event: string;
  data?: unknown;
};

const frameEnvelopeSchema = z.object({
  event: z.string().min(1),
  id: z.unknown().optional(),
  data: z.unknown().optional(),
});

const frameIdSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/**
 * Narrows an untrusted WebSocket JSON message into a transport frame.
 * 신뢰할 수 없는 WebSocket JSON 메시지를 전송 프레임으로 좁힙니다.
 *
 * @param value - Parsed JSON message (unknown). 해석된 JSON 메시지(unknown)입니다.
 * @returns A typed frame, or null when the message is not an event. 형식화된 프레임 또는 null입니다.
 */
function parseWebSocketFrame(
  value: unknown,
): NodeRealtimeWebSocketFrame | null {
  const parsed = frameEnvelopeSchema.safeParse(value);
  if (!parsed.success) return null;
  const id = frameIdSchema.safeParse(parsed.data.id);
  return {
    ...(id.success ? { id: id.data } : {}),
    event: parsed.data.event,
    data: parsed.data.data,
  };
}

export type NodeRealtimeWebSocketOptions = {
  apiClient: NodeApiClient;
  auth: string;
  clientId: string;
  lastEventId: number | null;
  signal: AbortSignal;
  onFrame: (frame: NodeRealtimeWebSocketFrame) => Promise<void>;
};

type MessageChainState = {
  current: Promise<void>;
};

type WebSocketSession = {
  socket: WebSocket;
  options: NodeRealtimeWebSocketOptions;
  finish: (error?: Error) => void;
  messageChain: MessageChainState;
};

/**
 * Builds the authentication payload sent when the socket opens.
 * 소켓이 열릴 때 전송할 인증 페이로드를 생성합니다.
 *
 * @param options - WebSocket connection options. WebSocket 연결 옵션입니다.
 * @returns Serialized authentication payload. 직렬화된 인증 페이로드입니다.
 */
function buildAuthPayload(options: NodeRealtimeWebSocketOptions): string {
  return JSON.stringify({
    type: "authenticate",
    auth: options.auth,
    clientId: options.clientId,
    // Omit an absent cursor entirely. Older Node servers coerced null to
    // event id 0 and replayed their whole history on every fresh native
    // connection, including stale response-completion alarms.
    ...(options.lastEventId == null
      ? {}
      : { lastEventId: options.lastEventId }),
  });
}

/**
 * Parses one WebSocket message and forwards the resulting frame.
 * WebSocket 메시지 하나를 해석하고 결과 프레임을 전달합니다.
 *
 * @param options - WebSocket connection options. WebSocket 연결 옵션입니다.
 * @param data - String message payload. 문자열 메시지 페이로드입니다.
 */
async function processSocketMessage(
  options: NodeRealtimeWebSocketOptions,
  data: string,
): Promise<void> {
  let parsedMessage: unknown;
  try {
    parsedMessage = JSON.parse(data);
  } catch {
    return;
  }
  const frame = parseWebSocketFrame(parsedMessage);
  if (frame === null) return;
  await options.onFrame(frame);
}

/**
 * Attaches the open listener that authenticates the socket.
 * 소켓을 인증하는 open 리스너를 연결합니다.
 *
 * @param session - Active WebSocket session. 활성 WebSocket 세션입니다.
 */
function attachOpenHandler(session: WebSocketSession): void {
  session.socket.addEventListener("open", () => {
    session.socket.send(buildAuthPayload(session.options));
  });
}

/**
 * Attaches the message listener that serializes frame handling.
 * 프레임 처리를 직렬화하는 message 리스너를 연결합니다.
 *
 * @param session - Active WebSocket session. 활성 WebSocket 세션입니다.
 */
function attachMessageHandler(session: WebSocketSession): void {
  session.socket.addEventListener("message", (event) => {
    const data: unknown = event.data;
    if (typeof data !== "string") return;
    session.messageChain.current = session.messageChain.current
      .then(async () => {
        await processSocketMessage(session.options, data);
      })
      .catch((error) => {
        console.error("[NodeRealtimeSync] WebSocket event failed", error);
      });
  });
}

/**
 * Attaches close and error listeners that settle the session.
 * 세션을 종료하는 close 및 error 리스너를 연결합니다.
 *
 * @param session - Active WebSocket session. 활성 WebSocket 세션입니다.
 */
function attachCloseAndErrorHandlers(session: WebSocketSession): void {
  session.socket.addEventListener(
    "close",
    () => {
      void session.messageChain.current.finally(() => session.finish());
    },
    { once: true },
  );
  session.socket.addEventListener(
    "error",
    () => session.finish(new Error("Realtime WebSocket connection failed")),
    { once: true },
  );
}

/**
 * Native HTTP transports may buffer an endless SSE response. WebSocket keeps
 * realtime delivery independent from fetch streaming while preserving the
 * same event envelope and replay cursor used by the SSE transport.
 */
export async function consumeNodeRealtimeWebSocket(
  options: NodeRealtimeWebSocketOptions,
): Promise<void> {
  const url = new URL(options.apiClient.resolve("/api/realtime/ws"));
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";

  await new Promise<void>((resolve, reject) => {
    const socket = new WebSocket(url.toString());
    let settled = false;
    const messageChain: MessageChainState = { current: Promise.resolve() };

    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      options.signal.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve();
    };
    const abort = () => {
      try {
        socket.close();
      } finally {
        finish();
      }
    };

    options.signal.addEventListener("abort", abort, { once: true });
    const session: WebSocketSession = {
      socket,
      options,
      finish,
      messageChain,
    };
    attachOpenHandler(session);
    attachMessageHandler(session);
    attachCloseAndErrorHandlers(session);
  });
}
