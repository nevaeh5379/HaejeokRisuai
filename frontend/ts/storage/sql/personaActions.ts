import type { PersonaFields } from "@risuai/protocol/domain/persona.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { getSqlStorage } from "./sqlStorageFactory";

/**
 * Loads the currently active persona directly from SQL storage without caching.
 * Falls back to the first stored persona when no active pointer is set.
 *
 * 캐싱 없이 SQL 저장소에서 현재 활성 페르소나를 직접 로드합니다.
 * 활성 포인터가 없으면 첫 번째 저장된 페르소나로 폴백합니다.
 *
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 * @returns Active persona fields, or `null` if none exist. 활성 페르소나 필드이며 없으면 `null`입니다.
 */
export async function loadActivePersona(
  storage?: ISqlStorage,
): Promise<PersonaFields | null> {
  const sql = storage ?? (await getSqlStorage());
  const active = await sql.persona.active.get();
  if (active) {
    return active.get();
  }
  const first = await sql.persona.list(
    { offset: 0, limit: 1 },
    "name",
    "icon",
    "personaPrompt",
    "note",
    "largePortrait",
  );
  return first[0] ?? null;
}

/**
 * Loads a persona by ID directly from SQL storage, returning `null` if missing.
 * ID로 SQL 저장소에서 페르소나를 직접 로드하며, 없으면 `null`을 반환합니다.
 *
 * @param id - Persona ID to read. 조회할 페르소나 ID입니다.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 * @returns Persona fields or `null`. 페르소나 필드 또는 `null`입니다.
 */
export async function loadPersonaById(
  id: string,
  storage?: ISqlStorage,
): Promise<PersonaFields | null> {
  const sql = storage ?? (await getSqlStorage());
  try {
    return await sql.persona.read(id);
  } catch {
    return null;
  }
}
