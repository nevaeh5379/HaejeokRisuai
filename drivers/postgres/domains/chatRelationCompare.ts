import type { JsonObject, JsonValue } from "../../../shared/protocol/json.ts";
import { objectProperty } from "../../../shared/protocol/objectProperty.ts";

function canonicalizeJsonText(value: string): JsonValue {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      return canonicalizeRelationValue(JSON.parse(trimmed));
    } catch {
      return value;
    }
  }
  return value;
}

function canonicalizeRelationValue(value: unknown): JsonValue {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") return canonicalizeJsonText(value);
  if (Array.isArray(value)) return value.map(canonicalizeRelationValue);
  if (typeof value === "object") {
    const sorted: JsonObject = {};
    for (const key of Object.keys(value).sort()) {
      sorted[key] = canonicalizeRelationValue(objectProperty(value, key));
    }
    return sorted;
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  return null;
}

/**
 * Compares existing relation table rows with incoming insertable rows to skip
 * no-op delete+insert cycles that would pollute `system.audit_log`.
 * 기존 관계 테이블 행과 삽입 대상 행을 비교해 `system.audit_log`를 오염시키는 무변경 삭제+삽입을 건너뛴다.
 *
 * @param existingRows - Rows currently stored in PostgreSQL. 현재 PostgreSQL에 저장된 행.
 * @param nextRows - Candidate replacement rows. 교체 후보 행.
 * @returns `true` when both row sets are equivalent. 두 행 집합의 동등 여부.
 */
function sameRelationRows(
  existingRows: readonly object[],
  nextRows: readonly object[],
): boolean {
  if (existingRows.length !== nextRows.length) return false;
  if (existingRows.length === 0) return true;
  const existingKeys = existingRows
    .map((row) => JSON.stringify(canonicalizeRelationValue(row)))
    .sort();
  const nextKeys = nextRows
    .map((row) => JSON.stringify(canonicalizeRelationValue(row)))
    .sort();
  for (let i = 0; i < existingKeys.length; i++) {
    if (existingKeys[i] !== nextKeys[i]) return false;
  }
  return true;
}

export { sameRelationRows };
