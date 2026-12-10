import { findCharacterbyId } from "../character/lookup";
import { alertConfirm, alertError, alertSelectChar } from "../alert";
import { language } from "src/lang";

import {
  activeCharacterState,
  updateActiveCharacter,
} from "src/ts/storage/sql/activeCharacter.svelte";
import { saveChatMessage } from "src/ts/storage/sql/messagePersistence";
import type { groupChat } from "@risuai/protocol/domain/database.ts";
import { orderGroupSpeakers } from "@risuai/chat-core/group.ts";

export async function addGroupChar() {
  const group = activeCharacterState.character as unknown as
    | (groupChat & { characters: string[] })
    | null;
  if (group && group.type === "group") {
    const res = await alertSelectChar();
    if (res) {
      if (group.characters.includes(res)) {
        alertError(language.errors.alreadyCharInGroup);
      } else {
        if (await alertConfirm(language.askLoadFirstMsg)) {
          const message = {
            role: "char" as const,
            data: findCharacterbyId(res).firstMessage,
            saying: res,
            time: Date.now(),
          };
          activeCharacterState.messages.push(message);
          const chatId = activeCharacterState.activeChatId;
          if (chatId) void saveChatMessage(chatId, message);
        }

        group.characters.push(res);
        group.characterTalks.push((1 / 6) * 4);
        group.characterActive.push(true);
        void updateActiveCharacter({
          characters: group.characters,
          characterTalks: group.characterTalks,
          characterActive: group.characterActive,
        } as never);
      }
    }
  }
}

export function rmCharFromGroup(index: number) {
  const group = activeCharacterState.character as unknown as
    | (groupChat & { characters: string[] })
    | null;
  if (group && group.type === "group") {
    group.characters.splice(index, 1);
    group.characterTalks.splice(index, 1);
    group.characterActive.splice(index, 1);
    void updateActiveCharacter({
      characters: group.characters,
      characterTalks: group.characterTalks,
      characterActive: group.characterActive,
    } as never);
  }
}

export type GroupOrder = {
  id: string;
  talkness: number;
  index: number;
};

export function groupOrder(chars: GroupOrder[], input: string): GroupOrder[] {
  return orderGroupSpeakers(
    chars.map((char) => ({
      ...char,
      name: findCharacterbyId(char.id).name,
    })),
    input,
  ).map(({ name: _name, ...char }) => char);
}
