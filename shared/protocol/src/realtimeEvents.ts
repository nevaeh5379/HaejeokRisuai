import * as v from "valibot";
import type { DurableModelJobRecord } from "../modelJobs.ts";
import type { SqlCommitImpact } from "./sqlCommit.ts";

/**
 * Lifecycle state accepted by realtime generation synchronization.
 * 실시간 생성 동기화에서 허용하는 생명주기 상태입니다.
 */
export type GenerationLifecycleState =
  "started" | "finished" | "failed" | "aborted";

/**
 * The phase of a durable model job lifecycle event.
 * 영구 모델 잡 생명주기 이벤트의 단계입니다.
 */
export type ModelJobEventPhase = "created" | "terminal";

/**
 * The compact subset of {@link DurableModelJobRecord} that realtime consumers
 * need. Producers may broadcast the full record; clients only retain these
 * fields, keeping the event summary small on low-memory devices.
 * 실시간 소비자가 필요로 하는 {@link DurableModelJobRecord}의 압축 부분
 * 집합입니다. 생산자는 전체 레코드를 전파할 수 있고, 클라이언트는 이 필드만
 * 보존하여 저메모리 기기에서도 이벤트 요약을 작게 유지합니다.
 */
export type RealtimeModelJobSummary = Partial<
  Pick<
    DurableModelJobRecord,
    "id" | "chatId" | "generationId" | "status" | "recoverable"
  >
>;

/**
 * Event broadcast when a durable model job is created or reaches a terminal
 * state.
 * 영구 모델 잡이 생성되거나 종료 상태에 도달했을 때 전파되는 이벤트입니다.
 */
export interface RealtimeModelJobEvent {
  readonly phase: ModelJobEventPhase;
  readonly job?: RealtimeModelJobSummary | null;
  readonly sourceClientId?: string | null;
}

/**
 * A validated generation lifecycle state retained and broadcast by the hub.
 * 허브가 보관하고 전파하는 검증된 생성 생명주기 상태입니다.
 */
export interface RealtimeGenerationState {
  readonly chatId: string;
  readonly lifecycleId: string;
  readonly state: GenerationLifecycleState;
  readonly sourceClientId: string | null;
  readonly error?: string;
  readonly updatedAt?: number;
}

/**
 * Event broadcast when a chat generation lifecycle state changes.
 * 채팅 생성 생명주기 상태가 바뀔 때 전파되는 이벤트입니다.
 */
export type RealtimeGenerationStateEvent = RealtimeGenerationState;

export type RealtimeLocalBackupImportStatus =
  "pending" | "uploading" | "restoring" | "complete" | "error";

export type RealtimeLocalBackupImportStage =
  | "uploading"
  | "reading"
  | "database"
  | "coldStorage"
  | "assets"
  | "inlays"
  | "finalizing";

export interface RealtimeLocalBackupImportProgressEvent {
  readonly jobId: string;
  readonly status: RealtimeLocalBackupImportStatus;
  readonly progress?: {
    readonly stage: RealtimeLocalBackupImportStage;
    readonly current?: number;
    readonly total?: number;
    readonly detail?: string;
  };
}

/**
 * Event sent immediately after a realtime client is registered. It carries the
 * connection snapshot: the assigned client id, the current replay cursor, and
 * the generations that were already running.
 * 실시간 클라이언트가 등록된 직후 전송되는 이벤트입니다. 할당된 클라이언트
 * 식별자, 현재 재생 커서, 이미 진행 중인 생성 상태를 담은 연결 스냅샷입니다.
 */
export interface RealtimeReadyEvent {
  readonly clientId?: string | null;
  readonly connectedAt?: number;
  readonly latestEventId: number;
  readonly activeGenerations: RealtimeGenerationState[];
}

/**
 * Event sent when a reconnecting client's replay cursor falls outside the
 * retained history window and a full resynchronization is required.
 * 재접속 클라이언트의 커서가 보관된 기록 범위를 벗어나 전체 재동기화가
 * 필요할 때 전송되는 이벤트입니다.
 */
