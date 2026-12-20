import type { JsonObject } from "../../../shared/protocol/json.ts";
import { objectProperty } from "../../../shared/protocol/objectProperty.ts";

function definePropertyValue(
  target: JsonObject,
  key: string,
  value: unknown,
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

function canonicalizeJsonText(value: string): unknown {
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

function canonicalizeRelationValue(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") return canonicalizeJsonText(value);
  if (Array.isArray(value)) return value.map(canonicalizeRelationValue);
  if (typeof value === "object") {
    const sorted: JsonObject = {};
    for (const key of Object.keys(value).sort()) {
      definePropertyValue(
        sorted,
        key,
        canonicalizeRelationValue(objectProperty(value, key)),
      );
    }
    return sorted;
  }
  return value;
}

/**
 * Compares existing relation table rows with incoming insertable rows to skip
 * no-op delete+insert cycles that would otherwise pollute `system.audit_log`.
 * 기존 관계 테이블 행과 새로 들어온 삽입 대상 행을 비교하여, `system.audit_log`를
 * 오염시키는 무변경 삭제+삽입 사이클을 건너뜁니다.
 *
 * @param existingRows - Rows currently stored in PostgreSQL. 현재 PostgreSQL에 저장된 행들입니다.
 * @param nextRows - Candidate replacement rows. 교체 후보 행들입니다.
 * @returns `true` when both row sets are equivalent. 두 행 집합이 동등하면 `true`입니다.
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
