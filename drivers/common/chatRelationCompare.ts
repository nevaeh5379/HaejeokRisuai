import { serializeCanonicalValue } from "./boundaries/canonicalJson.ts";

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
