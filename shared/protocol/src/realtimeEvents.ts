import { z } from "zod";
import { createRealtimeEventParsers } from "../boundaries/realtimeEvents.ts";
import { nonNegativeSafeIntegerSchema } from "../domain/primitives.ts";
import {
  durableModelJobRecordSchema,
  type DurableModelJobRecord,
} from "../modelJobs.ts";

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
const nonNegativeInteger = nonNegativeSafeIntegerSchema;
const idArray = (maxLength: number) =>
  z.array(boundedString(maxLength)).readonly();

function hasControlCharacter(value: string): boolean {
  return Array.from(value).some((character) => character.charCodeAt(0) < 32);
}

const wireId = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => !hasControlCharacter(value));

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
 * Shared broadcast-sequence field stamped onto retained hub events.
 * 허브가 보관 이벤트에 부여하는 공용 시퀀스 필드.
 */
const broadcastEventMetaShape = {
  eventId: nonNegativeInteger.optional(),
};

/**
 * Schema for chat generation lifecycle state events.
 * 채팅 생성 생명주기 상태 이벤트 스키마.
 */
export const generationStateSchema = z.strictObject({
  ...broadcastEventMetaShape,
  chatId: boundedString(MAX_EVENT_CHAT_ID_LENGTH),
  lifecycleId: boundedString(MAX_EVENT_LIFECYCLE_ID_LENGTH),
  state: z.enum(GENERATION_LIFECYCLE_STATES),
  sourceClientId: boundedString(MAX_EVENT_CLIENT_ID_LENGTH).nullable(),
  error: boundedString(MAX_EVENT_ERROR_LENGTH).optional(),
  updatedAt: nonNegativeInteger.optional(),
});

/**
 * Schema for database-change invalidation events.
 * 데이터베이스 변경 무효화 이벤트 스키마.
 */
export const databaseChangeSchema = z.strictObject({
  ...broadcastEventMetaShape,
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
  sourceClientId: boundedString(MAX_EVENT_CLIENT_ID_LENGTH)
    .nullable()
    .optional(),
  pluginName: boundedString(MAX_EVENT_CLIENT_ID_LENGTH).optional(),
  pluginEnabled: z.boolean().optional(),
});

/**
 * Schema for transient local-backup import progress events.
 * 일시적 로컬 백업 가져오기 진행률 이벤트 스키마.
 */
