import type { Insertable } from "kysely";
import type {
  CharacterFields,
  CharacterUpdate,
} from "../../../../shared/protocol/domain/character.ts";
import type { CharacterTables } from "../../../../shared/protocol/tables/character.ts";
import { isCharacterAttributeKey } from "../../codecs/relationalCodec.ts";
import { encodeJsonValue } from "../../../postgres/jsonCodec.ts";
import { typedKeys } from "../../utils/keys.ts";

export type Rows = Insertable<CharacterTables["character.attributes"]>[];
export type Keys = (keyof CharacterFields)[];

export const Attributes = {
  fromPatch(id: string, patch: CharacterUpdate): Rows {
    return typedKeys(patch)      .filter((e) => patch[e] !== undefined && isCharacterAttributeKey(e))
      .map((e) => {
        return {
          character_id: id,
          key: e,
          value: JSON.stringify(encodeJsonValue(patch[e])),
        } satisfies Insertable<CharacterTables["character.attributes"]>;
      });
  },
};
