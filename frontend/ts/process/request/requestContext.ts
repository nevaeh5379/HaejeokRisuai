import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import {
  CHARACTER_KEYS,
  type CharacterFields,
} from "@risuai/protocol/domain/character.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";

import type { RequestDataArgumentExtended } from "./requestContracts";

export async function resolveRequestCharacter(
  arg: RequestDataArgumentExtended,
): Promise<CharacterFields | character | undefined> {
  if (arg.currentChar) return arg.currentChar;

  const chaId = activeSelection.chaId;
  if (!chaId) return undefined;

  const sql = await getSqlStorage();
  const firstKey = CHARACTER_KEYS.at(0);
  if (!firstKey) return undefined;
  try {
    return await sql.character.read(
      chaId,
      firstKey,
      ...CHARACTER_KEYS.slice(1),
    );
  } catch {
    return undefined;
  }
}

export async function resolveRequestParserContext(
  arg: RequestDataArgumentExtended,
) {
  return {
    chara: await resolveRequestCharacter(arg),
    chatTarget: arg.triggerTarget,
  };
}

export function resolveRequestToolContext(arg: RequestDataArgumentExtended) {
  return {
    currentChar: arg.currentChar,
    chatTarget: arg.triggerTarget,
  };
}
