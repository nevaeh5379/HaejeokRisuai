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

const modelJobRecordsSchema = z.array(modelJobRecordSchema);

/** Builds a normalized durable record from a validated sidecar schema value. 검증된 사이드카 스키마 값에서 정규화된 내구성 레코드를 만든다. */
function toModelJobRecord(
  data: z.infer<typeof modelJobRecordSchema>,
): DurableModelJobRecord {
  const { targetOrigin, sourceClientId, ...rest } = data;
  const record: DurableModelJobRecord = { ...rest };
  if (targetOrigin !== undefined) record.targetOrigin = targetOrigin;
  if (sourceClientId !== undefined) record.sourceClientId = sourceClientId;
  return record;
}

/** Parses an untrusted sidecar entry into a durable record, or null if invalid. 외부 사이드카 항목을 내구성 레코드로 파싱한다 (유효하지 않으면 null). */
export function parseModelJobRecord(
  value: unknown,
): DurableModelJobRecord | null {
  const parsed = modelJobRecordSchema.safeParse(value);
  return parsed.success ? toModelJobRecord(parsed.data) : null;
}

/** Parses the sidecar array via Zod, returning an empty list when invalid. Zod로 사이드카 배열을 파싱하며 유효하지 않으면 빈 목록을 반환한다. */
export function parseModelJobRecords(value: unknown): DurableModelJobRecord[] {
  const parsed = modelJobRecordsSchema.safeParse(value);
  return parsed.success ? parsed.data.map(toModelJobRecord) : [];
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