export interface RealtimeResyncRequiredEvent {
  readonly latestEventId: number;
  readonly oldestRetainedId?: number;
}

/**
 * Realtime payload describing which domains and entity IDs a database commit
 * invalidated. It extends the compact {@link SqlCommitImpact} fields with the
 * envelope metadata attached by the server.
 * 데이터베이스 커밋이 무효화한 영역과 엔터티 ID를 담는 실시간 페이로드입니다.
 * 압축 {@link SqlCommitImpact} 필드에 서버가 덧붙인 봉투 메타데이터를
 * 더합니다.
 */
export type RealtimeDatabaseChangeEvent = Partial<SqlCommitImpact> & {
  readonly revision?: number;
  readonly sourceClientId?: string | null;
  readonly pluginsChanged?: boolean;
  readonly pluginName?: string;
  readonly pluginEnabled?: boolean;
};

/**
 * Canonical realtime event map shared by server producers and frontend
 * consumers. Every hub broadcast and every client-side parse is keyed by these
 * event names.
 * 서버 생산자와 프론트엔드 소비자가 공유하는 표준 실시간 이벤트 맵입니다.
 * 모든 허브 전파와 클라이언트 파싱이 이 이벤트 이름으로 구분됩니다.
 */
export interface RealtimeEventMap {
  /** Compact notification emitted after an illustration image or terminal state is committed. */
  "illustration-progress": {
    readonly characterId: string;
    readonly chatId: string;
    readonly messageId: string;
    readonly illustrationId: string;
  };
  "database-change": RealtimeDatabaseChangeEvent;
  "model-job": RealtimeModelJobEvent;
  "generation-state": RealtimeGenerationStateEvent;
  "local-backup-import-progress": RealtimeLocalBackupImportProgressEvent;
  ready: RealtimeReadyEvent;
  "resync-required": RealtimeResyncRequiredEvent;
}

/** Names of all canonical realtime events. 모든 표준 실시간 이벤트의 이름입니다. */
export type RealtimeEventName = keyof RealtimeEventMap;

/**
 * Events retained in replay history and stamped with an event id. Ready and
 * resync-required are per-connection control events and are never broadcast.
 * 재생 기록에 보관되고 이벤트 ID가 붙는 이벤트입니다. ready와
 * resync-required는 연결별 제어 이벤트이므로 전파되지 않습니다.
 */
export type RealtimeBroadcastEventName = Exclude<
  RealtimeEventName,
  "ready" | "resync-required" | "local-backup-import-progress"
>;

export type RealtimeTransientEventName = "local-backup-import-progress";

/** Wire payload for a realtime event name. 실시간 이벤트 이름의 페이로드입니다. */
export type RealtimeEventPayload<
  K extends RealtimeEventName = RealtimeEventName,
> = RealtimeEventMap[K];

/**
 * Payload after the hub has stamped its shared sequence id onto the event.
 * 허브가 공용 시퀀스 ID를 이벤트에 새긴 뒤의 페이로드입니다.
 */
export type RealtimeEventEnvelope<
  K extends RealtimeBroadcastEventName = RealtimeBroadcastEventName,
> = RealtimeEventMap[K] & { readonly eventId: number };

/**
 * Typed broadcast signature: each event name accepts exactly its mapped
 * payload, so producers cannot emit unknown or mistyped realtime events.
 * 이벤트 이름별로 정확히 대응하는 페이로드만 허용하는 전파자 시그니처입니다.
 * 생산자가 모르거나 잘못된 형태의 실시간 이벤트를 내보낼 수 없습니다.
 */
export type RealtimeEventBroadcaster = <K extends RealtimeBroadcastEventName>(
  event: K,
  data: RealtimeEventMap[K],
) => void;

