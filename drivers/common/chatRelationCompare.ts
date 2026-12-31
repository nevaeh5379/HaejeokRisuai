/**
 * Compares two object keys in UTF-16 code unit order.
 * 두 객체 키를 UTF-16 코드 단위 순서로 비교한다.
 */
function compareEntryKeys(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function serializeCanonicalJsonText(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return serializeCanonicalValue(parsed);
    } catch {
      return JSON.stringify(value);
    }
  }
  return JSON.stringify(value);
}

function serializeCanonicalObject(value: object): string {
  const entries = Object.entries(value).sort((left, right) =>
    compareEntryKeys(left[0], right[0]),
  );
  const parts: string[] = [];
  for (const [key, entry] of entries) {
    parts.push(`${JSON.stringify(key)}:${serializeCanonicalValue(entry)}`);
  }
  return `{${parts.join(",")}}`;
}

function serializeCanonicalValue(value: unknown): string {
  if (value === undefined || value === null) return "null";
  if (typeof value === "string") return serializeCanonicalJsonText(value);
  if (Array.isArray(value)) {
    return `[${value.map((entry: unknown) => serializeCanonicalValue(entry)).join(",")}]`;
  }
  if (typeof value === "object") return serializeCanonicalObject(value);
  if (typeof value === "number" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  return "null";
}

/**
 * Compares existing relation table rows with incoming insertable rows to skip
 * no-op delete+insert cycles that would pollute `system.audit_log`.
 * 기존 관계 테이블 행과 삽입 대상 행을 비교해 `system.audit_log`를 오염시키는 무변경 삭제+삽입을 건너뛴다.
 *
 * @param existingRows - Rows currently stored in the database. 현재 데이터베이스에 저장된 행.
 * @param nextRows - Candidate replacement rows. 교체 후보 행.
 * @returns `true` when both row sets are equivalent. 두 행 집합의 동등 여부.
 */
export function sameRelationRows(
  existingRows: readonly object[],
  nextRows: readonly object[],
): boolean {
  if (existingRows.length !== nextRows.length) return false;
  if (existingRows.length === 0) return true;
  const existingKeys = existingRows
    .map(serializeCanonicalValue)
    .sort((a, b) => a.localeCompare(b));
  const nextKeys = nextRows
    .map(serializeCanonicalValue)
    .sort((a, b) => a.localeCompare(b));
  for (let i = 0; i < existingKeys.length; i++) {
    if (existingKeys[i] !== nextKeys[i]) return false;
  }
  return true;
}
