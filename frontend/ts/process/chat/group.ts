import { v4 } from "uuid";
import { findCharacterbyId } from "../../character/lookup";
import { checkCharOrder } from "../../character/order";
import { alertConfirm, alertError, alertSelectChar } from "../../gui/alert";
import * as m from "src/paraglide/messages";

import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { saveChatMessage } from "src/ts/storage/sql/messagePersistence";
import { saveImage } from "../../storage/files/assetPersistence";
import { getCharImage } from "../../character/image";
import type { GroupChatFields } from "@risuai/protocol/domain/groupChat.ts";
import type { Message } from "@risuai/protocol/domain/database.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { orderGroupSpeakers } from "@risuai/chat-core/group.ts";

type GroupFields = Pick<
  GroupChatFields,
  "chaId" | "type" | "name" | "image" | "characters" | "characterTalks" | "characterActive"
>;

const GROUP_READ_KEYS: [keyof GroupFields, ...(keyof GroupFields)[]] = [
  "chaId",
  "type",
  "name",
  "image",
  "characters",
  "characterTalks",
  "characterActive",
];

async function readGroupFields(
  sql: ISqlStorage,
  chaId: string,
): Promise<GroupFields | null> {
  try {
    return await sql.group.read(chaId, ...GROUP_READ_KEYS);
  } catch {
    return null;
  }
}

async function maybeAddFirstMessage(charId: string): Promise<void> {
  if (!(await alertConfirm(m.askLoadFirstMsg()))) return;
  const found = await findCharacterbyId(charId);
  const message: Message = {
    id: v4(),
    role: "char",
    data: found.firstMessage,
    saying: charId,
    time: Date.now(),
    disabled: false,
    otherUser: false,
    isComment: false,
  };
  const chatId = activeSelection.chatId;
  if (chatId) await saveChatMessage(chatId, message);
}

async function appendGroupChar(
  sql: ISqlStorage,
  chaId: string,
  group: GroupFields,
  charId: string,
): Promise<void> {
  await maybeAddFirstMessage(charId);
  group.characters.push(charId);
  group.characterTalks.push((1 / 6) * 4);
  group.characterActive.push(true);
  await sql.group.update(chaId, {
    characters: group.characters,
    characterTalks: group.characterTalks,
    characterActive: group.characterActive,
  });
}

export async function addGroupChar() {
  const chaId = activeSelection.chaId;
  if (!chaId) return;
  const sql = await getSqlStorage();
  const group = await readGroupFields(sql, chaId);
  if (!group) return;
  const res = await alertSelectChar();
  if (!res) return;
  if (group.characters.includes(res)) {
    void alertError(m.errors_alreadyCharInGroup());
    return;
  }
  await appendGroupChar(sql, chaId, group, res);
}

export async function rmCharFromGroup(index: number) {
  const chaId = activeSelection.chaId;
  if (!chaId) return;
  const sql = await getSqlStorage();
  const group = await readGroupFields(sql, chaId);
  if (!group) return;
  group.characters.splice(index, 1);
  group.characterTalks.splice(index, 1);
  group.characterActive.splice(index, 1);
  await sql.group.update(chaId, {
    characters: group.characters,
    characterTalks: group.characterTalks,
    characterActive: group.characterActive,
  });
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
  ).map((char) => ({
    id: char.id,
    talkness: char.talkness,
    index: char.index,
  }));
}

/**
 * Creates a new group entry for group chat creation directly in SQL storage
 * and returns its index in the ordered character list.
 *
 * 그룹 채팅 생성용 새 그룹 항목을 SQL 저장소에 직접 만들고
 * 정렬된 캐릭터 목록에서의 인덱스를 반환함.
 */
export async function createNewGroup(): Promise<number> {
  const sql = await getSqlStorage();
  const created = await sql.group.create("New Group");
  await sql.chat.create(created.id, "Chat 1");
  await checkCharOrder();
  const total = await sql.character.count();
  const items = await sql.character.list({ offset: 0, limit: total });
  const idx = items.findIndex((item) => item.chaId === created.id);
  return idx >= 0 ? idx : total - 1;
}

/**
 * Generates a composite avatar image for the active group when applicable.
 * 활성 그룹 채팅의 아바타 이미지를 생성하여 저장함.
 */
export async function makeGroupImage(): Promise<void> {
  const chaId = activeSelection.chaId;
  if (!chaId) return;
  const sql = await getSqlStorage();
  const activeGroup = await sql.group.read(chaId, "image").catch(() => null);
  if (!activeGroup?.image) return;

  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const images: HTMLImageElement[] = [];
  if (activeGroup.image) {
    const url = await getCharImage(activeGroup.image, "plain");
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
  await sql.group.update(chaId, { image: saved });
}
