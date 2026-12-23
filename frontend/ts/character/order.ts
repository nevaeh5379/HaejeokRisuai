import type { folder } from "@risuai/protocol/domain/database.ts";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";

/**
 * Reads the character IDs a stored order entry contributes, tolerating
 * malformed entries at runtime.
 * 저장된 순서 항목이 기여하는 캐릭터 ID를 읽고 런타임의 잘못된 항목을 허용함.
 */
function entryIds(entry: string | folder | null): string[] {
  if (typeof entry === "string") return [entry];
  if (!entry) return [];
  return [...entry.data];
}

/**
 * Removes stale IDs from a stored order folder in place.
 * 저장된 순서 폴더에서 오래된 ID를 제자리에서 제거함.
 */
function pruneFolderIds(entry: folder, charIdList: Set<string>): void {
  for (let i = entry.data.length - 1; i >= 0; i--) {
    if (!charIdList.has(entry.data[i])) entry.data.splice(i, 1);
  }
}

/**
 * Reads one order entry, typed as possibly null for malformed storage data.
 * 잘못된 저장 데이터를 대비해 null 가능 타입으로 순서 항목 하나를 읽음.
 */
function readOrderEntry(
  order: (string | folder)[],
  index: number,
): string | folder | null {
  return order[index];
}

/**
 * Removes order entries whose characters no longer exist, pruning folder
 * data of surviving folders in place.
 * 캐릭터가 사라진 순서 항목을 제거하고 남는 폴더의 데이터는 제자리에서 정리함.
 */
function pruneOrderEntries(
  order: (string | folder)[],
  charIdList: Set<string>,
): void {
  for (let i = order.length - 1; i >= 0; i--) {
    const entry = readOrderEntry(order, i);
    if (typeof entry === "string") {
      if (!charIdList.has(entry)) order.splice(i, 1);
      continue;
    }
    if (!entry || entry.data.length === 0) {
      order.splice(i, 1);
      continue;
    }
    pruneFolderIds(entry, charIdList);
    order[i] = entry;
  }
}

/**
 * Returns whether a character ID should be appended to the sidebar order.
 * 캐릭터 ID를 사이드바 순서에 추가해야 하는지 반환함.
 */
function shouldAppendToOrder(
  chaId: string,
  ordered: ReadonlySet<string>,
): boolean {
  return !ordered.has(chaId) && chaId !== "§temp" && chaId !== "§playground";
}

/**
 * Checks and updates the character order in SQL storage.
 * Ensures that all characters are properly ordered and removes any invalid entries.
 *
 * SQL 저장소의 캐릭터 순서를 확인하고 갱신함.
 * 모든 캐릭터가 올바르게 정렬되도록 하고 유효하지 않은 항목을 제거함.
 */
export async function checkCharOrder(): Promise<void> {
  const sql = await getSqlStorage();
  const storedOrder = await sql.setting.get("characterOrder");
  const order = storedOrder ?? [];
  const originalSerialized = JSON.stringify(order);

  const ordered = new Set<string>();
  for (const entry of order) {
    for (const id of entryIds(entry)) ordered.add(id);
  }

  const charIdList = new Set<string>();
  const total = await sql.character.count();
  const characters =
    total > 0 ? await sql.character.list({ offset: 0, limit: total }) : [];

  for (const char of characters) {
    if (char.trashTime) continue;
    charIdList.add(char.chaId);
    if (shouldAppendToOrder(char.chaId, ordered)) {
      order.push(char.chaId);
    }
  }

  pruneOrderEntries(order, charIdList);

  if (JSON.stringify(order) !== originalSerialized) {
    await sql.setting.set("characterOrder", order);
  }
}
