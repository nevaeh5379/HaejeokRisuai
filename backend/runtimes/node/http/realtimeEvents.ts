/**
 * Lifecycle state accepted by realtime generation synchronization.
 * 실시간 생성 동기화에서 허용하는 생명주기 상태.
 */
export type { GenerationLifecycleState } from "../../../../shared/protocol/src/realtimeEvents.ts";

import type {
  GenerationLifecycleState,
  RealtimeBroadcastEventName,
  RealtimeEventEnvelope,
  RealtimeEventMap,
  RealtimeEventName,
  RealtimeEventPayload,
  RealtimeGenerationState,
  RealtimeTransientEventName,
} from "../../../../shared/protocol/src/realtimeEvents.ts";

/**
 * Validated generation state retained and broadcast by the hub.
 * 허브가 보관하고 전파하는 검증된 생성 상태.
 */
export interface GenerationStateRecord extends RealtimeGenerationState {
  readonly updatedAt: number;
}

/**
 * Minimal WebSocket contract used by the realtime event hub.
 * 실시간 이벤트 허브가 사용하는 최소 WebSocket 계약.
 */
export interface RealtimeWebSocket {
  readonly readyState: number;
  send(frame: string): void;
  ping?(): void;
  once(event: "close" | "error", listener: () => void): unknown;
}

/**
 * Optional settings bounding heartbeat, replay history, and generation age.
 * 하트비트, 재생 기록, 생성 상태 보존 시간을 제한하는 선택 설정.
 */
export interface RealtimeEventHubOptions {
  readonly heartbeatMs?: number;
  readonly historyLimit?: number;
  readonly generationMaxAgeMs?: number;
}

/**
 * Connection metadata supplied after WebSocket authentication.
 * WebSocket 인증 후 전달되는 연결 메타데이터.
 */
export interface RealtimeWebSocketOptions {
  readonly clientId?: unknown;
  readonly lastEventId?: unknown;
}

/**
 * Raw generation-state update received at the HTTP boundary.
 * HTTP 경계에서 수신한 원시 생성 상태 갱신값.
 */
export interface GenerationStateInput {
  readonly chatId?: unknown;
  readonly lifecycleId?: unknown;
  readonly state?: unknown;
  readonly error?: unknown;
}

/**
 * Public operations exposed by a realtime event hub.
 * 실시간 이벤트 허브의 공개 인터페이스.
 */
export interface RealtimeEventHub {
  connect(request: Request): Response;
  connectWebSocket(
    ws: RealtimeWebSocket,
    options?: RealtimeWebSocketOptions,
  ): void;
  broadcast<K extends RealtimeBroadcastEventName>(
    event: K,
    data: RealtimeEventMap[K],
  ): void;
  broadcastTransient<K extends RealtimeTransientEventName>(
    event: K,
    data: RealtimeEventMap[K],
  ): void;
  updateGenerationState(
    input: GenerationStateInput | null | undefined,
    sourceClientId: unknown,
  ): GenerationStateRecord | null;
  cancelGeneration(
    chatId: string,
    sourceClientId: unknown,
  ): GenerationStateRecord | null;
  listActiveGenerations(): GenerationStateRecord[];
  clientCount(): number;
  latestEventId(): number;
}

interface RealtimeEventRecord {
  readonly id?: number;
  readonly event: RealtimeEventName;
  readonly data: RealtimeEventPayload;
}

interface BroadcastEventRecord extends RealtimeEventRecord {
  readonly id: number;
  readonly data: RealtimeEventEnvelope;
}

interface SseClient {
  readonly transport: "sse";
  readonly clientId: string | null;
  send(chunk: string): boolean;
}

interface WebSocketClient {
  readonly transport: "websocket";
  readonly ws: RealtimeWebSocket;
  readonly clientId: string | null;
}

type RealtimeClient = SseClient | WebSocketClient;

/** Shared mutable hub state passed to module-level helpers. 모듈 수준 헬퍼에 전달되는 허브 공유 가변 상태. */
interface HubState {
  readonly heartbeatMs: number;
  readonly historyLimit: number;
  readonly generationMaxAgeMs: number;
  readonly clients: Set<RealtimeClient>;
  readonly history: BroadcastEventRecord[];
  readonly activeGenerations: Map<string, GenerationStateRecord>;
  sequence: number;
}

/**
 * Parses a raw value into an accepted generation lifecycle state.
 * 원시 값을 허용된 생성 생명주기 상태로 파싱한다.
 *
 * @param value - Value to inspect. 검사할 값.
 * @returns Lifecycle state, or null when unaccepted. 허용된 생명주기 상태 (미허용 시 null).
 */
