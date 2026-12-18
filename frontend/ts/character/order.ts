import { getSqlStorage } from "../storage/sql/sqlStorageFactory";

/**
 * Checks and updates the character order in SQL storage.
 * Ensures that all characters are properly ordered and removes any invalid entries.
 *
 * SQL 저장소의 캐릭터 순서를 확인하고 갱신합니다.
 * 모든 캐릭터가 올바르게 정렬되도록 하며 유효하지 않은 항목을 제거합니다.
 */
export async function checkCharOrder(): Promise<void> {
  const sql = await getSqlStorage();
  const storedOrder = await sql.setting.get("characterOrder");
  const order = storedOrder ?? [];
  const originalSerialized = JSON.stringify(order);
  const ordered = new Set<string>();
  for (let i = 0; i < order.length; i++) {
    const folder = order[i];
    if (typeof folder !== "string" && folder) {
      for (const f of folder.data) ordered.add(f);
    }

    if (typeof folder === "string") ordered.add(folder);
  }

  const charIdList = new Set<string>();
  const total = await sql.character.count();
  const characters =
    total > 0 ? await sql.character.list({ offset: 0, limit: total }) : [];

  for (const char of characters) {
    const charId = char.chaId;
    charIdList.add(charId);

    if (!ordered.has(charId)) {
      if (charId !== "§temp" && charId !== "§playground") {
        order.push(charId);
      }
    }
  }

  for (let i = 0; i < order.length; i++) {
    const data = order[i];
    if (typeof data !== "string") {
      if (!data) {
        order.splice(i, 1);
        i--;
        continue;
      }
      if (data.data.length === 0) {
        order.splice(i, 1);
        i--;
        continue;
      }
      for (let i2 = 0; i2 < data.data.length; i2++) {
        const data2 = data.data[i2];
        if (!charIdList.has(data2)) {
          data.data.splice(i2, 1);
          i2--;
        }
      }
      order[i] = data;
    } else if (!charIdList.has(data)) {
      order.splice(i, 1);
      i--;
    }
  }

  if (JSON.stringify(order) !== originalSerialized) {
    await sql.setting.set("characterOrder", order);
  }
}
