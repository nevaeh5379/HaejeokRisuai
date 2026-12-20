/**
 * A lifecycle state accepted by realtime generation synchronization.
 * 실시간 생성 동기화에서 허용하는 생명주기 상태입니다.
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
 * A validated generation state retained and broadcast by the hub.
 * 허브가 보관하고 전파하는 검증된 생성 상태입니다.
 */
export interface GenerationStateRecord extends RealtimeGenerationState {
  readonly updatedAt: number;
}

/**
 * The minimal WebSocket contract used by the realtime event hub.
 * 실시간 이벤트 허브가 사용하는 최소 WebSocket 계약입니다.
 */
export interface RealtimeWebSocket {
  readonly readyState: number;
  send(frame: string): void;
  ping?(): void;
  once(event: "close" | "error", listener: () => void): unknown;
}

/**
 * Optional settings that bound heartbeat, replay history, and generation age.
 * 하트비트, 재생 기록, 생성 상태 보존 시간을 제한하는 선택 설정입니다.
 */
export interface RealtimeEventHubOptions {
  readonly heartbeatMs?: number;
  readonly historyLimit?: number;
  readonly generationMaxAgeMs?: number;
}

/**
 * Connection metadata supplied after a WebSocket has been authenticated.
 * WebSocket 인증이 끝난 뒤 전달되는 연결 메타데이터입니다.
 */
export interface RealtimeWebSocketOptions {
  readonly clientId?: unknown;
  readonly lastEventId?: unknown;
}

/**
 * A raw generation-state update received at the HTTP boundary.
 * HTTP 경계에서 받은 원시 생성 상태 갱신값입니다.
 */
export interface GenerationStateInput {
  readonly chatId?: unknown;
  readonly lifecycleId?: unknown;
  readonly state?: unknown;
  readonly error?: unknown;
}

/**
 * The public operations exposed by a realtime event hub. Broadcasting is
 * typed by the canonical realtime event map, so each event name accepts
 * exactly its mapped payload.
 * 실시간 이벤트 허브가 외부에 제공하는 작업 모음입니다. 전파는 표준 실시간
 * 이벤트 맵으로 형식화되어, 이벤트 이름별로 대응하는 페이로드만 허용합니다.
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

/** Shared mutable hub state passed to the module-level helpers. 모듈
 * 수준 헬퍼에 전달되는 허브의 공유 가변 상태입니다. */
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
 * 원시 값을 허용된 생성 생명주기 상태로 파싱합니다.
 *
 * @param value - Value to inspect. 검사할 값입니다.
 * @returns The lifecycle state, or null when the value is not accepted.
 *   허용되지 않는 값이면 null입니다.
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
 * 실시간 레코드에 사용할 클라이언트 식별자를 정규화합니다.
 *
 * @param value - Raw client identifier. 원시 클라이언트 식별자입니다.
 * @returns A trimmed identifier of at most 128 characters, or null. 최대 128자인 정리된 식별자 또는 null입니다.
 */
export function normalizeClientId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed: string = value.trim();
  return trimmed.length > 0 && trimmed.length <= 128 ? trimmed : null;
}

/** Trims an optional string field, yielding an empty string otherwise.
 * 선택 문자열 필드를 정리하고, 그 외에는 빈 문자열을 반환합니다. */
function trimmedText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Writes one event using the SSE wire format. / 이벤트 하나를 SSE 형식으로 기록합니다. */
function writeEvent(client: SseClient, record: RealtimeEventRecord): boolean {
  let frame = "";
  if (record.id !== undefined) frame += `id: ${record.id}\n`;
  frame += `event: ${record.event}\n`;
  frame += `data: ${JSON.stringify(record.data)}\n\n`;
  return client.send(frame);
}

/** Allocates the next shared event ID. / 다음 공용 이벤트 ID를 할당합니다. */
function makeBroadcastEvent<K extends RealtimeBroadcastEventName>(
  state: HubState,
  event: K,
  data: RealtimeEventMap[K],
): BroadcastEventRecord {
  state.sequence += 1;
  const envelope: RealtimeEventEnvelope<K> = { ...data, eventId: state.sequence };
  return { id: state.sequence, event, data: envelope };
}

/** Sends a record through the client's selected transport. / 선택된 전송 방식으로 레코드를 보냅니다. */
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

