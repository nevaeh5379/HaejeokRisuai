import type {
  NodePostgresAuditLogItem,
  NodePostgresRevisionDetails,
  NodePostgresRevisionDiff,
  NodePostgresTableData,
  NodePostgresTableRow,
} from "@risuai/protocol/databaseApi.ts";
import {
  postgresAuditLogMetaSchema,
  postgresRevisionSchema,
  postgresTableSummarySchema,
  tableDataMetaSchema,
} from "../remote/src/storageAdminSchemas.ts";

/**
 * Display-ready representation of one SQL row cell value for the DB Explorer UI.
 * DB 탐색기 UI용 단일 SQL 행 셀 값의 표시 가능 표현.
 */
export type DbCellValue =
  | string
  | number
  | boolean
  | null
  | {
      readonly kind: "array";
      readonly length: number;
      readonly json: string;
      readonly prettyJson: string;
    }
  | {
      readonly kind: "object";
      readonly keyCount: number;
      readonly json: string;
      readonly prettyJson: string;
    };

/** Returns `value` as a plain non-array object, or `null` otherwise. 배열이 아닌 일반 객체이면 `value`를 반환하고, 아니면 `null`을 반환함. */
function toPlainRowObject(value: unknown): object | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value
    : null;
}

/** Reads an own property value from a plain object without index-signature casts. 인덱스 시그니처 캐스팅 없이 일반 객체에서 자체 속성 값을 읽음. */
function readOwnProperty(source: object, key: string): unknown {
  if (!Object.hasOwn(source, key)) return undefined;
  for (const [entryKey, entryValue] of Object.entries(source)) {
    if (entryKey === key) return entryValue;
  }
  return undefined;
}

/** Ensures a plain object contains only allowed property keys. 일반 객체에 허용된 속성 키만 있는지 확인함. */
function hasOnlyAllowedKeys(
  source: object,
  allowed: ReadonlySet<string>,
): boolean {
  for (const key of Object.keys(source)) {
    if (!allowed.has(key)) return false;
  }
  return true;
}

/** Safely serializes an object/array cell to compact and indented JSON strings. 객체/배열 셀을 축약 및 들여쓰기 JSON 문자열로 안전하게 직렬화함. */
function serializeCellJson(value: object): { json: string; prettyJson: string } {
  try {
    return {
      json: JSON.stringify(value),
      prettyJson: JSON.stringify(value, null, 2),
    };
  } catch {
    return {
      json: "[unserializable object]",
      prettyJson: "[unserializable object]",
    };
  }
}

/** Converts one unknown runtime cell value into a non-recursive {@link DbCellValue}. 미지 런타임 셀 값을 비재귀 {@link DbCellValue}로 변환함. */
function normalizeDbCellValue(value: unknown): DbCellValue | undefined {
  if (value === undefined) return undefined;
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) {
    const serialized = serializeCellJson(value);
    return { kind: "array", length: value.length, ...serialized };
  }
  if (typeof value === "object") {
    const serialized = serializeCellJson(value);
    return {
      kind: "object",
      keyCount: Object.keys(value).length,
      ...serialized,
    };
  }
  return undefined;
}

/**
 * Reads and normalizes one cell from a database table row for display and diffing.
 * 표시 및 비교를 위해 데이터베이스 테이블 행에서 단일 셀을 읽고 정규화함.
 *
 * @param row - Database row object. 데이터베이스 행 객체.
 * @param key - Column name to read. 읽을 열 이름.
 * @returns Normalized cell value, or `undefined` when absent. 정규화된 셀 값, 없으면 `undefined`.
 */
export function readDbRowCell(
  row: object | null | undefined,
  key: string,
): DbCellValue | undefined {
  if (!row) return undefined;
  return normalizeDbCellValue(readOwnProperty(row, key));
}

/**
 * Reads a nested string property from a JSON object column inside a database row.
 * 데이터베이스 행 내부 JSON 객체 열에서 중첩 문자열 속성을 읽음.
 *
 * @param row - Database row object. 데이터베이스 행 객체.
 * @param key - Top-level column name. 최상위 열 이름.
 * @param nestedKey - Property name inside the object column. 객체 열 내부 속성 이름.
 * @returns The string value when present, otherwise `undefined`. 존재하면 문자열 값, 아니면 `undefined`.
 */
