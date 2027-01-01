import type { Insertable } from "kysely";
import type {
  CharacterFields,
  CharacterUpdate,
} from "../../../../shared/protocol/domain/character.ts";
import type { CharacterTables } from "../../../../shared/protocol/tables/character.ts";
import { isCharacterAttributeKey } from "../../relationalCodec.ts";
import { typedKeys } from "../../utils/keys.ts";

export type Rows = Insertable<CharacterTables["character.attributes"]>[];
export type Keys = (keyof CharacterFields)[];

export const Attributes = {
  fromPatch(id: string, patch: CharacterUpdate): Rows {
    const rows: Rows = [];
    for (const key of typedKeys(patch)) {
      if (!isCharacterAttributeKey(key)) continue;
      const value = patch[key];
      if (value === undefined) continue;
      rows.push({
        character_id: id,
        key,
        value,
      });
    }
    return rows;
  },
};