function acceptedLifecycleState(
  value: unknown,
): GenerationLifecycleState | null {
  if (
    value === "started" ||
    value === "finished" ||
    value === "failed" ||
    value === "aborted"
  ) {
    return value;
  }
  return null;
}

/**
 * Normalizes a client identifier for use in realtime records.
 * 실시간 레코드용 클라이언트 식별자를 정규화한다.
 *
 * @param value - Raw client identifier. 원시 클라이언트 식별자.
 * @returns Trimmed identifier up to 128 characters, or null. 최대 128자의 정리된 식별자 (없거나 초과 시 null).
 */
export function normalizeClientId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed: string = value.trim();
  return trimmed.length > 0 && trimmed.length <= 128 ? trimmed : null;
}

/** Trims a string value, or returns an empty string for non-strings. 문자열을 정리하며 비문자열이면 빈 문자열을 반환한다. */
function trimmedText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Writes an event using the SSE wire format. 이벤트를 SSE 형식으로 기록한다. */
function writeEvent(client: SseClient, record: RealtimeEventRecord): boolean {
  let frame = "";
  if (record.id !== undefined) frame += `id: ${record.id}\n`;
  frame += `event: ${record.event}\n`;
  frame += `data: ${JSON.stringify(record.data)}\n\n`;
  return client.send(frame);
}

/** Allocates the next shared event ID. 다음 공용 이벤트 ID를 할당한다. */
function makeBroadcastEvent<K extends RealtimeBroadcastEventName>(
  state: HubState,
  event: K,
  data: RealtimeEventMap[K],
): BroadcastEventRecord {
  state.sequence += 1;
  const envelope: RealtimeEventEnvelope<K> = { ...data, eventId: state.sequence };
  return { id: state.sequence, event, data: envelope };
}

/** Sends a record through the client's transport. 클라이언트의 전송 방식으로 레코드를 전송한다. */
function sendToClient(
  client: RealtimeClient,
  record: RealtimeEventRecord,
): boolean {
  if (client.transport === "websocket") {
    if (client.ws.readyState !== 1) return false;
    client.ws.send(JSON.stringify(record));
    return true;
  }
  return writeEvent(client, record);
}

/** Delivers a record to every client, dropping unreachable ones. 모든 클라이언트에 레코드를 전달하고 연결 끊긴 클라이언트를 제거한다. */
function deliverRecord(state: HubState, record: RealtimeEventRecord): void {
  for (const client of state.clients) {
    try {
      if (!sendToClient(client, record)) state.clients.delete(client);
    } catch {
      state.clients.delete(client);
    }
  }
}

/** Broadcasts and retains a replayable event. 재생 가능한 이벤트를 보관하고 전파한다. */
function broadcastRetained<K extends RealtimeBroadcastEventName>(
  state: HubState,
  event: K,
  data: RealtimeEventMap[K],
): void {
  const record: BroadcastEventRecord = makeBroadcastEvent(state, event, data);
  state.history.push(record);
  if (state.history.length > state.historyLimit) {
    state.history.splice(0, state.history.length - state.historyLimit);
  }
  deliverRecord(state, record);
}

/** Sends an ephemeral event without storing it in replay history. 재생 기록에 저장하지 않고 일시 이벤트를 전송한다. */
function broadcastEphemeral<K extends RealtimeTransientEventName>(
  state: HubState,
  event: K,
  data: RealtimeEventMap[K],
): void {
  deliverRecord(state, { event, data });
}

/** Removes generation states older than the retention window. 보존 시간을 넘긴 생성 상태를 제거한다. */
function pruneGenerationStates(state: HubState): void {
  const cutoff: number = Date.now() - state.generationMaxAgeMs;
  for (const [chatId, record] of state.activeGenerations) {
    if (record.updatedAt < cutoff) state.activeGenerations.delete(chatId);
  }
}

/** Extracts the failure message for a failed generation. 실패한 생성의 오류 메시지를 추출한다. */
function failureErrorText(
  input: GenerationStateInput | null | undefined,
  failed: boolean,
): string | undefined {
  if (!failed) return undefined;
  return typeof input?.error === "string" ? input.error.slice(0, 8000) : undefined;
}

