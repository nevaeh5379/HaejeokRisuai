import type { groupChat } from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";

import {
  activeCharacterState,
  characterListState,
} from "src/ts/storage/sql/activeCharacter.svelte";
import { findCharacterbyId } from "src/ts/character/lookup";

export function getCharacter(id: string): character | groupChat {
  if (!id) {
    return activeCharacterState.character as unknown as
      | character
      | groupChat
      | undefined;
  }
  const item = characterListState.items.find(
    (c) => c.chaId === id || c.name === id,
  );
  if (!item) return undefined as unknown as character | groupChat;
  return findCharacterbyId(item.chaId) as unknown as character | groupChat;
}
