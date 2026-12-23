import { z } from "zod";
import type { DurableModelJobRecord } from "../modelJobs.ts";
import type { SqlCommitImpact } from "./sqlCommit.ts";

/**
 * Lifecycle state accepted by realtime generation synchronization.
 * 실시간 생성 동기화에서 허용하는 생명주기 상태.
 */
export type GenerationLifecycleState =
  "started" | "finished" | "failed" | "aborted";

/**
 * Phase of a durable model job lifecycle event.
 * 영구 모델 잡 생명주기 이벤트 단계.
 */
export type ModelJobEventPhase = "created" | "terminal";

/**
 * Compact subset of {@link DurableModelJobRecord} retained by realtime consumers.
 * 실시간 소비자가 유지하는 {@link DurableModelJobRecord}의 압축 부분 집합.
 */
export type RealtimeModelJobSummary = Partial<
  Pick<
    DurableModelJobRecord,
    "id" | "chatId" | "generationId" | "status" | "recoverable"
  >
>;

/**
 * Event broadcast when a durable model job is created or reaches a terminal state.
 * 영구 모델 잡이 생성되거나 종료 상태에 도달했을 때 전파되는 이벤트.
 */
export interface RealtimeModelJobEvent {
  readonly phase: ModelJobEventPhase;
  readonly job?: RealtimeModelJobSummary | null;
  readonly sourceClientId?: string | null;
}

/**
 * Generation lifecycle state retained and broadcast by the hub.
 * 허브가 보관하고 전파하는 생성 생명주기 상태.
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
 * 채팅 생성 생명주기 상태 변경 시 전파되는 이벤트.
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
 * Connection snapshot sent immediately after a realtime client registers.
 * 실시간 클라이언트 등록 직후 전송되는 연결 스냅샷 이벤트.
 */
export interface RealtimeReadyEvent {
  readonly clientId?: string | null;
  readonly connectedAt?: number;
  readonly latestEventId: number;
  readonly activeGenerations: RealtimeGenerationState[];
}

/**
 * Event sent when a reconnecting client's cursor falls outside retained history and resync is required.
 * 재접속 클라이언트의 커서가 보관 범위를 벗어나 전체 재동기화가 필요할 때 전송되는 이벤트.
 */
export interface RealtimeResyncRequiredEvent {
  readonly latestEventId: number;
  readonly oldestRetainedId?: number;
}

/**
 * Realtime payload describing domains and entity IDs invalidated by a database commit.
 * 데이터베이스 커밋이 무효화한 영역과 엔터티 ID를 담는 실시간 페이로드.
 */
export type RealtimeDatabaseChangeEvent = Partial<SqlCommitImpact> & {
  readonly revision?: number;
  readonly sourceClientId?: string | null;
  readonly chatsChanged?: boolean;
  readonly pluginsChanged?: boolean;
  readonly pluginName?: string;
  readonly pluginEnabled?: boolean;
};

/**
 * Canonical realtime event map shared by server producers and frontend consumers.
 * 서버 생산자와 프론트엔드 소비자가 공유하는 표준 실시간 이벤트 맵.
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

/** Names of all canonical realtime events. 모든 표준 실시간 이벤트 이름. */
export type RealtimeEventName = keyof RealtimeEventMap;

/**
 * Events retained in replay history and stamped with an event id.
 * 재생 기록에 보관되고 이벤트 ID가 부여되는 이벤트.
 */
export type RealtimeBroadcastEventName = Exclude<
  RealtimeEventName,
  "ready" | "resync-required" | "local-backup-import-progress"
>;

export type RealtimeTransientEventName = "local-backup-import-progress";

/** Wire payload for a realtime event name. 실시간 이벤트 이름별 페이로드. */
export type RealtimeEventPayload<
  K extends RealtimeEventName = RealtimeEventName,
> = RealtimeEventMap[K];

/**
 * Payload after the hub stamps a sequence id onto the event.
 * 허브가 시퀀스 ID를 부여한 뒤의 이벤트 페이로드.
 */
export type RealtimeEventEnvelope<
  K extends RealtimeBroadcastEventName = RealtimeBroadcastEventName,
