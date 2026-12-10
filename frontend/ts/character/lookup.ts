import {
  activeCharacterState,
  characterListState,
} from "../storage/sql/activeCharacter.svelte";
import { createBlankChar } from "./defaults";

export function findCharacterbyId(id: string) {
  if (activeCharacterState.character?.chaId === id) {
    return activeCharacterState.character;
  }

  const item = characterListState.items.find((char) => char.chaId === id);
  const unknown = createBlankChar();
  if (item) {
    unknown.chaId = item.chaId;
    unknown.name = item.name;
    unknown.image = item.image ?? "";
  } else {
    unknown.name = "Unknown Character";
  }
  return unknown;
}

export function findCharacterIndexbyId(id: string) {
  return characterListState.items.findIndex((char) => char.chaId === id);
}

export function getCharacterIndexObject() {
  const result: { [key: string]: number } = {};
  for (let i = 0; i < characterListState.items.length; i++) {
    result[characterListState.items[i].chaId] = i;
  }
  return result;
}