/** Validates and builds a generation record from raw HTTP input. 원시 HTTP 입력에서 생성 레코드를 검증하고 생성한다. */
function buildGenerationRecord(
  input: GenerationStateInput | null | undefined,
  sourceClientId: unknown,
  updatedAt: number,
): GenerationStateRecord | null {
  const chatId: string = trimmedText(input?.chatId);
  const lifecycleId: string = trimmedText(input?.lifecycleId);
  const lifecycleState: GenerationLifecycleState | null =
    acceptedLifecycleState(input?.state);
  if (lifecycleState === null) return null;
  if (
    chatId.length === 0 ||
    chatId.length > 256 ||
    lifecycleId.length === 0 ||
    lifecycleId.length > 128
  ) {
    return null;
  }
  return {
    chatId,
    lifecycleId,
    state: lifecycleState,
    sourceClientId: normalizeClientId(sourceClientId),
    error: failureErrorText(input, lifecycleState === "failed"),
    updatedAt,
  };
}

/** Returns current non-expired generation states. 만료되지 않은 현재 생성 상태 목록을 반환한다. */
function listActiveGenerationsState(
  state: HubState,
): GenerationStateRecord[] {
  pruneGenerationStates(state);
  return [...state.activeGenerations.values()];
}

/** Checks whether a raw last-event-id cursor carries a value. 원시 last-event-id 커서에 값이 있는지 확인한다. */
function hasCursorValue(rawLastEventId: unknown): boolean {
  if (typeof rawLastEventId === "number") {
    return Number.isFinite(rawLastEventId);
  }
  if (typeof rawLastEventId === "string") {
    return rawLastEventId.trim().length > 0;
  }
  return false;
}

/** Whether a parsed cursor requires a full resynchronization. 파싱된 커서가 전체 재동기화를 요구하는지 여부. */
function needsResync(
  lastEventId: number,
  sequence: number,
  oldestRetainedId: number,
): boolean {
  if (lastEventId > sequence) return true;
  return lastEventId < sequence && lastEventId < oldestRetainedId - 1;
}

/** Replays missed events or requests a full resynchronization. 누락 이벤트를 재생하거나 전체 재동기화를 요청한다. */
function replayClient(
  state: HubState,
  client: RealtimeClient,
  rawLastEventId: unknown,
): void {
  if (!hasCursorValue(rawLastEventId)) return;
  const lastEventId: number = Number(rawLastEventId);
  if (!Number.isSafeInteger(lastEventId) || lastEventId < 0) return;
  const oldestRetainedId: number =
    state.history.length > 0 ? state.history[0].id : state.sequence + 1;

  if (needsResync(lastEventId, state.sequence, oldestRetainedId)) {
    sendToClient(client, {
      event: "resync-required",
      data: { latestEventId: state.sequence, oldestRetainedId },
    });
    return;
  }
  for (const record of state.history) {
    if (record.id > lastEventId) sendToClient(client, record);
  }
}

/** Registers a client and sends its ready snapshot. 클라이언트를 등록하고 준비 스냅샷을 전송한다. */
function readyClient(state: HubState, client: RealtimeClient): void {
  state.clients.add(client);
  sendToClient(client, {
    event: "ready",
    data: {
      clientId: client.clientId,
      connectedAt: Date.now(),
      latestEventId: state.sequence,
      activeGenerations: listActiveGenerationsState(state),
    },
  });
}

/** Establishes an SSE client and starts its heartbeat. SSE 클라이언트를 연결하고 하트비트를 시작한다. */
function connectSse(state: HubState, request: Request): Response {
  const encoder = new TextEncoder();
  let client: SseClient | null = null;
  let closed = false;
  let heartbeat: NodeJS.Timeout | null = null;
  let streamController: ReadableStreamDefaultController<Uint8Array> | null =
    null;

  const close = (): void => {
    if (closed) return;
    closed = true;
    if (heartbeat) clearInterval(heartbeat);
    if (client) state.clients.delete(client);
    try {
      streamController?.close();
    } catch {
      // The stream may already be closed or errored. 스트림이 이미 닫혔거나 오류 상태일 수 있다.
    }
  };

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      streamController = controller;
      client = {
        transport: "sse",
        clientId: normalizeClientId(request.headers.get("x-risu-client-id")),
        send(chunk: string): boolean {
          if (closed) return false;
          try {
            controller.enqueue(encoder.encode(chunk));
            return true;
          } catch {
            return false;
          }
        },
      };
      replayClient(state, client, request.headers.get("last-event-id"));
      readyClient(state, client);
      heartbeat = setInterval((): void => {
        if (closed || !client) return;
        if (!client.send(`: heartbeat ${Date.now()}\n\n`)) close();
      }, state.heartbeatMs);
      heartbeat.unref();
    },
    cancel() {
      close();
    },
  });

  request.signal.addEventListener("abort", close, { once: true });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

