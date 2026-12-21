import { alertStore } from "../../gui/alert";
import { getSqlStorage } from "../../storage/sql/sqlStorageFactory";

/**
 * Returns the zero-based list index of the most recently appended character.
 * 가장 최근에 추가된 캐릭터의 0-기반 목록 인덱스를 반환합니다.
 *
 * @returns Last character index, or `-1` when the list is empty. 마지막 캐릭터 인덱스이며 목록이 비어 있으면 `-1`입니다.
 */
export async function getLastCharacterIndex(): Promise<number> {
  const sql = await getSqlStorage();
  const count = await sql.character.count();
  return count - 1;
}

/**
 * Shows the shared progress alert used while importing card assets.
 * 카드 에셋을 가져오는 동안 사용하는 공용 진행률 알림을 표시합니다.
 *
 * @param msg - Progress alert title. 진행률 알림 제목입니다.
 * @param index - Current item index (0-based). 현재 항목 인덱스(0-기반)입니다.
 * @param total - Total item count. 전체 항목 수입니다.
 */
export function setImportProgress(msg: string, index: number, total: number): void {
  alertStore.set({
    type: "progress",
    msg,
    submsg: ((index / total) * 100).toFixed(2),
  });
}