export const localBackupProgressEventSchema = z.strictObject({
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

/**
 * Schema for resync-required cursor-expiry events.
 * 커서 만료 시 전체 재동기화 요청 이벤트 스키마.
 */
export const resyncRequiredEventSchema = z.strictObject({
  latestEventId: nonNegativeInteger,
  oldestRetainedId: nonNegativeInteger.optional(),
});

const modelJobSummarySchema = durableModelJobRecordSchema
  .partial()
  .transform((job): RealtimeModelJobSummary => {
    const summary: RealtimeModelJobSummary = {};
    if (job.id !== undefined) summary.id = job.id;
    if (job.chatId !== undefined) summary.chatId = job.chatId;
    if (job.generationId !== undefined) summary.generationId = job.generationId;
    if (job.status !== undefined) summary.status = job.status;
    if (job.recoverable !== undefined) summary.recoverable = job.recoverable;
    return summary;
  });

/**
 * Schema for durable model job lifecycle events.
 * 영구 모델 잡 생명주기 이벤트 스키마.
 */
export const modelJobEventSchema = z.strictObject({
  ...broadcastEventMetaShape,
  phase: z.enum(["created", "terminal"]),
  job: modelJobSummarySchema.nullable().optional(),
  sourceClientId: boundedString(MAX_EVENT_CLIENT_ID_LENGTH)
    .nullable()
    .optional(),
});

/**
 * Schema for initial realtime connection ready snapshots.
 * 실시간 연결 직후 전송되는 준비 스냅샷 이벤트 스키마.
 */
export const readyEventSchema = z.strictObject({
  clientId: boundedString(MAX_EVENT_CLIENT_ID_LENGTH).nullable().optional(),
  connectedAt: nonNegativeInteger.optional(),
  latestEventId: nonNegativeInteger,
  activeGenerations: z.array(generationStateSchema).optional().default([]),
});

/**
 * Schema for illustration progress notification events.
 * 삽화 진행 알림 이벤트 스키마.
 */
export const illustrationProgressSchema = z.strictObject({
  ...broadcastEventMetaShape,
  characterId: wireId,
  chatId: wireId,
  messageId: wireId,
  illustrationId: wireId,
});

/**
 * Single authoritative registry of every canonical realtime event schema.
 * 모든 표준 실시간 이벤트 스키마의 단일 권위 레지스트리.
 */
export const realtimeEventSchemas = {
  "illustration-progress": illustrationProgressSchema,
  "database-change": databaseChangeSchema,
  "model-job": modelJobEventSchema,
  "generation-state": generationStateSchema,
  "local-backup-import-progress": localBackupProgressEventSchema,
  ready: readyEventSchema,
  "resync-required": resyncRequiredEventSchema,
} as const;

/**
 * Canonical realtime event map derived directly from {@link realtimeEventSchemas}.
 * {@link realtimeEventSchemas}에서 직접 파생한 표준 실시간 이벤트 맵.
 */
export type RealtimeEventMap = {
  [K in keyof typeof realtimeEventSchemas]: z.infer<
    (typeof realtimeEventSchemas)[K]
  >;
};

/** Names of all canonical realtime events. 모든 표준 실시간 이벤트 이름. */
export type RealtimeEventName = keyof RealtimeEventMap;

/**
 * Lifecycle state accepted by realtime generation synchronization.
 * 실시간 생성 동기화에서 허용하는 생명주기 상태.
 */
export type GenerationLifecycleState = RealtimeEventMap["generation-state"]["state"];

/**
 * Phase of a durable model job lifecycle event.
 * 영구 모델 잡 생명주기 이벤트 단계.
 */
export type ModelJobEventPhase = RealtimeEventMap["model-job"]["phase"];

/**
 * Event broadcast when a durable model job is created or reaches a terminal state.
 * 영구 모델 잡이 생성되거나 종료 상태에 도달했을 때 전파되는 이벤트.
 */
export type RealtimeModelJobEvent = RealtimeEventMap["model-job"];

/**
 * Generation lifecycle state retained and broadcast by the hub.
 * 허브가 보관하고 전파하는 생성 생명주기 상태.
 */
export type RealtimeGenerationState = RealtimeEventMap["generation-state"];

/**
 * Event broadcast when a chat generation lifecycle state changes.
 * 채팅 생성 생명주기 상태 변경 시 전파되는 이벤트.
 */
export type RealtimeGenerationStateEvent = RealtimeGenerationState;

export type RealtimeLocalBackupImportStatus =
  RealtimeEventMap["local-backup-import-progress"]["status"];

export type RealtimeLocalBackupImportStage = NonNullable<
  RealtimeEventMap["local-backup-import-progress"]["progress"]
>["stage"];

export type RealtimeLocalBackupImportProgressEvent =
  RealtimeEventMap["local-backup-import-progress"];

/**
 * Connection snapshot sent immediately after a realtime client registers.
 * 실시간 클라이언트 등록 직후 전송되는 연결 스냅샷 이벤트.
 */
export type RealtimeReadyEvent = RealtimeEventMap["ready"];

/**
 * Event sent when a reconnecting client's cursor falls outside retained history and resync is required.
 * 재접속 클라이언트의 커서가 보관 범위를 벗어나 전체 재동기화가 필요할 때 전송되는 이벤트.
 */
export type RealtimeResyncRequiredEvent = RealtimeEventMap["resync-required"];

/**
 * Realtime payload describing domains and entity IDs invalidated by a database commit.
 * 데이터베이스 커밋이 무효화한 영역과 엔터티 ID를 담는 실시간 페이로드.
 */
export type RealtimeDatabaseChangeEvent = RealtimeEventMap["database-change"];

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

type AssertAllTrue<T extends Record<RealtimeBroadcastEventName, true>> = T;

/**
 * Compile-time proof that every hub-stamped broadcast envelope satisfies its wire schema input.
 * 허브가 `eventId`를 부여한 모든 브로드캐스트 엔벨로프가 와이어 스키마 입력을 만족함을 컴파일 타임에 증명한다.
 */
export type RealtimeBroadcastEnvelopeCheck = AssertAllTrue<{
  [K in RealtimeBroadcastEventName]: RealtimeEventEnvelope<K> extends z.input<
    (typeof realtimeEventSchemas)[K]
  >
    ? true
    : never;
}>;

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
    data: localBackupProgressEventSchema,
  }),
  z.object({
    event: z.literal("ready"),
    data: readyEventSchema,
  }),
  z.object({
    event: z.literal("resync-required"),
    data: resyncRequiredEventSchema,
  }),
]);

const realtimeParsers = createRealtimeEventParsers(
  realtimeEventNameSchema,
  realtimeEventEnvelopeSchema,
  realtimeEventSchemas,
);

/**
 * Parses an untrusted realtime WebSocket envelope `{ event, data }` directly.
 * 신뢰할 수 없는 실시간 WebSocket 엔벨로프 `{ event, data }`를 직접 해석한다.
 */
export const parseRealtimeEventEnvelope =
  realtimeParsers.parseRealtimeEventEnvelope;

/**
 * Parses an untrusted realtime event frame using the shared event schemas.
 * 공유 이벤트 스키마로 신뢰할 수 없는 실시간 이벤트 프레임을 해석한다.
 */
export const parseRealtimeEvent = realtimeParsers.parseRealtimeEvent;
