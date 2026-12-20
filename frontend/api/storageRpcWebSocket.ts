import { objectProperty } from "../../shared/protocol/objectProperty.ts";
import {
  asBoolean,
  asEntries,
  asNumber,
  asObject,
  asString,
} from "./rpc/wireFields.ts";

/**
 * Wire payload shape returned by a storage RPC invocation over WebSocket.
 * WebSocket을 통한 저장소 RPC 호출이 반환하는 와이어 페이로드 형식입니다.
 */
export interface StorageRpcSocketWirePayload {
  result?: unknown;
  __type?: string;
  entries?: [unknown, unknown][];
  error?: string;
  ok?: boolean;
  code?: string;
  status?: number;
}

/**
 * Error thrown when a WebSocket storage RPC cannot be sent or is interrupted
 * because the socket disconnected before a response arrived.
 * 응답이 도착하기 전에 소켓이 연결되지 않았거나 끊겨 WebSocket 저장소 RPC를
 * 완료할 수 없을 때 발생하는 오류입니다.
 */
export class StorageRpcWebSocketDisconnectedError extends Error {
  constructor(message = "Storage RPC WebSocket disconnected") {
    super(message);
    this.name = "StorageRpcWebSocketDisconnectedError";
  }
}

/**
 * A single wire-level storage RPC argument: any JSON-encodable value a caller
 * may pass to a domain method. `undefined` arguments are encoded by the client
 * as a `{ __type: "undefined" }` sentinel before being sent.
 * 와이어 수준의 단일 저장소 RPC 인수: 호출자가 도메인 메서드에 넘길 수 있는
 * JSON 인코딩 가능한 모든 값. `undefined` 인수는 전송 전에 클라이언트가
 * `{ __type: "undefined" }` 센티넬로 인코딩합니다.
 */
export type StorageRpcWireArg =
  | string
  | number
  | boolean
  | null
  | object
  | undefined;

/**
 * Minimal socket transport contract consumed by `RpcSqlStorage`.
 * `RpcSqlStorage`가 사용하는 최소 소켓 전송 계약입니다.
 */
export interface StorageRpcSocketTransport {
  /** Returns true once the socket is open and authenticated. 소켓이 열리고 인증되었으면 true를 반환합니다. */
  isReady(): boolean;
  /** Starts connecting in the background if not already connected or connecting. 연결 중이 아니면 백그라운드에서 연결을 시작합니다. */
  ensureConnected(): void;
  /** Sends a single RPC frame over the authenticated socket. 인증된 소켓으로 단일 RPC 프레임을 전송합니다. */
  call(
    domain: string,
    method: string,
    encodedArgs: StorageRpcWireArg[],
  ): Promise<StorageRpcSocketWirePayload>;
  /** Permanently closes the socket and cancels pending calls and reconnects. 소켓을 영구 종료하고 대기 호출과 재연결을 취소합니다. */
  close(): void;
}

/**
 * Minimal WebSocket-compatible instance interface shared by browser `WebSocket` and Node `ws`.
 * 브라우저 `WebSocket`과 Node `ws`가 공통으로 만족하는 최소 인스턴스 인터페이스입니다.
 */
export interface StorageRpcWebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(
    type: "open" | "message" | "close" | "error",
    listener: (event: { data?: unknown; code?: number }) => void,
  ): void;
}

/**
 * Constructor signature for a WebSocket-compatible implementation.
 * WebSocket 호환 구현체의 생성자 시그니처입니다.
 */
export type StorageRpcWebSocketConstructor = new (
  url: string,
) => StorageRpcWebSocketLike;

/**
 * Options for constructing a {@link StorageRpcWebSocketClient}.
 * {@link StorageRpcWebSocketClient} 생성 옵션입니다.
 */
export interface StorageRpcWebSocketClientOptions {
  /** Resolves the HTTP(S) or WS(S) URL for `/api/v1/storage/ws`. `/api/v1/storage/ws`의 HTTP(S) 또는 WS(S) URL을 반환합니다. */
  resolveUrl: () => string;
  /** Supplies the current `risu-auth` token for authentication. 인증에 사용할 현재 `risu-auth` 토큰을 반환합니다. */
  getAuth: () => Promise<string>;
  /** Stable client session identifier forwarded as `sourceClientId`. `sourceClientId`로 전달할 클라이언트 세션 식별자입니다. */
  clientId: string;
  /** Optional WebSocket constructor override (defaults to `globalThis.WebSocket`). 선택적 WebSocket 생성자 재정의(기본값은 `globalThis.WebSocket`)입니다. */
  WebSocketImpl?: StorageRpcWebSocketConstructor;
  /** Per-call timeout in milliseconds (defaults to 60_000). 호출당 타임아웃(밀리초, 기본값 60_000)입니다. */
  callTimeoutMs?: number;
}

