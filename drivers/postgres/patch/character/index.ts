import type { Updateable } from "kysely";
import type {
  CharacterFields,
  CharacterUpdate,
} from "../../../../shared/protocol/domain/character.ts";
import type { CharactersTable } from "../../../../shared/protocol/tables/character.ts";
import { CHARACTER_FIELD_COLUMNS } from "../../relationalCodec.ts";
import { Attributes } from "./attributes.ts";
import { Relation } from "./relation.ts";

export function getColumn(patch: CharacterUpdate): Updateable<CharactersTable> {
  const columns: Updateable<CharactersTable> = {};
  const keys = (Object.keys(patch) as (keyof CharacterFields)[]).filter(
    (v) => patch[v] !== undefined,
  );
  for (const key of keys) {
    if (!Object.hasOwn(CHARACTER_FIELD_COLUMNS, key)) continue;
    const column =
      CHARACTER_FIELD_COLUMNS[key as keyof typeof CHARACTER_FIELD_COLUMNS];

    // The field map pairs domain values with their corresponding SQL columns.
    Object.assign(columns, { [column]: patch[key] });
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
