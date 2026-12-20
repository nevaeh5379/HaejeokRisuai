/**
 * Parsing and construction helpers for durable model-job records.
 * 내구성 모델 잡 레코드의 파싱·생성 보조 함수입니다.
 */
import { objectProperty } from "../../../../shared/protocol/objectProperty.ts";
import { MODEL_JOB_STATUSES } from "../../../../shared/protocol/modelJobs.ts";
import type {
  DurableModelJobRecord,
  ModelJobStatus,
  NormalizedCreateModelJobRequest,
} from "../../../../shared/protocol/modelJobs.ts";

/**
 * Reads one string property without a type assertion.
 * 단언 없이 문자열 속성 하나를 읽는 함수.
 *
 * @param source - Parsed record source. 파싱된 레코드 원본.
 * @param key - Property key. 속성 키.
 * @returns The string value, or null when absent or of another type. 문자열 값 또는 그 밖의 타입·누락 시 null.
 */
function parseStringField(
  source: object,
  key: string,
): string | null {
  const value = objectProperty(source, key);
  return typeof value === "string" ? value : null;
}

/**
 * Reads one finite number property without a type assertion.
 * 단언 없이 유한한 숫자 속성 하나를 읽는 함수.
 *
 * @param source - Parsed record source. 파싱된 레코드 원본.
 * @param key - Property key. 속성 키.
 * @returns The number value, or null when absent or invalid. 숫자 값 또는 그 밖의 타입·누락 시 null.
 */
function parseNumberField(source: object, key: string): number | null {
  const value = objectProperty(source, key);
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Reads one lifecycle status without a type assertion.
 * 단언 없이 생명주기 상태 하나를 읽는 함수.
 *
 * @param source - Parsed record source. 파싱된 레코드 원본.
 * @param key - Property key. 속성 키.
 * @returns A known status, or null when absent or unknown. 알려진 상태 또는 그 밖의 값이면 null.
 */
function parseStatusField(
  source: object,
  key: string,
): ModelJobStatus | null {
  const value = objectProperty(source, key);
  return MODEL_JOB_STATUSES.find((status) => status === value) ?? null;
}

/**
 * Reads one string property with a fallback, without a type assertion.
 * 단언 없이 대체값과 함께 문자열 속성 하나를 읽는 함수.
 *
 * @param source - Parsed record source. 파싱된 레코드 원본.
 * @param key - Property key. 속성 키.
 * @param fallback - Value used when the property is missing. 속성 누락 시 사용할 값.
 * @returns The string value or the fallback. 문자열 값 또는 대체값.
 */
function parseStringOrDefault(
  source: object,
  key: string,
  fallback: string,
): string {
  const value = objectProperty(source, key);
  return typeof value === "string" ? value : fallback;
}

/**
 * Reads one finite number property with a fallback, without an assertion.
 * 단언 없이 대체값과 함께 유한한 숫자 속성 하나를 읽는 함수.
 *
 * @param source - Parsed record source. 파싱된 레코드 원본.
 * @param key - Property key. 속성 키.
 * @param fallback - Value used when the property is missing. 속성 누락 시 사용할 값.
 * @returns The number value or the fallback. 숫자 값 또는 대체값.
 */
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

/**
 * Reads one boolean property with a fallback, without a type assertion.
 * 단언 없이 대체값과 함께 불리언 속성 하나를 읽는 함수.
 *
 * @param source - Parsed record source. 파싱된 레코드 원본.
 * @param key - Property key. 속성 키.
 * @param fallback - Value used when the property is missing. 속성 누락 시 사용할 값.
 * @returns The boolean value or the fallback. 불리언 값 또는 대체값.
 */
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

/**
 * Reads the identity fields every durable record must carry.
 * 모든 내구성 레코드가 반드시 가져야 하는 식별 필드를 읽는 함수.
 *
 * @param source - Parsed record source. 파싱된 레코드 원본.
 * @returns The identity fields, or null when any is invalid. 식별 필드 또는 잘못된 경우 null.
 */
function parseRequiredRecordFields(
  source: object,
): RequiredRecordFields | null {
  const id = parseStringField(source, "id");
  const chatId = parseStringField(source, "chatId");
  const status = parseStatusField(source, "status");
  if (id === null || chatId === null || status === null) return null;
  return { id, chatId, status };
}

/**
 * Parses one untrusted sidecar entry into a durable record.
 * 신뢰할 수 없는 사이드카 항목 하나를 내구성 레코드로 파싱하는 함수.
 *
 * @param value - Raw parsed JSON entry. 원시 파싱 JSON 항목.
 * @returns The record, or null when required fields are missing or invalid. 필수 필드 누락·잘못된 경우 null.
 */
export function parseModelJobRecord(
  value: unknown,
): DurableModelJobRecord | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const required = parseRequiredRecordFields(value);
  if (!required) return null;
  return buildDurableRecord(value, required);
}

/**
 * Completes a durable record from its parsed source object.
 * 파싱된 원본 객체로 내구성 레코드를 완성하는 함수.
 *
 * @param source - Parsed record source. 파싱된 레코드 원본.
 * @param required - Already validated identity fields. 이미 검증된 식별 필드.
 * @returns The completed durable record. 완성된 내구성 레코드.
 */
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

/**
 * Parses the whole sidecar array, dropping damaged entries.
 * 사이드카 배열 전체를 파싱하고 손상된 항목을 제외하는 함수.
 *
 * @param value - Raw parsed JSON value. 원시 파싱 JSON 값.
 * @returns Durable records for every accepted entry. 허용된 항목별 내구성 레코드.
 */
export function parseModelJobRecords(value: unknown): DurableModelJobRecord[] {
  if (!Array.isArray(value)) return [];
  const records: DurableModelJobRecord[] = [];
  for (const item of value) {
    const record = parseModelJobRecord(item);
    if (record) records.push(record);
  }
  return records;
}

/**
 * Builds the durable record for a newly accepted model job.
 * 새로 접수된 모델 잡의 내구성 레코드를 만드는 함수.
 *
 * @param request - Normalized create request. 정규화된 생성 요청.
 * @param id - Fresh job identifier. 새 잡 식별자.
 * @returns The initial running record. 초기 실행 상태 레코드.
 */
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