import { v4 } from "uuid";
import * as m from "src/paraglide/messages";
import { alertConfirm } from "../gui/alert";
import { saveImage } from "../storage/files/assetPersistence";
import {
  OpenRealmStore,
  PlaygroundStore,
  selectedCharID,
} from "../core/stores.svelte";
import {
  clearActiveSelection,
  selectCharacter,
} from "../storage/sql/activeSelection.svelte";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import { batchStorageNotifications } from "../storage/sql/storageEvents.svelte";
import {
  createCharacterFromLegacy,
  loadCharacterSnapshot,
} from "../plugins/legacyStorageBridge";
import { defaultSdDataFunc } from "../storage/presets/presetDefaults";
import { chatTabsStore } from "../chat/chatTabs.svelte";
import { moduleUpdate } from "../process/modules/modules";
import { selectSingleFile } from "../util/util";
import {
  findCharacterIndexbyId,
  getCharacterListItemByIndex,
} from "./lookup";
import { checkCharOrder } from "./order";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { groupChat } from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";

type CharacterFormatTarget =
  | number
  | CharacterFields
  | character
  | groupChat
  | undefined;

/**
 * Creates a blank character directly in SQL storage, then returns its index
 * in the ordered character list.
 *
 * SQL 저장소에 빈 캐릭터를 직접 생성한 뒤 정렬된 캐릭터 목록에서의
 * 인덱스를 반환함.
 */
export async function createNewCharacter(): Promise<number> {
  const sql = await getSqlStorage();
  return batchStorageNotifications(async () => {
    const created = await sql.character.create("");
    await created.update({ sdData: defaultSdDataFunc() });
    await sql.chat.create(created.id, "Chat 1");
    await checkCharOrder();
    const total = await sql.character.count();
    return total - 1;
  });
}

/**
 * Opens a file picker to replace the avatar image for the character at `charIndex`.
 */
export async function selectCharImg(charIndex: number): Promise<void> {
  const item = await getCharacterListItemByIndex(charIndex);
  if (!item) return;

  const selected = await selectSingleFile([
    "png",
    "webp",
    "gif",
    "jpg",
    "jpeg",
  ]);
  if (!selected) return;

  const imgPath = await saveImage(selected.data);
  await dumpCharImage(charIndex);

  const sql = await getSqlStorage();
  await sql.character.update(item.chaId, { image: imgPath });
}

/**
 * Saves the current character image into `ccAssets` before replacing it.
 */
export async function dumpCharImage(charIndex: number): Promise<void> {
  const item = await getCharacterListItemByIndex(charIndex);
  if (!item) return;

  const sql = await getSqlStorage();
  const fields = await sql.character.read(item.chaId, "image", "ccAssets");
  if (!fields.image) return;

  const assets = [...(fields.ccAssets ?? [])];
  if (!assets.some((asset) => asset.uri === fields.image)) {
    assets.push({
      type: "icon",
      uri: fields.image,
      name: "icon",
      ext: "png",
    });
    await sql.character.update(item.chaId, { ccAssets: assets });
  }
}

/**
 * Switches the character avatar to one of its stored `ccAssets` entries.
 */
export async function changeCharImage(
  charIndex: number,
  changeIndex: number,
): Promise<void> {
  const item = await getCharacterListItemByIndex(charIndex);
  if (!item) return;

  const sql = await getSqlStorage();
  const fields = await sql.character.read(item.chaId, "image", "ccAssets");
  const assets = [...(fields.ccAssets ?? [])];
  const chosen = assets.at(changeIndex);
  if (!chosen) return;

  await dumpCharImage(charIndex);
  await sql.character.update(item.chaId, { image: chosen.uri });
}

/**
 * Writes `lastInteraction` for the character at a list index, when present.
 * 목록 인덱스의 캐릭터에 `lastInteraction`을 기록하며, 없으면 무시함.
 */
async function updateInteractionByIndex(
  index: number,
  interactionTime: number | undefined,
): Promise<void> {
  if (interactionTime === undefined) return;
  const item = await getCharacterListItemByIndex(index);
  if (!item) return;

  const sql = await getSqlStorage();
  await sql.character.update(item.chaId, {
    lastInteraction: interactionTime,
  });
}

/**
 * Updates the `lastInteraction` timestamp of a character addressed by list
 * index or by object reference.
 * 목록 인덱스 또는 객체 참조로 지정된 캐릭터의 `lastInteraction` 타임스탬프를
 * 갱신함.
 */
export async function characterFormatUpdate(
  indexOrCharacter: CharacterFormatTarget,
  options?: {
    interactionTime?: number;
  },
): Promise<void> {
  if (typeof indexOrCharacter === "number") {
    await updateInteractionByIndex(indexOrCharacter, options?.interactionTime);
    return;
  }

  if (!indexOrCharacter || indexOrCharacter.type === "group") return;
  if (options?.interactionTime !== undefined) {
    indexOrCharacter.lastInteraction = options.interactionTime;
  }
}