/** Delivers a record to every client, dropping the unreachable ones.
 * 모든 클라이언트에 레코드를 전달하고, 연결이 끊긴 클라이언트를 제거합니다. */
function deliverRecord(state: HubState, record: RealtimeEventRecord): void {
  for (const client of state.clients) {
    try {
      if (!sendToClient(client, record)) state.clients.delete(client);
    } catch {
      state.clients.delete(client);
    }
  }
}

/** Broadcasts and retains one replayable event. / 재생 가능한 이벤트 하나를 보관하고 전파합니다. */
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

/** Sends an ephemeral event without consuming replay history. */
function broadcastEphemeral<K extends RealtimeTransientEventName>(
  state: HubState,
  event: K,
  data: RealtimeEventMap[K],
): void {
  deliverRecord(state, { event, data });
}

/** Removes generation states older than the retention window. / 보존 시간을 넘긴 생성 상태를 제거합니다. */
function pruneGenerationStates(state: HubState): void {
  const cutoff: number = Date.now() - state.generationMaxAgeMs;
  for (const [chatId, record] of state.activeGenerations) {
    if (record.updatedAt < cutoff) state.activeGenerations.delete(chatId);
  }
}

/** Extracts the failure message for a failed generation, if any. 실패한
 * 생성의 실패 메시지를 필요하면 추출합니다. */
function failureErrorText(
  input: GenerationStateInput | null | undefined,
  failed: boolean,
): string | undefined {
  if (!failed) return undefined;
  return typeof input?.error === "string" ? input.error.slice(0, 8000) : undefined;
}

/** Validates and builds a generation record from a raw HTTP input.
 * 원시 HTTP 입력에서 생성 레코드를 검증하고 만듭니다. */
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

/** Returns the current non-expired generation states. / 만료되지 않은 현재 생성 상태를 반환합니다. */
function listActiveGenerationsState(
  state: HubState,
): GenerationStateRecord[] {
  pruneGenerationStates(state);
  return [...state.activeGenerations.values()];
}

/** Checks whether a raw last-event-id cursor carries any value at all.
 * 원시 last-event-id 커서가 어떤 값이든 담고 있는지 확인합니다. */
function hasCursorValue(rawLastEventId: unknown): boolean {
  if (typeof rawLastEventId === "number") {
    return Number.isFinite(rawLastEventId);
  }
  if (typeof rawLastEventId === "string") {
    return rawLastEventId.trim().length > 0;
  }
  return false;
}

/** Whether a parsed cursor forces a full resynchronization. 파싱된 커서가
 * 전체 재동기화를 강제하는지 여부입니다. */
function needsResync(
  lastEventId: number,
  sequence: number,
  oldestRetainedId: number,
): boolean {
  if (lastEventId > sequence) return true;
  return lastEventId < sequence && lastEventId < oldestRetainedId - 1;
}

/** Replays missed events or requests a full resynchronization. / 누락 이벤트를 재생하거나 전체 재동기화를 요청합니다. */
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

/** Registers a client and sends its ready snapshot. / 클라이언트를 등록하고 준비 스냅샷을 보냅니다. */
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

/** Establishes an SSE client and starts its heartbeat. / SSE 클라이언트를 연결하고 하트비트를 시작합니다. */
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
      // The stream may already be closed or errored.
      // 스트림이 이미 닫혔거나 오류 상태일 수 있습니다.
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

/** Establishes a WebSocket client and starts its heartbeat. / WebSocket 클라이언트를 연결하고 하트비트를 시작합니다. */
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
      // Transport failures are handled by the registered close callback.
      // 전송 실패 정리는 등록된 종료 콜백이 맡습니다.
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

/** Validates, stores, and broadcasts a generation-state update. / 생성 상태 갱신을 검증하고 보관한 뒤 전파합니다. */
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

/** Aborts an active generation when one is retained for the chat. 채팅에
 * 보관 중인 생성이 있으면 중단합니다. */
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
 * SSE와 WebSocket으로 실시간 이벤트를 전파하는 메모리 내 허브를 만듭니다.
 *
 * @param options - Heartbeat and retention limits. 하트비트 및 보존 제한 설정입니다.
 * @returns The configured realtime event hub. 설정된 실시간 이벤트 허브입니다.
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