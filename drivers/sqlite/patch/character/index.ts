import type { Updateable } from "kysely";
import type { CharacterUpdate } from "../../../../shared/protocol/domain/character.ts";
import type { CharactersTable } from "../../../../shared/protocol/tables/character.ts";
import { characterColumn } from "../../codecs/relationalCodec.ts";
import { typedKeys } from "../../utils/keys.ts";
import { Attributes } from "./attributes.ts";
import { Relation } from "./relation.ts";

export function getColumn(patch: CharacterUpdate): Updateable<CharactersTable> {
  let columns: Updateable<CharactersTable> = {};
  for (const key of typedKeys(patch)) {
    if (patch[key] === undefined) continue;
    const column = characterColumn(key);
    if (column === undefined) continue;

    // The field map pairs domain values with their corresponding SQL columns.
    columns = { ...columns, [column]: patch[key] };
  }
  return columns;
}

/** PostgreSQL write inputs derived from the table declarations. */
export function characterPatch(id: string, patch: CharacterUpdate) {
  const columns = getColumn(patch);
  const relations = Relation.fromPatch(id, patch);
  const attributes = Attributes.fromPatch(id, patch);
  return { columns, relations, attributes };
}