/**
 * A parsed realtime event frame: the event name narrowed to the canonical map
 * together with its runtime-validated payload.
 * 이벤트 이름이 표준 맵으로 좁혀지고 페이로드가 런타임 검증된 실시간 이벤트
 * 프레임입니다.
 */
export type RealtimeEventFrame = {
  [K in RealtimeEventName]: { event: K; data: RealtimeEventMap[K] };
}[RealtimeEventName];

/**
 * Removes the readonly modifiers of a wire type so parsers can assemble the
 * object field by field; the returned value is still assignable to the
 * readonly wire type.
 * 와이어 타입의 readonly 표시를 벗겨 파서가 필드 단위로 객체를 조립할 수
 * 있게 합니다. 반환값은 여전히 readonly 와이어 타입에 할당 가능합니다.
 */
type Writable<T> = { -readonly [K in keyof T]: T[K] };
const MAX_EVENT_ACTION_LENGTH = 64;
const MAX_EVENT_DATABASE_ID_LENGTH = 4000;
const MAX_EVENT_CHAT_ID_LENGTH = 256;
const MAX_EVENT_LIFECYCLE_ID_LENGTH = 128;
const MAX_EVENT_CLIENT_ID_LENGTH = 128;
const MAX_EVENT_ERROR_LENGTH = 8000;

const GENERATION_LIFECYCLE_STATES = [
  "started",
  "finished",
  "failed",
  "aborted",
] as const;
const MODEL_JOB_STATUS_VALUES = [
  "running",
  "done",
  "failed",
  "aborted",
] as const;
const LOCAL_BACKUP_IMPORT_STATUSES = [
  "pending",
  "uploading",
  "restoring",
  "complete",
  "error",
] as const;
const LOCAL_BACKUP_IMPORT_STAGES = [
  "uploading",
  "reading",
  "database",
  "coldStorage",
  "assets",
  "inlays",
  "finalizing",
] as const;

const boundedString = (maxLength: number) =>
  v.pipe(v.string(), v.minLength(1), v.maxLength(maxLength));
const optionalIdOrNull = (maxLength: number) =>
  v.optional(v.nullable(boundedString(maxLength)), null);
const nonNegativeInteger = v.pipe(
  v.number(),
  v.integer(),
  v.minValue(0),
);
const idArray = (maxLength: number) =>
  v.array(boundedString(maxLength));
const generationStateSchema = v.object({
  chatId: boundedString(MAX_EVENT_CHAT_ID_LENGTH),
  lifecycleId: boundedString(MAX_EVENT_LIFECYCLE_ID_LENGTH),
  state: v.picklist(GENERATION_LIFECYCLE_STATES),
  sourceClientId: v.fallback(
    v.nullable(boundedString(MAX_EVENT_CLIENT_ID_LENGTH)),
    null,
  ),
  error: v.optional(boundedString(MAX_EVENT_ERROR_LENGTH)),
  updatedAt: v.optional(nonNegativeInteger),
});
const databaseChangeSchema = v.object({
  replaceAll: v.optional(v.boolean()),
  chatIds: v.optional(idArray(MAX_EVENT_DATABASE_ID_LENGTH)),
  characterIds: v.optional(idArray(MAX_EVENT_DATABASE_ID_LENGTH)),
  rootUpsertKeys: v.optional(idArray(MAX_EVENT_DATABASE_ID_LENGTH)),
  rootDeleteKeys: v.optional(idArray(MAX_EVENT_DATABASE_ID_LENGTH)),
  pluginStorageUpsertKeys: v.optional(
    idArray(MAX_EVENT_DATABASE_ID_LENGTH),
  ),
  pluginStorageDeleteKeys: v.optional(
    idArray(MAX_EVENT_DATABASE_ID_LENGTH),
  ),
  charactersChanged: v.optional(v.boolean()),
  rootChanged: v.optional(v.boolean()),
  pluginStorageCleared: v.optional(v.boolean()),
  presetsChanged: v.optional(v.boolean()),
  modulesChanged: v.optional(v.boolean()),
  pluginsChanged: v.optional(v.boolean()),
  revision: v.optional(nonNegativeInteger),
  action: v.optional(boundedString(MAX_EVENT_ACTION_LENGTH)),
  sourceClientId: optionalIdOrNull(MAX_EVENT_CLIENT_ID_LENGTH),
  pluginName: v.optional(boundedString(MAX_EVENT_CLIENT_ID_LENGTH)),
  pluginEnabled: v.optional(v.boolean()),
});
const localBackupSchema = v.object({
  jobId: boundedString(MAX_EVENT_CHAT_ID_LENGTH),
  status: v.picklist(LOCAL_BACKUP_IMPORT_STATUSES),
  progress: v.optional(
    v.object({
      stage: v.picklist(LOCAL_BACKUP_IMPORT_STAGES),
      current: v.optional(nonNegativeInteger),
      total: v.optional(nonNegativeInteger),
      detail: v.optional(v.string()),
    }),
  ),
});
const resyncSchema = v.object({
  latestEventId: nonNegativeInteger,
  oldestRetainedId: v.optional(nonNegativeInteger),
});

