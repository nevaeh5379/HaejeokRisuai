/**
 * Parsing and construction helpers for durable model-job records.
 * 내구성 모델 잡 레코드의 파싱 및 생성 헬퍼 모듈.
 */
import { objectProperty } from "../../../../shared/protocol/objectProperty.ts";
import { MODEL_JOB_STATUSES } from "../../../../shared/protocol/modelJobs.ts";
import type {
  DurableModelJobRecord,
  ModelJobStatus,
  NormalizedCreateModelJobRequest,
} from "../../../../shared/protocol/modelJobs.ts";

/** Reads a string property, or null when absent or invalid. 문자열 속성을 읽고 없거나 유효하지 않으면 null을 반환한다. */
function parseStringField(
  source: object,
  key: string,
): string | null {
  const value = objectProperty(source, key);
  return typeof value === "string" ? value : null;
}

/** Reads a finite number property, or null when absent or invalid. 유한한 숫자 속성을 읽고 없거나 유효하지 않으면 null을 반환한다. */
function parseNumberField(source: object, key: string): number | null {
  const value = objectProperty(source, key);
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Reads a lifecycle status, or null when unknown. 생명주기 상태를 읽고 알 수 없는 값이면 null을 반환한다. */
function parseStatusField(
  source: object,
  key: string,
): ModelJobStatus | null {
  const value = objectProperty(source, key);
  return MODEL_JOB_STATUSES.find((status) => status === value) ?? null;
}

/** Reads a string property, returning `fallback` when absent or invalid. 문자열 속성을 읽고 없거나 유효하지 않으면 `fallback`을 반환한다. */
function parseStringOrDefault(
  source: object,
  key: string,
  fallback: string,
): string {
  const value = objectProperty(source, key);
  return typeof value === "string" ? value : fallback;
}

/** Reads a finite number property, returning `fallback` when absent or invalid. 유한한 숫자 속성을 읽고 없거나 유효하지 않으면 `fallback`을 반환한다. */
function parseNumberOrDefault(
  source: object,
  key: string,
  fallback: number,
): number {
  const value = objectProperty(source, key);
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : fallback;
}

/** Reads a boolean property, returning `fallback` when absent or invalid. 불리언 속성을 읽고 없거나 유효하지 않으면 `fallback`을 반환한다. */
function parseBooleanOrDefault(
  source: object,
  key: string,
  fallback: boolean,
): boolean {
  const value = objectProperty(source, key);
  return typeof value === "boolean" ? value : fallback;
}

/** Required identity fields of a durable record. 내구성 레코드의 필수 식별 필드. */
interface RequiredRecordFields {
  id: string;
  chatId: string;
  status: ModelJobStatus;
}

/** Reads the required identity fields of a durable record. 내구성 레코드의 필수 식별 필드를 읽는다. */
function parseRequiredRecordFields(
  source: object,
): RequiredRecordFields | null {
  const id = parseStringField(source, "id");
  const chatId = parseStringField(source, "chatId");
  const status = parseStatusField(source, "status");
  if (id === null || chatId === null || status === null) return null;
  return { id, chatId, status };
}

/** Parses an untrusted sidecar entry into a durable record, or null if invalid. 외부 사이드카 항목을 내구성 레코드로 파싱한다 (유효하지 않으면 null). */
export function parseModelJobRecord(
  value: unknown,
): DurableModelJobRecord | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const required = parseRequiredRecordFields(value);
  if (!required) return null;
  return buildDurableRecord(value, required);
}

/** Builds a durable record from its parsed source object and identity fields. 파싱된 원본 객체와 식별 필드로 내구성 레코드를 구성한다. */
function buildDurableRecord(
  source: object,
  required: RequiredRecordFields,
): DurableModelJobRecord {
  const record: DurableModelJobRecord = {
    ...required,
    generationId: parseStringField(source, "generationId"),
    protocol: parseStringOrDefault(source, "protocol", "unknown"),
    model: parseStringField(source, "model"),
    speakerId: parseStringField(source, "speakerId"),
    streaming: parseBooleanOrDefault(source, "streaming", false),
    recoverable: parseBooleanOrDefault(source, "recoverable", true),
    upstreamStatus: parseNumberField(source, "upstreamStatus"),
    contentType: parseStringField(source, "contentType"),
    error: parseStringField(source, "error"),
    createdAt: parseNumberOrDefault(source, "createdAt", 0),
    endedAt: parseNumberField(source, "endedAt"),
    bytes: parseNumberOrDefault(source, "bytes", 0),
    claimed: parseBooleanOrDefault(source, "claimed", false),
  };
  const targetOrigin = parseStringField(source, "targetOrigin");
  if (targetOrigin !== null) record.targetOrigin = targetOrigin;
  const sourceClientId = parseStringField(source, "sourceClientId");
  if (sourceClientId !== null) record.sourceClientId = sourceClientId;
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