export function readDbRowNestedString(
  row: object | null | undefined,
  key: string,
  nestedKey: string,
): string | undefined {
  if (!row) return undefined;
  const parent = toPlainRowObject(readOwnProperty(row, key));
  if (!parent) return undefined;
  const nested = readOwnProperty(parent, nestedKey);
  return typeof nested === "string" ? nested : undefined;
}

const AUDIT_LOG_KEYS = new Set([
  "sequence",
  "revisionId",
  "tableName",
  "operation",
  "beforeRow",
  "afterRow",
  "recordedAt",
]);

/** Validates an optional nullable row snapshot (`null` or plain object). 선택적 nullable 행 스냅샷(`null` 또는 일반 객체)을 검증함. */
function parseNullableTableRow(
  value: unknown,
  message: string,
): NodePostgresTableRow | null {
  if (value === null) return null;
  const plain = toPlainRowObject(value);
  if (!plain) throw new Error(message);
  return plain;
}

/** Validates one audit log item with strict metadata and plain-object row snapshots. 엄격한 메타데이터와 일반 객체 행 스냅샷으로 감사 로그 항목 하나를 검증함. */
function parseAuditLogItem(
  value: unknown,
  message: string,
): NodePostgresAuditLogItem {
  const plain = toPlainRowObject(value);
  if (!plain || !hasOnlyAllowedKeys(plain, AUDIT_LOG_KEYS)) {
    throw new Error(message);
  }
  const meta = postgresAuditLogMetaSchema.safeParse(plain);
  if (!meta.success) throw new Error(message);
  const beforeRow = parseNullableTableRow(
    readOwnProperty(plain, "beforeRow"),
    message,
  );
  const afterRow = parseNullableTableRow(
    readOwnProperty(plain, "afterRow"),
    message,
  );
  return { ...meta.data, beforeRow, afterRow };
}

/** Validates an array of audit log items. 감사 로그 항목 배열을 검증함. */
function parseAuditLogList(
  value: unknown,
  message: string,
): NodePostgresAuditLogItem[] {
  if (!Array.isArray(value)) throw new Error(message);
  const items: NodePostgresAuditLogItem[] = [];
  for (const entry of value) {
    items.push(parseAuditLogItem(entry, message));
  }
  return items;
}

const DETAILS_ENVELOPE_KEYS = new Set(["details"]);
const DETAILS_KEYS = new Set([
  "id",
  "storage_revision",
  "database_initialized",
  "scope",
  "action",
  "restored_from_revision",
  "created_at",
  "change_count",
  "tableSummaries",
  "auditLogs",
]);

/**
 * Validates a revision details API response payload at the HTTP boundary.
 * HTTP 경계에서 리비전 상세 API 응답 페이로드를 검증함.
 *
 * @param value - Raw JSON response body. 원시 JSON 응답 본문.
 * @param message - Error message on validation failure. 검증 실패 시 오류 메시지.
 * @returns Validated revision details. 검증된 리비전 상세.
 */
export function parseRevisionDetailsResponse(
  value: unknown,
  message: string,
): NodePostgresRevisionDetails {
  const envelope = toPlainRowObject(value);
  if (!envelope || !hasOnlyAllowedKeys(envelope, DETAILS_ENVELOPE_KEYS)) {
    throw new Error(message);
  }
  const rawDetails = toPlainRowObject(readOwnProperty(envelope, "details"));
  if (!rawDetails || !hasOnlyAllowedKeys(rawDetails, DETAILS_KEYS)) {
    throw new Error(message);
  }
  const revision = postgresRevisionSchema.safeParse(rawDetails);
  const summaries = postgresTableSummarySchema
    .array()
    .safeParse(readOwnProperty(rawDetails, "tableSummaries"));
  if (!revision.success || !summaries.success) throw new Error(message);
  const auditLogs = parseAuditLogList(
    readOwnProperty(rawDetails, "auditLogs"),
    message,
  );
  return {
    ...revision.data,
    tableSummaries: summaries.data,
    auditLogs,
  };
}

