import { writable } from "svelte/store";
import {
  activeCharacterState,
  getCharacterListItemByIndex,
  refreshActiveCharacter,
} from "../storage/sql/activeCharacter.svelte";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import { saveImage } from "../storage/files/assetPersistence";
import { selectMultipleFile } from "../util";
import { findCharacterbyId } from "./lookup";

export const addingEmotion = writable(false);

/**
 * Adds one or more emotion images to the character at `charId`.
 *
 * `charId` 캐릭터에 감정 이미지 1개 이상을 추가합니다.
 */
export async function addCharEmotion(charId: number): Promise<void> {
  const item = getCharacterListItemByIndex(charId);
  if (!item) return;

  addingEmotion.set(true);
  try {
    const files = await selectMultipleFile([
      "png",
      "webp",
      "gif",
      "jpg",
      "jpeg",
    ]);
    if (!files || files.length === 0) return;

    const sql = await getSqlStorage();
    const fields = await sql.character.read(item.chaId, "emotionImages");
    const emotions: [string, string][] = [...(fields.emotionImages ?? [])];

    for (const file of files) {
      const imgPath = await saveImage(file.data);
      const baseName = file.name.replace(/\.[^/.]+$/, "");
      emotions.push([baseName, imgPath]);
    }

    await sql.character.update(item.chaId, { emotionImages: emotions });
    if (activeCharacterState.character?.chaId === item.chaId) {
      await refreshActiveCharacter(item.chaId);
    }
  } finally {
    addingEmotion.set(false);
  }
}

/**
 * Removes an emotion image at `emotionId` from the character at `charId`.
 *
 * `charId` 캐릭터에서 `emotionId` 위치의 감정 이미지를 제거합니다.
 */
export async function rmCharEmotion(
  charId: number,
  emotionId: number,
): Promise<void> {
  const item = getCharacterListItemByIndex(charId);
  if (!item) return;

  const sql = await getSqlStorage();
  const fields = await sql.character.read(item.chaId, "emotionImages");
  const emotions = [...(fields.emotionImages ?? [])];
  if (emotionId < 0 || emotionId >= emotions.length) return;

  emotions.splice(emotionId, 1);
  await sql.character.update(item.chaId, { emotionImages: emotions });
  if (activeCharacterState.character?.chaId === item.chaId) {
    await refreshActiveCharacter(item.chaId);
  }
}

export function defaultEmotion(em: [string, string][]) {
  if (!em) return "";

  for (const v of em) if (v[0] === "neutral") return v[1];

  return "";
}

export async function getEmotion(
  chaEmotion: { [key: string]: [string, string, number][] },
  type: "contain" | "plain" | "css",
) {
  const { getCharImage } = await import("./image");
  const currentDat = activeCharacterState.character as unknown as {
    chaId: string;
    type: string;
    characters: string[];
    viewScreen: string;
  } | null;
  if (!currentDat) return [];

  let charIdList: string[] = [];

  if (currentDat.type === "group") {
    if (currentDat.characters.length === 0) return [];

    switch (currentDat.viewScreen) {
      case "multiple":
        charIdList = currentDat.characters;
        break;
      case "single": {
        let newist: [string, string, number] = ["", "", 0];
        let newistChar = currentDat.characters[0];
        for (const currentChar of currentDat.characters) {
          const cha = chaEmotion[currentChar];
          if (cha) {
            const latestEmotion = cha[cha.length - 1];
            if (latestEmotion && latestEmotion[2] > newist[2]) {
              newist = latestEmotion;
              newistChar = currentChar;
            }
          }
        }
        charIdList = [newistChar];
        break;
      }
      case "emp": {
        charIdList = currentDat.characters;
        break;
      }
    }
  } else charIdList = [currentDat.chaId];

  const datas: string[] = [
    currentDat.viewScreen === "emp" ? "emp" : ("normal" as const),
  ];
  for (const chaid of charIdList) {
    const currentChar = findCharacterbyId(chaid);
    if (currentChar.viewScreen === "emotion") {
      const currEmotion = chaEmotion[currentChar.chaId];
      let im = "";
      if (!currEmotion || currEmotion.length === 0) {
        im =
          (await getCharImage(
            defaultEmotion(currentChar?.emotionImages),
            type,
          )) ?? "";
      } else {
        im =
          (await getCharImage(
            currEmotion[currEmotion.length - 1][1],
            type,
          )) ?? "";
      }

      if (im && im.length > 2) datas.push(im);
    } else if (currentChar.viewScreen === "imggen") {
      const currEmotion = chaEmotion[currentChar.chaId];
      if (!currEmotion || currEmotion.length === 0) {
        const img = await getCharImage(currentChar.image ?? "", "plain");
        if (img) datas.push(img);
      } else datas.push(currEmotion[currEmotion.length - 1][1]);
    }
  }
  return datas;
}
