import {
  createTRPCClient,
  createWSClient,
  httpBatchLink,
  wsLink,
  type TRPCClient,
  type TRPCWebSocketClient,
} from "@trpc/client";
import type { StorageTrpcRouter } from "../../../backend/api/trpc/router.ts";
import { STORAGE_TRPC_ENDPOINT } from "../../../shared/protocol/domain/storageWrites.ts";
import type { FetchTransport } from "../transport.ts";

/** Typed tRPC client bound to {@link StorageTrpcRouter}. {@link StorageTrpcRouter}에 바인딩된 타입 지정 tRPC 클라이언트. */
export type StorageTrpcClient = TRPCClient<StorageTrpcRouter>;

/**
 * WebSocket transport options for routing storage tRPC calls over `/api/v1/storage/ws`.
 * `/api/v1/storage/ws`로 저장소 tRPC 호출을 라우팅하기 위한 WebSocket 전송 옵션.
 */
export interface StorageTrpcWebSocketOptions {
  /** Resolves the HTTP(S) or WS(S) URL for `/api/v1/storage/ws`. `/api/v1/storage/ws`의 HTTP(S) 또는 WS(S) URL을 반환. */
  resolveUrl: () => string;
  /** Supplies the current `risu-auth` token for WS connection params. WS 연결 매개변수에 사용할 현재 `risu-auth` 토큰. */
  getAuth: () => Promise<string>;
  /** Stable client session identifier forwarded as `sourceClientId`. `sourceClientId`로 전달할 클라이언트 세션 식별자. */
  clientId: string;
  /** Optional WebSocket constructor override for Node tests. Node 테스트용 선택적 WebSocket 생성자. */
  WebSocketImpl?: typeof WebSocket;
}

/** Handle pairing a typed tRPC client with optional WS cleanup. 타입 지정 tRPC 클라이언트와 선택적 WS 정리 핸들. */
export interface StorageTrpcConnection {
  readonly client: StorageTrpcClient;
  close(): void;
}

const HTTP_BATCH_MAX_ITEMS = 32;

/**
 * Normalizes an HTTP(S), WS(S), or relative endpoint path into a WebSocket URL.
 * HTTP(S)·WS(S) 또는 상대 경로를 WebSocket URL로 정규화한다.
 *
 * @param rawUrl - Raw endpoint URL or path. 원시 엔드포인트 URL 또는 경로.
 * @returns Normalized `ws://` or `wss://` URL. 정규화된 `ws://` 또는 `wss://` URL.
 */
function toWebSocketUrl(rawUrl: string): string {
  if (rawUrl.startsWith("ws://") || rawUrl.startsWith("wss://")) {
    return rawUrl;
  }
  if (rawUrl.startsWith("https://")) {
    return `wss://${rawUrl.slice("https://".length)}`;
  }
  if (rawUrl.startsWith("http://")) {
    return `ws://${rawUrl.slice("http://".length)}`;
  }
  const baseOrigin =
    typeof globalThis.location !== "undefined" && globalThis.location.origin
      ? globalThis.location.origin
      : "http://localhost";
  const resolved = new URL(rawUrl, baseOrigin);
  resolved.protocol = resolved.protocol === "https:" ? "wss:" : "ws:";
  return resolved.toString();
}

/**
 * Creates a typed tRPC client backed by `httpBatchLink` (or `wsLink` when
 * WebSocket options are provided).
 * `httpBatchLink`(또는 WebSocket 옵션이 주어진 경우 `wsLink`)에 기반한 타입 지정
 * tRPC 클라이언트를 생성한다.
 *
 * @param transport - Fetch-compatible HTTP or Web Worker transport. Fetch 호환 HTTP 또는 Web Worker 전송 계층.
 * @param wsOptions - Optional WebSocket connection configuration. 선택적 WebSocket 연결 설정.
 * @returns Typed tRPC client and teardown hook. 타입 지정 tRPC 클라이언트와 정리 훅.
 */
export function createStorageTrpcClient(
  transport: FetchTransport,
  wsOptions?: StorageTrpcWebSocketOptions,
): StorageTrpcConnection {
  if (wsOptions) {
    const wsClient: TRPCWebSocketClient = createWSClient({
      url: () => toWebSocketUrl(wsOptions.resolveUrl()),
      WebSocket: wsOptions.WebSocketImpl,
      connectionParams: async () => ({
        auth: await wsOptions.getAuth(),
        clientId: wsOptions.clientId,
      }),
      keepAlive: {
        enabled: true,
        intervalMs: 25_000,
        pongTimeoutMs: 5_000,
      },
    });
    const client = createTRPCClient<StorageTrpcRouter>({
      links: [wsLink({ client: wsClient })],
    });
    return {
      client,
      close: () => {
        void wsClient.close();
      },
    };
  }

  const client = createTRPCClient<StorageTrpcRouter>({
    links: [
      httpBatchLink({
        url: STORAGE_TRPC_ENDPOINT,
        methodOverride: "POST",
        maxItems: HTTP_BATCH_MAX_ITEMS,
        fetch: transport,
      }),
    ],
  });
  return {
    client,
    close: () => {},
  };
}
