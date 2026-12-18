import type { SqlCharacterListItem } from "@risuai/storage-core/sqlStorage";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import { createBlankChar } from "./defaults";

/**
 * Loads a lightweight legacy character view by ID directly from SQL storage.
 * ID로 SQL 저장소에서 경량 레거시 캐릭터 뷰를 직접 조회합니다.
 *
 * @param id - Character ID to look up. 조회할 캐릭터 ID입니다.
 * @returns Populated character view, or a blank unknown character. 조회된 캐릭터 뷰 또는 알 수 없는 빈 캐릭터입니다.
 */
export async function findCharacterbyId(id: string): Promise<character> {
  const sql = await getSqlStorage();
  try {
    const fields = await sql.character.read(
      id,
      "chaId",
      "name",
      "image",
      "firstMessage",
      "viewScreen",
      "emotionImages",
    );
    const unknown = createBlankChar();
    unknown.chaId = fields.chaId ?? id;
    unknown.name = fields.name ?? "";
    unknown.image = fields.image ?? "";
    unknown.firstMessage = fields.firstMessage ?? "";
    unknown.viewScreen = fields.viewScreen ?? "none";
    unknown.emotionImages = fields.emotionImages ?? [];
    return unknown;
  } catch {
    const unknown = createBlankChar();
    unknown.name = "Unknown Character";
    return unknown;
  }
}

/**
 * Finds the zero-based list index of a character by ID.
 * ID로 캐릭터의 0-기반 목록 인덱스를 찾습니다.
 *
 * @param id - Character ID to locate. 찾을 캐릭터 ID입니다.
 * @returns Character index, or `-1` when missing. 캐릭터 인덱스이며 없으면 `-1`입니다.
 */
export async function findCharacterIndexbyId(id: string): Promise<number> {
  const sql = await getSqlStorage();
  const total = await sql.character.count();
  if (total === 0) return -1;
  const items = await sql.character.list({ offset: 0, limit: total });
  return items.findIndex((char) => char.chaId === id);
}

/**
 * Builds a map of character IDs to their current list indices.
 * 캐릭터 ID를 현재 목록 인덱스로 매핑하는 객체를 생성합니다.
 *
 * @returns Map of character ID to zero-based index. 캐릭터 ID와 0-기반 인덱스의 매핑입니다.
 */
export async function getCharacterIndexObject(): Promise<{
  [key: string]: number;
}> {
  const sql = await getSqlStorage();
  const total = await sql.character.count();
  const result: { [key: string]: number } = {};
  if (total === 0) return result;
  const items = await sql.character.list({ offset: 0, limit: total });
  for (let i = 0; i < items.length; i++) {
    result[items[i].chaId] = i;
  }
  return result;
}

/**
 * Reads a single lightweight character list item by its list index.
 * 목록 인덱스로 단일 경량 캐릭터 목록 항목을 조회합니다.
 *
 * @param index - Zero-based character list index. 0-기반 캐릭터 목록 인덱스입니다.
 * @returns List item, or `null` when out of range. 목록 항목이며 범위를 벗어나면 `null`입니다.
 */
export async function getCharacterListItemByIndex(
  index: number,
): Promise<SqlCharacterListItem | null> {
  if (!Number.isInteger(index) || index < 0) return null;
  const sql = await getSqlStorage();
  const items = await sql.character.list({ offset: index, limit: 1 });
  return items[0] ?? null;
}