/** Establishes a WebSocket client and starts its heartbeat. WebSocket 클라이언트를 연결하고 하트비트를 시작한다. */
function connectWebSocketClient(
  state: HubState,
  ws: RealtimeWebSocket,
  connectionOptions: RealtimeWebSocketOptions,
): void {
  const client: WebSocketClient = {
    transport: "websocket",
    ws,
    clientId: normalizeClientId(connectionOptions.clientId),
  };
  replayClient(state, client, connectionOptions.lastEventId);
  readyClient(state, client);

  const heartbeat: NodeJS.Timeout = setInterval((): void => {
    if (ws.readyState !== 1) return;
    try {
      ws.ping?.();
    } catch {
      // Transport failures are handled by the close callback. 전송 실패 정리는 종료 콜백이 처리한다.
    }
  }, state.heartbeatMs);
  heartbeat.unref();

  const close: () => void = (): void => {
    clearInterval(heartbeat);
    state.clients.delete(client);
  };
  ws.once("close", close);
  ws.once("error", close);
}

/** Validates, stores, and broadcasts a generation-state update. 생성 상태 갱신을 검증하고 보관한 뒤 전파한다. */
function updateGenerationStateIn(
  state: HubState,
  input: GenerationStateInput | null | undefined,
  sourceClientId: unknown,
): GenerationStateRecord | null {
  pruneGenerationStates(state);
  const record: GenerationStateRecord | null = buildGenerationRecord(
    input,
    sourceClientId,
    Date.now(),
  );
  if (record === null) return null;

  if (record.state === "started") {
    state.activeGenerations.set(record.chatId, record);
  } else if (
    state.activeGenerations.get(record.chatId)?.lifecycleId ===
    record.lifecycleId
  ) {
    state.activeGenerations.delete(record.chatId);
  }

  broadcastRetained(state, "generation-state", record);
  return record;
}

/** Aborts an active generation retained for the chat. 채팅에 보관 중인 활성 생성을 중단한다. */
function cancelGenerationIn(
  state: HubState,
  chatId: string,
  sourceClientId: unknown,
): GenerationStateRecord | null {
  pruneGenerationStates(state);
  const active = state.activeGenerations.get(chatId);
  if (!active) return null;
  return updateGenerationStateIn(
    state,
    { chatId, lifecycleId: active.lifecycleId, state: "aborted" },
    sourceClientId,
  );
}

/**
 * Creates an in-memory hub that broadcasts realtime events over SSE and WebSocket.
 * SSE와 WebSocket으로 실시간 이벤트를 전파하는 메모리 내 허브를 생성한다.
 *
 * @param options - Heartbeat and retention limits. 하트비트 및 보존 제한 설정.
 * @returns Configured realtime event hub. 설정된 실시간 이벤트 허브.
 */
export function createRealtimeEventHub(
  options: RealtimeEventHubOptions = {},
): RealtimeEventHub {
  const state: HubState = {
    heartbeatMs: options.heartbeatMs ?? 15_000,
    historyLimit: options.historyLimit ?? 512,
    generationMaxAgeMs: options.generationMaxAgeMs ?? 60 * 60 * 1000,
    clients: new Set<RealtimeClient>(),
    history: [],
    activeGenerations: new Map<string, GenerationStateRecord>(),
    sequence: 0,
  };

  return {
    connect: (request: Request): Response => connectSse(state, request),
    connectWebSocket: (
      ws: RealtimeWebSocket,
      connectionOptions?: RealtimeWebSocketOptions,
    ): void => {
      connectWebSocketClient(state, ws, connectionOptions ?? {});
    },
    broadcast: <K extends RealtimeBroadcastEventName>(
      event: K,
      data: RealtimeEventMap[K],
    ): void => {
      broadcastRetained(state, event, data);
    },
    broadcastTransient: <K extends RealtimeTransientEventName>(
      event: K,
      data: RealtimeEventMap[K],
    ): void => {
      broadcastEphemeral(state, event, data);
    },
    updateGenerationState: (
      input: GenerationStateInput | null | undefined,
      sourceClientId: unknown,
    ): GenerationStateRecord | null =>
      updateGenerationStateIn(state, input, sourceClientId),
    cancelGeneration: (
      chatId: string,
      sourceClientId: unknown,
    ): GenerationStateRecord | null =>
      cancelGenerationIn(state, chatId, sourceClientId),
    listActiveGenerations: (): GenerationStateRecord[] =>
      listActiveGenerationsState(state),
    clientCount: (): number => state.clients.size,
    latestEventId: (): number => state.sequence,
  };
}