> = RealtimeEventMap[K] & { readonly eventId: number };

/**
 * Broadcast signature pairing each event name with its mapped payload.
 * 이벤트 이름과 대응 페이로드를 짝짓는 전파자 시그니처.
 */
export type RealtimeEventBroadcaster = <K extends RealtimeBroadcastEventName>(
  event: K,
  data: RealtimeEventMap[K],
) => void;

/**
 * Parsed realtime event frame pairing event name and validated payload.
 * 이벤트 이름과 검증된 페이로드를 묶은 실시간 이벤트 프레임.
 */
export type RealtimeEventFrame = {
  [K in RealtimeEventName]: { event: K; data: RealtimeEventMap[K] };
}[RealtimeEventName];

/**
 * Strips `readonly` modifiers so parsers can populate fields incrementally.
 * 파서가 필드를 단계적으로 채울 수 있도록 `readonly`를 제거한다.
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
  z.string().min(1).max(maxLength);
const optionalIdOrNull = (maxLength: number) =>
  boundedString(maxLength).nullable().default(null);
const nonNegativeInteger = z.number().int().min(0);
const idArray = (maxLength: number) =>
  z.array(boundedString(maxLength));
const generationStateSchema = z.object({
  chatId: boundedString(MAX_EVENT_CHAT_ID_LENGTH),
  lifecycleId: boundedString(MAX_EVENT_LIFECYCLE_ID_LENGTH),
  state: z.enum(GENERATION_LIFECYCLE_STATES),
  sourceClientId: boundedString(MAX_EVENT_CLIENT_ID_LENGTH)
    .nullable()
    .catch(null),
  error: boundedString(MAX_EVENT_ERROR_LENGTH).optional(),
  updatedAt: nonNegativeInteger.optional(),
});
const databaseChangeSchema = z.object({
  replaceAll: z.boolean().optional(),
  chatIds: idArray(MAX_EVENT_DATABASE_ID_LENGTH).optional(),
  characterIds: idArray(MAX_EVENT_DATABASE_ID_LENGTH).optional(),
  rootUpsertKeys: idArray(MAX_EVENT_DATABASE_ID_LENGTH).optional(),
  rootDeleteKeys: idArray(MAX_EVENT_DATABASE_ID_LENGTH).optional(),
  pluginStorageUpsertKeys: idArray(MAX_EVENT_DATABASE_ID_LENGTH).optional(),
  pluginStorageDeleteKeys: idArray(MAX_EVENT_DATABASE_ID_LENGTH).optional(),
  charactersChanged: z.boolean().optional(),
  chatsChanged: z.boolean().optional(),
  rootChanged: z.boolean().optional(),
  pluginStorageCleared: z.boolean().optional(),
  presetsChanged: z.boolean().optional(),
  modulesChanged: z.boolean().optional(),
  pluginsChanged: z.boolean().optional(),
  revision: nonNegativeInteger.optional(),
  action: boundedString(MAX_EVENT_ACTION_LENGTH).optional(),
  sourceClientId: optionalIdOrNull(MAX_EVENT_CLIENT_ID_LENGTH),
  pluginName: boundedString(MAX_EVENT_CLIENT_ID_LENGTH).optional(),
  pluginEnabled: z.boolean().optional(),
});
const localBackupSchema = z.object({
  jobId: boundedString(MAX_EVENT_CHAT_ID_LENGTH),
  status: z.enum(LOCAL_BACKUP_IMPORT_STATUSES),
  progress: z
    .object({
      stage: z.enum(LOCAL_BACKUP_IMPORT_STAGES),
      current: nonNegativeInteger.optional(),
      total: nonNegativeInteger.optional(),
      detail: z.string().optional(),
    })
    .optional(),
});
const resyncSchema = z.object({
  latestEventId: nonNegativeInteger,
  oldestRetainedId: nonNegativeInteger.optional(),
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
  schema: z.ZodType<T>,
  value: unknown,
): T | null {
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : null;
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

const wireId = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => !hasControlCharacter(value));
const illustrationProgressSchema = z.object({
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
