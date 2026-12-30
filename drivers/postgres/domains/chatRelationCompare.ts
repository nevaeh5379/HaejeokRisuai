/**
 * Compares object entry tuples by key in UTF-16 code unit order.
 * 객체 엔트리 튜플을 키의 UTF-16 코드 단위 순서로 비교한다.
 */
function compareEntryKeys(
  a: readonly [string, unknown],
  b: readonly [string, unknown],
): number {
  if (a[0] < b[0]) return -1;
  if (a[0] > b[0]) return 1;
  return 0;
}

function canonicalizeJsonText(value: string): unknown {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return canonicalizeRelationValue(parsed);
    } catch {
      return value;
    }
  }
  return value;
}

function canonicalizeRelationValue(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") return canonicalizeJsonText(value);
  if (Array.isArray(value)) {
    return value.map((entry: unknown) => canonicalizeRelationValue(entry));
  }
  if (typeof value === "object") {
    const entries = Object.entries(value).sort(compareEntryKeys);
    return Object.fromEntries(
      entries.map(([key, entry]): [string, unknown] => [
        key,
        canonicalizeRelationValue(entry),
      ]),
    );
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
    .sort((a, b) => a.localeCompare(b));
  const nextKeys = nextRows
    .map((row) => JSON.stringify(canonicalizeRelationValue(row)))
    .sort((a, b) => a.localeCompare(b));
  for (let i = 0; i < existingKeys.length; i++) {
    if (existingKeys[i] !== nextKeys[i]) return false;
  }
  return true;
}

export { sameRelationRows };
