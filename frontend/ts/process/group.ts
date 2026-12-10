import { findCharacterbyId } from "../character/lookup";
import { alertConfirm, alertError, alertSelectChar } from "../alert";
import { language } from "src/lang";

import {
  activeCharacterState,
  characterListState,
  refreshCharacterList,
  updateActiveCharacter,
} from "src/ts/storage/sql/activeCharacter.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { saveChatMessage } from "src/ts/storage/sql/messagePersistence";
import { saveImage } from "../storage/files/assetPersistence";
import { defaultSdDataFunc } from "../storage/presets/presetDefaults";
import { getCharImage } from "../character/image";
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

/**
 * Creates a new group entry for group chat creation directly in SQL storage
 * and returns its index in {@link characterListState}.
 *
 * 그룹 채팅 생성용 새 그룹 항목을 SQL 저장소에 직접 만들고
 * {@link characterListState}에서의 인덱스를 반환합니다.
 */
export async function createNewGroup(): Promise<number> {
  const sql = await getSqlStorage();
  const created = await sql.character.create("New Group");
  await created.update({ sdData: defaultSdDataFunc() });
  await sql.chat.create(created.id, "Chat 1");
  await refreshCharacterList();
  const idx = characterListState.items.findIndex((item) => item.chaId === created.id);
  return idx >= 0 ? idx : characterListState.items.length - 1;
}

/**
 * Generates a composite avatar image for the active character when applicable.
 */
export async function makeGroupImage(): Promise<void> {
  const activeChar = activeCharacterState.character;
  if (!activeChar?.chaId) return;

  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const images: HTMLImageElement[] = [];
  if (activeChar.image) {
    const url = await getCharImage(activeChar.image, "plain");
    if (url) {
      await new Promise<void>((resolve) => {
        const img = new Image();
        img.onload = () => {
          images.push(img);
          resolve();
        };
        img.onerror = () => resolve();
        img.src = url;
      });
    }
  }

  if (images.length === 0) return;
  ctx.drawImage(images[0], 0, 0, canvas.width, canvas.height);

  const dataUrl = canvas.toDataURL("image/png");
  const matches = /^data:image\/\w+;base64,(.+)$/.exec(dataUrl);
  if (!matches || !matches[1]) return;

  const saved = await saveImage(Buffer.from(matches[1], "base64"));
  await updateActiveCharacter({ image: saved });
}