const WS_OPEN = 1;
const RECONNECT_BASE_DELAY_MS = 1_000;
const RECONNECT_MAX_DELAY_MS = 30_000;
const DEFAULT_CALL_TIMEOUT_MS = 60_000;

interface PendingSocketCall {
  domain: string;
  method: string;
  resolve: (payload: StorageRpcSocketWirePayload) => void;
  reject: (reason: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** Control fields plus the wire payload of one decoded socket frame. */
interface SocketRpcFrame {
  type: string | undefined;
  id: number | undefined;
  payload: StorageRpcSocketWirePayload;
}

/**
 * Persistent multiplexed WebSocket client for `/api/v1/storage/ws` with
 * exponential-backoff reconnect and zero-buffer memory footprint.
 * 지수 백오프 재연결과 최소 메모리 사용으로 `/api/v1/storage/ws`를 멀티플렉싱하는
 * 지속형 WebSocket 클라이언트입니다.
 */
export class StorageRpcWebSocketClient implements StorageRpcSocketTransport {
  private readonly options: StorageRpcWebSocketClientOptions;
  private readonly callTimeoutMs: number;
  private socket: StorageRpcWebSocketLike | null = null;
  private authenticated = false;
  private connecting = false;
  private closed = false;
  private nextId = 0;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly pending = new Map<number, PendingSocketCall>();

  /**
   * Creates a new WebSocket RPC client without opening a connection immediately.
   * 즉시 연결을 열지 않고 새 WebSocket RPC 클라이언트를 생성합니다.
   *
   * @param options - URL resolver, auth provider, and client session ID. URL 해석기·인증 제공자·클라이언트 세션 ID입니다.
   */
  constructor(options: StorageRpcWebSocketClientOptions) {
    this.options = options;
    this.callTimeoutMs = options.callTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
  }

  /**
   * Returns true when the underlying socket is open and authenticated.
   * 내부 소켓이 열려 있고 인증까지 완료되었으면 true를 반환합니다.
   */
  isReady(): boolean {
    return (
      !this.closed &&
      this.authenticated &&
      this.socket !== null &&
      this.socket.readyState === WS_OPEN
    );
  }

  /**
   * Initiates a background connection if the client is idle and not closed.
   * 클라이언트가 유휴 상태이고 종료되지 않았으면 백그라운드 연결을 시작합니다.
   */
  ensureConnected(): void {
    if (
      this.closed ||
      this.connecting ||
      this.socket !== null ||
      this.reconnectTimer !== null
    ) {
      return;
    }
    void this.connect();
  }

  /**
   * Sends a single storage RPC call over the authenticated WebSocket.
   * 인증된 WebSocket을 통해 단일 저장소 RPC 호출을 전송합니다.
   *
   * @param domain - Target storage domain. 대상 저장소 도메인입니다.
   * @param method - Target method name. 대상 메서드 이름입니다.
   * @param encodedArgs - Wire-encoded arguments array. 와이어 인코딩된 인자 배열입니다.
   * @returns Wire response payload. 와이어 응답 페이로드입니다.
   */
  call(
    domain: string,
    method: string,
    encodedArgs: StorageRpcWireArg[],
  ): Promise<StorageRpcSocketWirePayload> {
    if (!this.isReady() || !this.socket) {
      return Promise.reject(
        new StorageRpcWebSocketDisconnectedError(
          "Storage RPC WebSocket is not ready",
        ),
      );
    }

    const id = ++this.nextId;
    const socket = this.socket;

    return new Promise<StorageRpcSocketWirePayload>((resolve, reject) => {
      const timer = setTimeout(() => {
        const entry = this.pending.get(id);
        if (!entry) return;
        this.pending.delete(id);
        entry.reject(
          new Error(
            `Storage RPC timed out (${domain}.${method}) after ${this.callTimeoutMs}ms`,
          ),
        );
      }, this.callTimeoutMs);

      this.pending.set(id, { domain, method, resolve, reject, timer });

      try {
        socket.send(
          JSON.stringify({
            type: "rpc",
            id,
            domain,
            method,
            args: encodedArgs,
          }),
        );
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(
          new StorageRpcWebSocketDisconnectedError(
            error instanceof Error ? error.message : String(error),
          ),
        );
      }
    });
  }

  /**
   * Permanently closes the WebSocket client, cancels reconnects, and rejects all pending calls.
   * WebSocket 클라이언트를 영구 종료하고 재연결을 취소하며 대기 중인 모든 호출을 거부합니다.
   */
  close(): void {
    this.closed = true;
    this.authenticated = false;
    this.connecting = false;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const socket = this.socket;
    this.socket = null;
    this.rejectAllPending(
      new StorageRpcWebSocketDisconnectedError("Storage RPC WebSocket closed"),
    );
    if (socket) {
      try {
        socket.close(1000, "Client closed");
      } catch {
        // Ignore teardown errors on already-closed sockets.
        // 이미 종료된 소켓의 정리 오류는 무시합니다.
      }
    }
  }

  /**
   * Opens and authenticates a fresh WebSocket connection to `/api/v1/storage/ws`.
   * `/api/v1/storage/ws`로 새 WebSocket 연결을 열고 인증합니다.
   */
  private async connect(): Promise<void> {
    if (this.closed || this.connecting || this.socket !== null) return;
    const wsCtor = this.resolveWebSocketCtor();
    if (!wsCtor) return;

    this.connecting = true;
    try {
      const auth = await this.options.getAuth();
      if (this.isClosed()) return;

      const socket = new wsCtor(this.resolveSocketUrl());
      this.socket = socket;
      this.authenticated = false;
      this.attachSocketListeners(socket, auth);
    } catch {
      this.socket = null;
      this.authenticated = false;
      this.scheduleReconnect();
    } finally {
      this.connecting = false;
    }
  }

  /**
   * Resolves the WebSocket constructor, preferring the injected override and
   * falling back to the global `WebSocket` when available.
   * WebSocket 생성자를 해석하며, 주입된 재정의 우선, 사용할 수 있으면 전역
   * `WebSocket`으로 폴백합니다.
   */
  private resolveWebSocketCtor(): StorageRpcWebSocketConstructor | undefined {
    return this.options.WebSocketImpl ?? globalThis.WebSocket;
  }

  /**
   * Reports whether the client was permanently closed.
   * 클라이언트가 영구 종료되었는지 보고합니다.
   */
  private isClosed(): boolean {
    return this.closed;
  }

  /**
   * Resolves the configured URL with an `ws:`/`wss:` protocol.
   * 설정된 URL을 `ws:`/`wss:` 프로토콜로 해석합니다.
   */
  private resolveSocketUrl(): string {
    const resolved = new URL(this.options.resolveUrl());
    resolved.protocol = resolved.protocol === "https:" ? "wss:" : "ws:";
    return resolved.toString();
  }

  /**
   * Registers the open, message, close, and error listeners of one socket.
   * 하나의 소켓에 open·message·close·error 리스너를 등록합니다.
   */
  private attachSocketListeners(
    socket: StorageRpcWebSocketLike,
    auth: string,
  ): void {
    socket.addEventListener("open", () => {
      this.handleOpen(socket, auth);
    });
    socket.addEventListener("message", (event) => {
      this.handleMessage(socket, event.data);
    });
    const handleDisconnect = () => {
      this.handleDisconnect(socket);
    };
    socket.addEventListener("close", handleDisconnect);
    socket.addEventListener("error", handleDisconnect);
  }

  /**
   * Sends the authenticate frame when the socket is still the active one.
   * 소켓이 아직 활성 소켓일 때 인증 프레임을 전송합니다.
   */
  private handleOpen(socket: StorageRpcWebSocketLike, auth: string): void {
    if (this.closed || this.socket !== socket) {
      socket.close();
      return;
    }
    try {
      socket.send(
        JSON.stringify({
          type: "authenticate",
          auth,
          clientId: this.options.clientId,
        }),
      );
    } catch {
      socket.close();
    }
  }

  /**
   * Decodes one message frame and dispatches authentication or RPC results.
   * 메시지 프레임 하나를 디코딩하여 인증 또는 RPC 결과를 분배합니다.
   */
  private handleMessage(
    socket: StorageRpcWebSocketLike,
    data: unknown,
  ): void {
    if (this.socket !== socket) return;
    const text = eventText(data);
    if (!text) return;
    const frame = parseFrame(text);
    if (!frame) return;
    if (frame.type === "authenticated") {
      this.authenticated = true;
      this.reconnectAttempt = 0;
      return;
    }
    if (frame.type === "rpc_result" && frame.id !== undefined) {
      this.settleRpcResult(frame);
    }
  }

  /**
   * Resolves or rejects the pending call matching a decoded RPC result frame.
   * 디코딩된 RPC 결과 프레임과 일치하는 대기 호출을 반환하거나 거부합니다.
   */
  private settleRpcResult(frame: SocketRpcFrame): void {
    const id = frame.id;
    if (id === undefined) return;
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    clearTimeout(entry.timer);
    if (frame.payload.ok === false) {
      const detail = frame.payload.error ?? `status ${frame.payload.status ?? 500}`;
      entry.reject(
        new Error(
          `Storage RPC failed (${entry.domain}.${entry.method}): ${detail}`,
        ),
      );
      return;
    }
    entry.resolve(frame.payload);
  }

  /**
   * Tears down a stale socket, rejects pending calls, and schedules a reconnect.
   * 오래된 소켓을 정리하고 대기 호출을 거부한 뒤 재연결을 예약합니다.
   */
  private handleDisconnect(socket: StorageRpcWebSocketLike): void {
    if (this.socket !== socket) return;
    this.socket = null;
    this.authenticated = false;
    this.connecting = false;
    this.rejectAllPending(new StorageRpcWebSocketDisconnectedError());
    this.scheduleReconnect();
  }

  /**
   * Schedules a reconnect attempt with bounded exponential backoff.
   * 상한이 있는 지수 백오프로 재연결 시도를 예약합니다.
   */
  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer !== null) return;
    const delay = Math.min(
      RECONNECT_BASE_DELAY_MS * 2 ** this.reconnectAttempt,
      RECONNECT_MAX_DELAY_MS,
    );
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
  }

