import type { AuditRowSnapshot } from "../../../shared/protocol/tables/system.ts";

/**
 * Reads a column value from an audited row snapshot at the restore boundary.
 * 복원 경계에서 감사 행 스냅샷의 컬럼 값을 읽는다.
 *
 * @param row - Row snapshot, or `null` when absent. 행 스냅샷(없으면 `null`).
 * @param column - Column name to read. 읽을 컬럼 이름.
 * @returns Column value, or `undefined` when missing. 컬럼 값(없으면 `undefined`).
 */
export function readAuditRowColumn(
  row: AuditRowSnapshot | null,
  column: string,
): unknown {
  if (row === null) return undefined;
  for (const [key, value] of Object.entries(row)) {
    if (key === column) return value;
  }
  return undefined;
}