/**
 * Asks for double confirmation before a normal removal, false when declined.
 * 일반 제거 전 이중 확인을 요청하고 거부되면 false를 반환함.
 */
async function confirmCharRemoval(name: string): Promise<boolean> {
  const conf = await alertConfirm(m.removeConfirm() + name);
  if (!conf) return false;

  const conf2 = await alertConfirm(m.removeConfirm2() + name);
  return conf2;
}

/**
 * Restores a trashed character or group by clearing its `trashTime` and
 * refreshing character ordering.
 * `trashTime`을 초기화하고 캐릭터 순서를 갱신해 휴지통의 캐릭터 또는 그룹을 복구함.
 */
export async function restoreCharFromTrash(
  chaId: string,
  type: "character" | "group",
): Promise<void> {
  const sql = await getSqlStorage();
  if (type === "group") {
    await sql.group.update(chaId, { trashTime: 0 });
  } else {
    await sql.character.update(chaId, { trashTime: 0 });
  }
  await checkCharOrder();
}

/**
 * Permanently deletes the character or group at `chaId` together with its chats.
 * 캐릭터 또는 그룹과 그 채팅을 함께 영구 삭제함.
 */
async function deleteCharacterPermanently(
  chaId: string,
  type: "character" | "group",
): Promise<void> {
  const sql = await getSqlStorage();
  if (type === "group") {
    await sql.group.delete(chaId);
  } else {
    await sql.character.delete(chaId);
  }
  chatTabsStore.pruneCharacter(chaId);
}

/**
 * Soft-deletes (or permanently deletes) a character identified by `chaId` or list index.
 */
export async function removeChar(
  identifier: string | number,
  name: string,
  type: "normal" | "permanent" | "permanentForce" = "normal",
): Promise<void> {
  if (type !== "permanentForce" && !(await confirmCharRemoval(name))) return;

  const index =
    typeof identifier === "string"
      ? await findCharacterIndexbyId(identifier)
      : identifier;
  const item = await getCharacterListItemByIndex(index);
  if (!item) return;

  if (type === "normal") {
    const sql = await getSqlStorage();
    if (item.type === "group") {
      await sql.group.update(item.chaId, { trashTime: Date.now() });
    } else {
      await sql.character.update(item.chaId, { trashTime: Date.now() });
    }
  } else {
    await deleteCharacterPermanently(item.chaId, item.type);
  }

  await checkCharOrder();
  clearActiveSelection();
  selectedCharID.set(-1);
}

/**
 * Selects a character by list index, loads its active state from SQL storage,
 * and updates module state.
 */
export async function changeChar(
  index: number,
  arg: {
    reseter?: () => void;
    chatIndex?: number;
    chatId?: string;
  } = {},
): Promise<void> {
  const reseter = arg.reseter ?? (() => {});
  reseter();
  PlaygroundStore.set(0);
  OpenRealmStore.set(false);

  const item = await getCharacterListItemByIndex(index);
  if (!item) {
    clearActiveSelection();
    selectedCharID.set(-1);
    return;
  }

  const sql = await getSqlStorage();
  let chatId = arg.chatId;
  if (!chatId) {
    const chatOffset = Math.max(0, arg.chatIndex ?? 0);
    const chats = await sql.chat.list(item.chaId, {
      offset: chatOffset,
      limit: 1,
    });
    chatId = chats.at(0)?.id;
  }

  // Persist lastInteraction before switching activeSelection so newly mounted
  // chat views do not immediately re-query every character field twice.
  await sql.character.update(item.chaId, { lastInteraction: Date.now() });
  selectCharacter(item.chaId, chatId);
  selectedCharID.set(index);

  void moduleUpdate(index, { reloadMessages: false });
}

/**
 * Duplicates a character (including all chats and messages) in SQL storage
 * and returns the new character's list index.
 */
export async function duplicateCharacter(
  characterIndex: number,
): Promise<number | null> {
  const item = await getCharacterListItemByIndex(characterIndex);
  if (!item) return null;

  const snapshot = await loadCharacterSnapshot(item.chaId);
  if (!snapshot) return null;

  const cloned = safeStructuredClone(snapshot);
  cloned.name = `${cloned.name} (Copy)`;
  cloned.chaId = v4();
  for (const chat of cloned.chats) {
    chat.id = v4();
    for (const msg of chat.message) {
      msg.chatId = v4();
    }
  }

  const newChaId = await createCharacterFromLegacy(cloned);
  await checkCharOrder();
  const newIndex = await findCharacterIndexbyId(newChaId);
  return newIndex >= 0 ? newIndex : null;
}