  /**
   * Rejects all in-flight RPC promises and clears their timeout timers.
   * 진행 중인 모든 RPC 프로미스를 거부하고 타임아웃 타이머를 해제합니다.
   *
   * @param error - Rejection error. 거부 사유 오류입니다.
   */
  private rejectAllPending(error: Error): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
  }
}

/**
 * Converts a socket message payload into text, mirroring the original
 * stringification of non-string frame data.
 * 소켓 메시지 페이로드를 텍스트로 변환하며, 문자열이 아닌 프레임 데이터의
 * 기존 문자열화를 반영합니다.
 *
 * @param data - Socket event data. 소켓 이벤트 데이터입니다.
 * @returns Text content, empty for nullish data. 텍스트 내용, nullish 데이터인 경우 빈 문자열입니다.
 */
function eventText(data: unknown): string {
  if (typeof data === "string") return data;
  if (data == null) return "";
  return String(data);
}

/**
 * Parses one socket text frame into control fields and a wire payload,
 * returning null for unparseable or non-object frames.
 * 소켓 텍스트 프레임 하나를 제어 필드와 와이어 페이로드로 파싱하며,
 * 파싱할 수 없거나 객체가 아닌 프레임에 대해서는 null을 반환합니다.
 *
 * @param text - Raw frame text. 원시 프레임 텍스트입니다.
 * @returns Decoded frame, or null. 디코딩된 프레임 또는 null입니다.
 */
function parseFrame(text: string): SocketRpcFrame | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const frame = asObject(parsed);
  if (!frame) return null;
  return {
    type: asString(objectProperty(frame, "type")),
    id: asNumber(objectProperty(frame, "id")),
    payload: {
      result: objectProperty(frame, "result"),
      __type: asString(objectProperty(frame, "__type")),
      entries: asEntries(objectProperty(frame, "entries")),
      error: asString(objectProperty(frame, "error")),
      ok: asBoolean(objectProperty(frame, "ok")),
      code: asString(objectProperty(frame, "code")),
      status: asNumber(objectProperty(frame, "status")),
    },
  };
}
