import { z } from "zod";
import type { DurableModelJobRecord } from "../modelJobs.ts";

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
export type RealtimeDatabaseChangeEvent = {
  readonly action?: string;
  readonly replaceAll?: boolean;
  readonly chatIds?: readonly string[];
  readonly characterIds?: readonly string[];
  readonly charactersChanged?: boolean;
  readonly chatsChanged?: boolean;
  readonly rootUpsertKeys?: readonly string[];
  readonly rootDeleteKeys?: readonly string[];
  readonly rootChanged?: boolean;
  readonly pluginStorageUpsertKeys?: readonly string[];
  readonly pluginStorageDeleteKeys?: readonly string[];
  readonly pluginStorageCleared?: boolean;
  readonly presetsChanged?: boolean;
  readonly modulesChanged?: boolean;
  readonly pluginsChanged?: boolean;
  readonly revision?: number;
  readonly sourceClientId?: string | null;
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
const generationStateSchema = z.strictObject({
  chatId: boundedString(MAX_EVENT_CHAT_ID_LENGTH),
  lifecycleId: boundedString(MAX_EVENT_LIFECYCLE_ID_LENGTH),
  state: z.enum(GENERATION_LIFECYCLE_STATES),
  sourceClientId: boundedString(MAX_EVENT_CLIENT_ID_LENGTH).nullable(),
  error: boundedString(MAX_EVENT_ERROR_LENGTH).optional(),
  updatedAt: nonNegativeInteger.optional(),
});
const databaseChangeSchema = z.strictObject({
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
const localBackupSchema = z.strictObject({
  jobId: boundedString(MAX_EVENT_CHAT_ID_LENGTH),
  status: z.enum(LOCAL_BACKUP_IMPORT_STATUSES),
  progress: z
    .strictObject({
      stage: z.enum(LOCAL_BACKUP_IMPORT_STAGES),
      current: nonNegativeInteger.optional(),
      total: nonNegativeInteger.optional(),
      detail: z.string().optional(),
    })
    .optional(),
});
const resyncSchema = z.strictObject({
  latestEventId: nonNegativeInteger,
  oldestRetainedId: nonNegativeInteger.optional(),
});
const modelJobSummarySchema = z
  .strictObject({
    id: z.string().max(256).optional(),
    chatId: boundedString(MAX_EVENT_CHAT_ID_LENGTH).optional(),
    generationId: z
      .string()
      .max(MAX_EVENT_LIFECYCLE_ID_LENGTH)
      .nullable()
      .optional(),
    status: z.enum(MODEL_JOB_STATUS_VALUES).optional(),
    recoverable: z.boolean().optional(),
    protocol: z.string().optional(),
    model: z.string().nullable().optional(),
    speakerId: z.string().nullable().optional(),
    targetOrigin: z.string().optional(),
    streaming: z.boolean().optional(),
    upstreamStatus: z.number().nullable().optional(),
    contentType: z.string().nullable().optional(),
    error: z.string().nullable().optional(),
    createdAt: z.number().optional(),
    endedAt: z.number().nullable().optional(),
    bytes: z.number().optional(),
    claimed: z.boolean().optional(),
    sourceClientId: z.string().nullable().optional(),
  })
  .transform((job): RealtimeModelJobSummary => {
    const summary: RealtimeModelJobSummary = {};
    if (job.id !== undefined) summary.id = job.id;
    if (job.chatId !== undefined) summary.chatId = job.chatId;
    if (job.generationId !== undefined) {
      summary.generationId = job.generationId;
    }
    if (job.status !== undefined) summary.status = job.status;
    if (job.recoverable !== undefined) {
      summary.recoverable = job.recoverable;
    }
    return summary;
  });
const modelJobEventSchema = z.strictObject({
  phase: z.enum(["created", "terminal"]),
  job: modelJobSummarySchema.nullable().optional(),
  sourceClientId: boundedString(MAX_EVENT_CLIENT_ID_LENGTH)
    .nullable()
    .optional(),
});
const readyEventSchema = z.strictObject({
  clientId: boundedString(MAX_EVENT_CLIENT_ID_LENGTH).nullable().optional(),
  connectedAt: nonNegativeInteger.optional(),
  latestEventId: nonNegativeInteger,
  activeGenerations: z.array(generationStateSchema).optional().default([]),
});

function hasControlCharacter(value: string): boolean {
  return Array.from(value).some((character) => character.charCodeAt(0) < 32);
}

const wireId = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => !hasControlCharacter(value));
const illustrationProgressSchema = z.strictObject({
  characterId: wireId,
  chatId: wireId,
  messageId: wireId,
  illustrationId: wireId,
});

const REALTIME_EVENT_NAMES = [
  "illustration-progress",
  "database-change",
  "model-job",
  "generation-state",
  "local-backup-import-progress",
  "ready",
  "resync-required",
] as const;

const realtimeEventNameSchema = z.enum(REALTIME_EVENT_NAMES);

type ParsedEventFrame<K extends RealtimeEventName> = {
  event: K;
  data: RealtimeEventMap[K];
};

function parseFrame<K extends RealtimeEventName, TData>(
  event: K,
  schema: z.ZodType<RealtimeEventMap[K]>,
  data: TData,
): ParsedEventFrame<K> | null {
  const parsed = schema.safeParse(data);
  if (!parsed.success) return null;
  return { event, data: parsed.data };
}

const realtimeEventEnvelopeSchema = z.discriminatedUnion("event", [
  z.object({
    event: z.literal("illustration-progress"),
    data: illustrationProgressSchema,
  }),
  z.object({
    event: z.literal("database-change"),
    data: databaseChangeSchema,
  }),
  z.object({
    event: z.literal("model-job"),
    data: modelJobEventSchema,
  }),
  z.object({
    event: z.literal("generation-state"),
    data: generationStateSchema,
  }),
  z.object({
    event: z.literal("local-backup-import-progress"),
    data: localBackupSchema,
  }),
  z.object({
    event: z.literal("ready"),
    data: readyEventSchema,
  }),
  z.object({
    event: z.literal("resync-required"),
    data: resyncSchema,
  }),
]);

/**
 * Parses an untrusted realtime WebSocket envelope `{ event, data }` directly.
 * 신뢰할 수 없는 실시간 WebSocket 엔벨로프 `{ event, data }`를 직접 해석한다.
 *
 * @param rawEnvelope - Parsed JSON envelope object. 파싱된 JSON 엔벨로프 객체.
 * @returns Validated event frame, or null when unsupported or malformed. 검증된 이벤트 프레임 또는 지원되지 않거나 잘못된 경우 null.
 */
export function parseRealtimeEventEnvelope(
  rawEnvelope: unknown,
): RealtimeEventFrame | null {
  const parsed = realtimeEventEnvelopeSchema.safeParse(rawEnvelope);
  if (!parsed.success) return null;
  return parsed.data;
}

/**
 * Parses an untrusted realtime event frame using the shared event schemas.
 * 공유 이벤트 스키마로 신뢰할 수 없는 실시간 이벤트 프레임을 해석한다.
 *
 * @param eventName - Event name from the transport frame. 전송 프레임의 이벤트 이름.
 * @param data - Raw event payload from JSON. JSON에서 온 원시 이벤트 페이로드.
 * @returns Validated event frame, or null when malformed. 검증된 이벤트 프레임 또는 잘못된 경우 null.
 */
export function parseRealtimeEvent<TData>(
  eventName: string,
  data: TData,
): RealtimeEventFrame | null {
  const parsedName = realtimeEventNameSchema.safeParse(eventName);
  if (!parsedName.success) return null;
  switch (parsedName.data) {
    case "illustration-progress":
      return parseFrame(
        "illustration-progress",
        illustrationProgressSchema,
        data,
      );
    case "database-change":
      return parseFrame("database-change", databaseChangeSchema, data);
    case "model-job":
      return parseFrame("model-job", modelJobEventSchema, data);
    case "generation-state":
      return parseFrame("generation-state", generationStateSchema, data);
    case "local-backup-import-progress":
      return parseFrame("local-backup-import-progress", localBackupSchema, data);
    case "ready":
      return parseFrame("ready", readyEventSchema, data);
    case "resync-required":
      return parseFrame("resync-required", resyncSchema, data);
  }
}
