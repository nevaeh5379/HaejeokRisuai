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

const nullableStringField = z.string().nullable().catch(null);
const nullableNumberField = z.number().nullable().catch(null);

const modelJobRecordSchema = z.object({
  id: z.string(),
  chatId: z.string(),
  status: z.enum(MODEL_JOB_STATUSES),
  generationId: nullableStringField,
  protocol: z.string().catch("unknown"),
  model: nullableStringField,
  speakerId: nullableStringField,
  streaming: z.boolean().catch(false),
  recoverable: z.boolean().catch(true),
  upstreamStatus: nullableNumberField,
  contentType: nullableStringField,
  error: nullableStringField,
  createdAt: z.number().catch(0),
  endedAt: nullableNumberField,
  bytes: z.number().catch(0),
  claimed: z.boolean().catch(false),
  targetOrigin: z.string().optional().catch(undefined),
  sourceClientId: z.string().optional().catch(undefined),
});

/** Parses an untrusted sidecar entry into a durable record, or null if invalid. 외부 사이드카 항목을 내구성 레코드로 파싱한다 (유효하지 않으면 null). */
export function parseModelJobRecord(
  value: unknown,
): DurableModelJobRecord | null {
  const parsed = modelJobRecordSchema.safeParse(value);
  if (!parsed.success) return null;
  const { targetOrigin, sourceClientId, ...rest } = parsed.data;
  const record: DurableModelJobRecord = { ...rest };
  if (targetOrigin !== undefined) record.targetOrigin = targetOrigin;
  if (sourceClientId !== undefined) record.sourceClientId = sourceClientId;
  return record;
}

/** Parses the sidecar array, dropping invalid entries. 사이드카 배열을 파싱하고 유효하지 않은 항목을 제외한다. */
export function parseModelJobRecords(value: unknown): DurableModelJobRecord[] {
  if (!Array.isArray(value)) return [];
  const records: DurableModelJobRecord[] = [];
  for (const item of value) {
    const record = parseModelJobRecord(item);
    if (record) records.push(record);
  }
  return records;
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