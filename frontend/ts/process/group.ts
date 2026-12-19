import { findCharacterbyId } from "../character/lookup";
import { checkCharOrder } from "../character/order";
import { alertConfirm, alertError, alertSelectChar } from "../alert";
import { language } from "src/lang";

import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { saveChatMessage } from "src/ts/storage/sql/messagePersistence";
import { saveImage } from "../storage/files/assetPersistence";
import { defaultSdDataFunc } from "../storage/presets/presetDefaults";
import { getCharImage } from "../character/image";
import type { groupChat } from "@risuai/protocol/domain/database.ts";
import type { CharacterFields, CharacterUpdate } from "@risuai/protocol/domain/character.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { orderGroupSpeakers } from "@risuai/chat-core/group.ts";

type GroupFields = Pick<
  groupChat,
  "type" | "name" | "image" | "characters" | "characterTalks" | "characterActive"
> & { chaId: string };

const GROUP_READ_KEYS = [
  "chaId",
  "type",
  "name",
  "image",
  "characters",
  "characterTalks",
  "characterActive",
] as const;

async function readGroupFields(
  sql: ISqlStorage,
  chaId: string,
): Promise<GroupFields | null> {
  try {
    const keys = GROUP_READ_KEYS as unknown as [
      keyof CharacterFields,
      ...(keyof CharacterFields)[],
    ];
    const fields = await sql.character.read(chaId, ...keys);
    return fields as unknown as GroupFields;
  } catch {
    return null;
  }
}

export async function addGroupChar() {
  const chaId = activeSelection.chaId;
  if (!chaId) return;
  const sql = await getSqlStorage();
  const group = await readGroupFields(sql, chaId);
  if (group && group.type === "group") {
    const res = await alertSelectChar();
    if (res) {
      if (group.characters.includes(res)) {
        alertError(language.errors.alreadyCharInGroup);
      } else {
        if (await alertConfirm(language.askLoadFirstMsg)) {
          const found = await findCharacterbyId(res);
          const message = {
            role: "char" as const,
            data: found.firstMessage,
            saying: res,
            time: Date.now(),
          };
          const chatId = activeSelection.chatId;
          if (chatId) await saveChatMessage(chatId, message);
        }

        group.characters.push(res);
        group.characterTalks.push((1 / 6) * 4);
        group.characterActive.push(true);
        await sql.character.update(chaId, {
          characters: group.characters,
          characterTalks: group.characterTalks,
          characterActive: group.characterActive,
        } as unknown as CharacterUpdate);
      }
    }
  }
}

export async function rmCharFromGroup(index: number) {
  const chaId = activeSelection.chaId;
  if (!chaId) return;
  const sql = await getSqlStorage();
  const group = await readGroupFields(sql, chaId);
  if (group && group.type === "group") {
    group.characters.splice(index, 1);
    group.characterTalks.splice(index, 1);
    group.characterActive.splice(index, 1);
    await sql.character.update(chaId, {
      characters: group.characters,
      characterTalks: group.characterTalks,
      characterActive: group.characterActive,
    } as unknown as CharacterUpdate);
  }
}

export type GroupOrder = {
  id: string;
  talkness: number;
  index: number;
};

export async function groupOrder(
  chars: GroupOrder[],
  input: string,
): Promise<GroupOrder[]> {
  const sql = await getSqlStorage();
  const ids = [...new Set(chars.map((char) => char.id))];
  const rows = ids.length
    ? await sql.character.readMany(ids, ["name"])
    : [];
  const names = new Map(
    rows.map((row) => [row.chaId, row.name] as const),
  );
  return orderGroupSpeakers(
    chars.map((char) => ({
      ...char,
      name: names.get(char.id) ?? "Unknown Character",
    })),
    input,
  ).map(({ name: _name, ...char }) => char);
}

/**
 * Creates a new group entry for group chat creation directly in SQL storage
 * and returns its index in the ordered character list.
 *
 * 그룹 채팅 생성용 새 그룹 항목을 SQL 저장소에 직접 만들고
 * 정렬된 캐릭터 목록에서의 인덱스를 반환합니다.
 */
export async function createNewGroup(): Promise<number> {
  const sql = await getSqlStorage();
  const created = await sql.character.create("New Group");
  await created.update({ sdData: defaultSdDataFunc() });
  await sql.chat.create(created.id, "Chat 1");
  await checkCharOrder();
  const total = await sql.character.count();
  const items = await sql.character.list({ offset: 0, limit: total });
  const idx = items.findIndex((item) => item.chaId === created.id);
  return idx >= 0 ? idx : total - 1;
}

/**
 * Generates a composite avatar image for the active character when applicable.
 */
export async function makeGroupImage(): Promise<void> {
  const chaId = activeSelection.chaId;
  if (!chaId) return;
  const sql = await getSqlStorage();
  const activeChar = await sql.character.read(chaId, "image").catch(() => null);
  if (!activeChar?.image) return;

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
  await sql.character.update(chaId, { image: saved });
}
