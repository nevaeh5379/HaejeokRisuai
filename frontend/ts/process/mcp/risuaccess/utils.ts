import type { groupChat } from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";

import { charactersState, getCurrentCharacter } from "src/ts/storage/sql/characterStorage.svelte";

export function getCharacter(id: string): character | groupChat {
  return id
    ? charactersState.list.find((c) => c.chaId === id || c.name === id)
    : getCurrentCharacter();
}