function property(value: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}

function parseObject(value: unknown): object | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value
    : null;
}

function parseKnown<T extends string>(
  values: readonly T[],
  value: unknown,
): T | null {
  return typeof value === "string"
    ? values.find((candidate) => candidate === value) ?? null
    : null;
}

function parseFrame<T>(
  schema: v.GenericSchema<T, T>,
  value: unknown,
): T | null {
  const parsed = v.safeParse(schema, value);
  return parsed.success ? parsed.output : null;
}

function parseDatabaseChangeEvent(
  value: unknown,
): RealtimeDatabaseChangeEvent | null {
  return parseFrame(databaseChangeSchema, value);
}

function modelJobIdentity(job: object): RealtimeModelJobSummary {
  const result: RealtimeModelJobSummary = {};
  const id = property(job, "id");
  const chatId = property(job, "chatId");
  const generationId = property(job, "generationId");
  if (typeof id === "string" && id.length <= 256) result.id = id;
  if (typeof chatId === "string" && chatId.length <= MAX_EVENT_CHAT_ID_LENGTH) {
    result.chatId = chatId;
  }
  if (
    generationId === null ||
    (typeof generationId === "string" &&
      generationId.length <= MAX_EVENT_LIFECYCLE_ID_LENGTH)
  ) {
    result.generationId = generationId;
  }
  return result;
}

function parseModelJobSummary(
  value: unknown,
): RealtimeModelJobSummary | undefined {
  const job = parseObject(value);
  if (!job) return undefined;
  const result = modelJobIdentity(job);
  const status = parseKnown(MODEL_JOB_STATUS_VALUES, property(job, "status"));
  const recoverable = property(job, "recoverable");
  if (status) result.status = status;
  if (typeof recoverable === "boolean") result.recoverable = recoverable;
  return result;
}

function parseModelJobEvent(
  value: unknown,
): RealtimeModelJobEvent | null {
  const eventObject = parseObject(value);
  if (!eventObject) return null;
  const phase = parseKnown(["created", "terminal"] as const, property(eventObject, "phase"));
  if (!phase) return null;
  const event: Writable<RealtimeModelJobEvent> = { phase };
  const rawJob = property(eventObject, "job");
  if (rawJob !== undefined) {
    const job = parseModelJobSummary(rawJob);
    if (job) event.job = job;
  }
  const sourceClientId = optionalClientId(property(eventObject, "sourceClientId"));
  if (sourceClientId !== undefined) event.sourceClientId = sourceClientId;
  return event;
}

function optionalClientId(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_EVENT_CLIENT_ID_LENGTH
    ? value
    : undefined;
}

function parseGenerationState(
  value: unknown,
): RealtimeGenerationState | null {
  return parseFrame(generationStateSchema, value);
}

