import { writable } from "svelte/store";
import { activeSelection } from "../storage/sql/activeSelection.svelte";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import { saveImage } from "../storage/files/assetPersistence";
import { loadCharacterSnapshot } from "../plugins/legacyStorageBridge";
import { selectMultipleFile } from "../util/util";
import { findCharacterbyId, getCharacterListItemByIndex } from "./lookup";
import type {
  character,
  groupChat,
} from "@risuai/protocol/domain/legacy/character.ts";

export const addingEmotion = writable(false);

/**
 * Adds one or more emotion images to the character at `charId`.
 *
 * `charId` 캐릭터에 감정 이미지 1개 이상을 추가합니다.
 */
export async function addCharEmotion(charId: number): Promise<void> {
  const item = await getCharacterListItemByIndex(charId);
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
    const emotions: [string, string][] = [...fields.emotionImages];

    for (const file of files) {
      const imgPath = await saveImage(file.data);
      const baseName = file.name.replace(/\.[^/.]+$/, "");
      emotions.push([baseName, imgPath]);
    }

    await sql.character.update(item.chaId, { emotionImages: emotions });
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
  const item = await getCharacterListItemByIndex(charId);
  if (!item) return;

  const sql = await getSqlStorage();
  const fields = await sql.character.read(item.chaId, "emotionImages");
  const emotions = [...fields.emotionImages];
  if (emotionId < 0 || emotionId >= emotions.length) return;

  emotions.splice(emotionId, 1);
  await sql.character.update(item.chaId, { emotionImages: emotions });
}

export function defaultEmotion(em: [string, string][]) {
  for (const v of em) if (v[0] === "neutral") return v[1];

  return "";
}

/** Per-character emotion entries keyed by character ID. 캐릭터 ID별 감정 항목 매핑입니다. */
type EmotionMap = { [key: string]: [string, string, number][] };

/** Emotion image resolver signature used by the helpers below. 아래 헬퍼에서 사용되는 감정 이미지 해석 함수 시그니처입니다. */
type GetCharImageFn = (
  loc: string,
  type: "plain" | "css" | "contain" | "lgcss",
) => Promise<string | null>;

/**
 * Reads an emotion entry list, typed as possibly missing for unknown keys.
 * 알 수 없는 키의 경우 없음을 타입으로 반영하여 감정 항목 목록을 읽습니다.
 */
function readEmotions(
  chaEmotion: EmotionMap,
  chaId: string,
): [string, string, number][] | undefined {
  return chaEmotion[chaId];
}

/**
 * Resolves the character IDs whose emotion images apply to the snapshot.
 * 스냅샷에 적용될 감정 이미지의 캐릭터 ID 목록을 확인합니다.
 *
 * @returns Character IDs, or `null` for an empty group (caller returns `[]`).
 * 캐릭터 ID 목록이며, 빈 그룹의 경우 `null`(호출측에서 `[]` 반환)입니다.
 */
function resolveEmotionCharIds(
  snapshot: character | groupChat,
  chaEmotion: EmotionMap,
): string[] | null {
  if (snapshot.type !== "group") return [snapshot.chaId];
  if (snapshot.characters.length === 0) return null;

  switch (snapshot.viewScreen) {
    case "multiple":
    case "emp":
      return snapshot.characters;
    case "single":
      return [findLatestEmotionChar(snapshot.characters, chaEmotion)];
    case "none":
      return [];
  }
}

/**
 * Picks the character whose newest emotion entry has the highest emotion ID.
 * 최신 감정 항목의 감정 ID가 가장 큰 캐릭터를 선택합니다.
 */
function findLatestEmotionChar(
  characters: string[],
  chaEmotion: EmotionMap,
): string {
  let latest: [string, string, number] = ["", "", 0];
  let latestChar = characters[0];
  for (const currentChar of characters) {
    const cha = readEmotions(chaEmotion, currentChar);
    if (!cha) continue;
    const latestEmotion = cha.at(-1);
    if (latestEmotion && latestEmotion[2] > latest[2]) {
      latest = latestEmotion;
      latestChar = currentChar;
    }
  }
  return latestChar;
}

/**
 * Resolves the emotion-screen image URL for one character.
 * 한 캐릭터의 감정 화면 이미지 URL을 해석합니다.
 */
async function resolveEmotionScreenImage(
  currentChar: character,
  chaEmotion: EmotionMap,
  type: "contain" | "plain" | "css",
  getCharImage: GetCharImageFn,
): Promise<string[]> {
  const latestEmotion = readEmotions(chaEmotion, currentChar.chaId)?.at(-1);
  const emotionKey =
    latestEmotion === undefined
      ? defaultEmotion(currentChar.emotionImages)
      : latestEmotion[1];
  const im = (await getCharImage(emotionKey, type)) ?? "";

  return im.length > 2 ? [im] : [];
}

/**
 * Resolves the imggen-screen image URL for one character.
 * 한 캐릭터의 이미지 생성 화면 이미지 URL을 해석합니다.
 */
async function resolveImgGenImage(
  currentChar: character,
  chaEmotion: EmotionMap,
  getCharImage: GetCharImageFn,
): Promise<string[]> {
  const latestEmotion = readEmotions(chaEmotion, currentChar.chaId)?.at(-1);
  if (latestEmotion !== undefined) return [latestEmotion[1]];
  const img = await getCharImage(currentChar.image ?? "", "plain");
  return img ? [img] : [];
}

/**
 * Resolves the emotion image URLs contributed by one character, if any.
 * 한 캐릭터가 기여하는 감정 이미지 URL 목록을 반환합니다.
 */
async function resolveCharacterEmotions(
  currentChar: character,
  chaEmotion: EmotionMap,
  type: "contain" | "plain" | "css",
  getCharImage: GetCharImageFn,
): Promise<string[]> {
  if (currentChar.viewScreen === "emotion") {
    return resolveEmotionScreenImage(
      currentChar,
      chaEmotion,
      type,
      getCharImage,
    );
  }
  if (currentChar.viewScreen === "imggen") {
    return resolveImgGenImage(currentChar, chaEmotion, getCharImage);
  }
  return [];
}

export async function getEmotion(
  chaEmotion: EmotionMap,
  type: "contain" | "plain" | "css",
) {
  const { getCharImage } = await import("./image");
  const activeChaId = activeSelection.chaId;
  if (!activeChaId) return [];
  const currentDat = await loadCharacterSnapshot(activeChaId);
  if (!currentDat) return [];

  const charIdList = resolveEmotionCharIds(currentDat, chaEmotion);
  if (charIdList === null) return [];

  const datas: string[] = [
    currentDat.viewScreen === "emp" ? "emp" : ("normal" as const),
  ];
  for (const chaid of charIdList) {
    const currentChar = await findCharacterbyId(chaid);
    const images = await resolveCharacterEmotions(
      currentChar,
      chaEmotion,
      type,
      getCharImage,
    );
    datas.push(...images);
  }
  return datas;
}