const DIFF_ENVELOPE_KEYS = new Set(["diff"]);
const DIFF_KEYS = new Set([
  "baseRevisionId",
  "targetRevisionId",
  "totalChanges",
  "tables",
]);
const DIFF_TABLE_KEYS = new Set([
  "tableName",
  "insertCount",
  "updateCount",
  "deleteCount",
  "totalCount",
  "entries",
]);

/** Validates one table diff section containing summary counts and audit entries. 요약 개수와 감사 항목을 담은 테이블 diff 섹션 하나를 검증함. */
function parseDiffTable(
  value: unknown,
  message: string,
): NodePostgresRevisionDiff["tables"][number] {
  const plain = toPlainRowObject(value);
  if (!plain || !hasOnlyAllowedKeys(plain, DIFF_TABLE_KEYS)) {
    throw new Error(message);
  }
  const summary = postgresTableSummarySchema.safeParse(plain);
  if (!summary.success) throw new Error(message);
  const entries = parseAuditLogList(readOwnProperty(plain, "entries"), message);
  return { ...summary.data, entries };
}

/**
 * Validates a revision diff API response payload at the HTTP boundary.
 * HTTP 경계에서 리비전 비교 API 응답 페이로드를 검증함.
 *
 * @param value - Raw JSON response body. 원시 JSON 응답 본문.
 * @param message - Error message on validation failure. 검증 실패 시 오류 메시지.
 * @returns Validated revision diff. 검증된 리비전 비교.
 */
export function parseRevisionDiffResponse(
  value: unknown,
  message: string,
): NodePostgresRevisionDiff {
  const envelope = toPlainRowObject(value);
  if (!envelope || !hasOnlyAllowedKeys(envelope, DIFF_ENVELOPE_KEYS)) {
    throw new Error(message);
  }
  const rawDiff = toPlainRowObject(readOwnProperty(envelope, "diff"));
  if (!rawDiff || !hasOnlyAllowedKeys(rawDiff, DIFF_KEYS)) {
    throw new Error(message);
  }
  const baseRevisionId = readOwnProperty(rawDiff, "baseRevisionId");
  const targetRevisionId = readOwnProperty(rawDiff, "targetRevisionId");
  const totalChanges = readOwnProperty(rawDiff, "totalChanges");
  const rawTables = readOwnProperty(rawDiff, "tables");
  if (
    typeof baseRevisionId !== "number" ||
    typeof targetRevisionId !== "number" ||
    typeof totalChanges !== "number" ||
    !Array.isArray(rawTables)
  ) {
    throw new Error(message);
  }
  const tables = rawTables.map((table) => parseDiffTable(table, message));
  return { baseRevisionId, targetRevisionId, totalChanges, tables };
}

const TABLE_DATA_ENVELOPE_KEYS = new Set(["data"]);
const TABLE_DATA_KEYS = new Set([
  "table",
  "columns",
  "allColumns",
  "rows",
  "offset",
  "limit",
  "total",
]);

/**
 * Validates a table rows API response payload at the HTTP boundary.
 * HTTP 경계에서 테이블 행 API 응답 페이로드를 검증함.
 *
 * @param value - Raw JSON response body. 원시 JSON 응답 본문.
 * @param message - Error message on validation failure. 검증 실패 시 오류 메시지.
 * @returns Validated table data page. 검증된 테이블 데이터 페이지.
 */
export function parseTableDataResponse(
  value: unknown,
  message: string,
): NodePostgresTableData {
  const envelope = toPlainRowObject(value);
  if (!envelope || !hasOnlyAllowedKeys(envelope, TABLE_DATA_ENVELOPE_KEYS)) {
    throw new Error(message);
  }
  const rawData = toPlainRowObject(readOwnProperty(envelope, "data"));
  if (!rawData || !hasOnlyAllowedKeys(rawData, TABLE_DATA_KEYS)) {
    throw new Error(message);
  }
  const meta = tableDataMetaSchema.safeParse(rawData);
  const rawRows = readOwnProperty(rawData, "rows");
  if (!meta.success || !Array.isArray(rawRows)) throw new Error(message);
  const rows: NodePostgresTableRow[] = [];
  for (const row of rawRows) {
    const plain = toPlainRowObject(row);
    if (!plain) throw new Error(message);
    rows.push(plain);
  }
  return { ...meta.data, rows };
}