function parseLocalBackupImportProgress(
  value: unknown,
): RealtimeLocalBackupImportProgressEvent | null {
  return parseFrame(localBackupSchema, value);
}

function readyMetadata(
  eventObject: object,
): Writable<RealtimeReadyEvent> | null {
  const latestEventId = property(eventObject, "latestEventId");
  if (
    typeof latestEventId !== "number" ||
    !Number.isSafeInteger(latestEventId) ||
    latestEventId < 0
  ) {
    return null;
  }
  const event: Writable<RealtimeReadyEvent> = {
    latestEventId,
    activeGenerations: [],
  };
  const clientId = property(eventObject, "clientId");
  if (
    typeof clientId === "string" &&
    clientId.length > 0 &&
    clientId.length <= MAX_EVENT_CLIENT_ID_LENGTH
  ) {
    event.clientId = clientId;
  }
  const connectedAt = property(eventObject, "connectedAt");
  if (
    typeof connectedAt === "number" &&
    Number.isSafeInteger(connectedAt) &&
    connectedAt >= 0
  ) {
    event.connectedAt = connectedAt;
  }
  return event;
}

function parseReadyEvent(value: unknown): RealtimeReadyEvent | null {
  const eventObject = parseObject(value);
  if (!eventObject) return null;
  const event = readyMetadata(eventObject);
  if (!event) return null;
  const activeGenerations = property(eventObject, "activeGenerations");
  if (Array.isArray(activeGenerations)) {
    for (const rawGeneration of activeGenerations) {
      const generation = parseGenerationState(rawGeneration);
      if (generation) event.activeGenerations.push(generation);
    }
  }
  return event;
}

function hasControlCharacter(value: string): boolean {
  return Array.from(value).some((character) => character.charCodeAt(0) < 32);
}

const wireId = v.pipe(
  v.string(),
  v.minLength(1),
  v.maxLength(256),
  v.check((value) => !hasControlCharacter(value)),
);
const illustrationProgressSchema = v.object({
  characterId: wireId,
  chatId: wireId,
  messageId: wireId,
  illustrationId: wireId,
});

function parseIllustrationProgress(
  value: unknown,
): RealtimeEventMap["illustration-progress"] | null {
  return parseFrame(illustrationProgressSchema, value);
}

const REALTIME_EVENT_NAMES = [
  "illustration-progress",
  "database-change",
  "model-job",
  "generation-state",
  "local-backup-import-progress",
  "ready",
  "resync-required",
] as const;

const realtimeParsers: Record<
  RealtimeEventName,
  (data: unknown) => RealtimeEventFrame | null
> = {
  "illustration-progress": (data) => {
    const payload = parseIllustrationProgress(data);
    return payload ? { event: "illustration-progress", data: payload } : null;
  },
  "database-change": (data) => {
    const payload = parseDatabaseChangeEvent(data);
    return payload ? { event: "database-change", data: payload } : null;
  },
  "model-job": (data) => {
    const payload = parseModelJobEvent(data);
    return payload ? { event: "model-job", data: payload } : null;
  },
  "generation-state": (data) => {
    const payload = parseGenerationState(data);
    return payload ? { event: "generation-state", data: payload } : null;
  },
  "local-backup-import-progress": (data) => {
    const payload = parseLocalBackupImportProgress(data);
    return payload
      ? { event: "local-backup-import-progress", data: payload }
      : null;
  },
  ready: (data) => {
    const payload = parseReadyEvent(data);
    return payload ? { event: "ready", data: payload } : null;
  },
  "resync-required": (data) => {
    const payload = parseFrame(resyncSchema, data);
    return payload ? { event: "resync-required", data: payload } : null;
  },
};

export function parseRealtimeEvent(
  eventName: string,
  data: unknown,
): RealtimeEventFrame | null {
  const name = parseKnown(REALTIME_EVENT_NAMES, eventName);
  if (!name) return null;
  return realtimeParsers[name](data);
}
