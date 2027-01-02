/**
 * Parsing and construction helpers for durable model-job records.
 * 내구성 모델 잡 레코드의 파싱 및 생성 헬퍼 모듈.
 */
import { z } from "zod";
import { MODEL_JOB_STATUSES } from "../../../../shared/protocol/modelJobs.ts";
import type {
  DurableModelJobRecord,
  NormalizedCreateModelJobRequest,
} from "../../../../shared/protocol/modelJobs.ts";

const nullableStringField = z.string().nullable();
const nullableNumberField = z.number().nullable();

const modelJobRecordSchema = z.strictObject({
  id: z.string(),
  chatId: z.string(),
  status: z.enum(MODEL_JOB_STATUSES),
  generationId: nullableStringField,
  protocol: z.string(),
  model: nullableStringField,
  speakerId: nullableStringField,
  streaming: z.boolean(),
  recoverable: z.boolean(),
  upstreamStatus: nullableNumberField,
  contentType: nullableStringField.optional(),
  error: nullableStringField,
  createdAt: z.number(),
  endedAt: nullableNumberField.optional(),
  bytes: z.number().optional(),
  claimed: z.boolean().optional(),
  targetOrigin: z.string().optional(),
  sourceClientId: z.string().optional(),
});

export const modelJobRecordsSchema = z.array(modelJobRecordSchema);

/** Raw validated durable model-job record parsed from disk. 디스크에서 파싱된 원시 검증 내구성 모델 잡 레코드. */
type RawModelJobRecord = z.infer<typeof modelJobRecordSchema>;

/** Builds a normalized durable record from a validated sidecar schema value. 검증된 사이드카 스키마 값에서 정규화된 내구성 레코드를 만든다. */
function toModelJobRecord(data: RawModelJobRecord): DurableModelJobRecord {
  const { targetOrigin, sourceClientId, ...rest } = data;
  const record: DurableModelJobRecord = { ...rest };
  if (targetOrigin !== undefined) record.targetOrigin = targetOrigin;
  if (sourceClientId !== undefined) record.sourceClientId = sourceClientId;
  return record;
}

/**
 * Normalizes validated sidecar records into durable model-job records.
 * 검증된 사이드카 레코드 목록을 내구성 모델 잡 레코드로 정규화한다.
 *
 * @param values - Schema-validated model-job records. 스키마 검증을 통과한 모델 잡 레코드 목록.
 * @returns Normalized durable model-job records. 정규화된 내구성 모델 잡 레코드 목록.
 */
export function normalizeModelJobRecords(
  values: readonly RawModelJobRecord[],
): DurableModelJobRecord[] {
  return values.map(toModelJobRecord);
}

/** Builds the initial durable record for a newly accepted model job. 새로 접수된 모델 잡의 초기 내구성 레코드를 생성한다. */
export function createModelJobRecord(
  request: NormalizedCreateModelJobRequest,
  id: string,
): DurableModelJobRecord {
  return {
    id,
    chatId: request.chatId,
    generationId: request.generationId,
    protocol: request.protocol,
    model: request.model,
    speakerId: request.speakerId,
    targetOrigin: request.targetOrigin,
    streaming: request.streaming,
    recoverable: request.recoverable,
    status: "running",
    upstreamStatus: null,
    contentType: null,
    error: null,
    createdAt: Date.now(),
    endedAt: null,
    bytes: 0,
    claimed: false,
  };
}