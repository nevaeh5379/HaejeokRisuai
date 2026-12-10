import { v4 } from "uuid";
import { language } from "src/lang";
import { alertConfirm } from "../alert";
import { saveImage } from "../storage/files/assetPersistence";
import {
  OpenRealmStore,
  PlaygroundStore,
  selectedCharID,
} from "../stores.svelte";
import {
  activeCharacterState,
  characterListState,
  clearActiveCharacter,
  getCharacterListItemByIndex,
  refreshActiveCharacter,
  refreshCharacterList,
  selectCharacterById,
} from "../storage/sql/activeCharacter.svelte";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import {
  createCharacterFromLegacy,
  loadCharacterSnapshot,
} from "../plugins/legacyStorageBridge";
import { defaultSdDataFunc } from "../storage/presets/presetDefaults";
import { chatTabsStore } from "../chatTabs.svelte";
import { moduleUpdate } from "../process/modules";
import { selectSingleFile } from "../util";
import { findCharacterIndexbyId } from "./lookup";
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
 * Creates a blank character directly in SQL storage, refreshes the character
 * list, and returns its index in {@link characterListState}.
 *
 * SQL 저장소에 빈 캐릭터를 직접 생성하고 캐릭터 목록을 갱신한 뒤
 * {@link characterListState}에서의 인덱스를 반환합니다.
 */
export async function createNewCharacter(): Promise<number> {
  const sql = await getSqlStorage();
  const created = await sql.character.create("");
  await created.update({ sdData: defaultSdDataFunc() });
  await sql.chat.create(created.id, "Chat 1");
  await refreshCharacterList();
  const idx = characterListState.items.findIndex((item) => item.chaId === created.id);
  return idx >= 0 ? idx : characterListState.items.length - 1;
}

/**
 * Opens a file picker to replace the avatar image for the character at `charIndex`.
 */
export async function selectCharImg(charIndex: number): Promise<void> {
  const item = getCharacterListItemByIndex(charIndex);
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
  await refreshCharacterList();
  if (activeCharacterState.character?.chaId === item.chaId) {
    await refreshActiveCharacter(item.chaId);
  }
}

/**
 * Saves the current character image into `ccAssets` before replacing it.
 */
export async function dumpCharImage(charIndex: number): Promise<void> {
  const item = getCharacterListItemByIndex(charIndex);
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
    if (activeCharacterState.character?.chaId === item.chaId) {
      await refreshActiveCharacter(item.chaId);
    }
  }
}

/**
 * Switches the character avatar to one of its stored `ccAssets` entries.
 */
export async function changeCharImage(
  charIndex: number,
  changeIndex: number,
): Promise<void> {
  const item = getCharacterListItemByIndex(charIndex);
  if (!item) return;

  const sql = await getSqlStorage();
  const fields = await sql.character.read(item.chaId, "image", "ccAssets");
  const assets = [...(fields.ccAssets ?? [])];
  const chosen = assets[changeIndex];
  if (!chosen) return;

  await dumpCharImage(charIndex);
  await sql.character.update(item.chaId, { image: chosen.uri });
  await refreshCharacterList();
  if (activeCharacterState.character?.chaId === item.chaId) {
    await refreshActiveCharacter(item.chaId);
  }
}

/**
 * Normalizes optional fields on a character object or updates the active
 * character's `lastInteraction` timestamp in SQL storage.
 */
export async function characterFormatUpdate(
  indexOrCharacter: CharacterFormatTarget,
  options?: {
    interactionTime?: number;
  },
): Promise<void> {
  if (typeof indexOrCharacter === "number") {
    const item = getCharacterListItemByIndex(indexOrCharacter);
    if (!item) return;
    if (options?.interactionTime !== undefined) {
      const sql = await getSqlStorage();
      await sql.character.update(item.chaId, {
        lastInteraction: options.interactionTime,
      });
    }
    return;
  }

  if (!indexOrCharacter || indexOrCharacter.type === "group") return;
  indexOrCharacter.alternateGreetings ??= [];
  indexOrCharacter.globalLore ??= [];
  indexOrCharacter.customscript ??= [];
  indexOrCharacter.triggerscript ??= [];
  indexOrCharacter.emotionImages ??= [];
  indexOrCharacter.bias ??= [];
  if (options?.interactionTime !== undefined) {
    indexOrCharacter.lastInteraction = options.interactionTime;
  }
}

/**
 * Soft-deletes (or permanently deletes) a character identified by `chaId` or list index.
 */
export async function removeChar(
  identifier: string | number,
  name: string,
  type: "normal" | "permanent" | "permanentForce" = "normal",
): Promise<void> {
  if (type !== "permanentForce") {
    const conf = await alertConfirm(language.removeConfirm + name);
    if (!conf) return;

    const conf2 = await alertConfirm(language.removeConfirm2 + name);
    if (!conf2) return;
  }

  const index =
    typeof identifier === "string"
      ? findCharacterIndexbyId(identifier)
      : identifier;
  const item = getCharacterListItemByIndex(index);
  if (!item) return;

  const sql = await getSqlStorage();
  if (type === "normal") {
    await sql.character.update(item.chaId, { trashTime: Date.now() });
  } else {
    const chatCount = await sql.chat.count(item.chaId);
    if (chatCount > 0) {
      const chatRefs = await sql.chat.list(item.chaId, {
        offset: 0,
        limit: chatCount,
      });
      for (const ref of chatRefs) {
        await sql.chat.delete(ref.id);
      }
    }
    await sql.character.update(item.chaId, { trashTime: Date.now() });
    chatTabsStore.pruneCharacter(item.chaId);
  }

  await refreshCharacterList();
  checkCharOrder();
  clearActiveCharacter();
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

  const item = getCharacterListItemByIndex(index);
  if (!item) {
    clearActiveCharacter();
    selectedCharID.set(-1);
    return;
  }

  await selectCharacterById(item.chaId, {
    chatId: arg.chatId,
    chatIndex: arg.chatIndex,
  });

  await characterFormatUpdate(index, { interactionTime: Date.now() });
  moduleUpdate(index);
}

/**
 * Duplicates a character (including all chats and messages) in SQL storage
 * and returns the new character's list index.
 */
export async function duplicateCharacter(
  characterIndex: number,
): Promise<number | null> {
  const item = getCharacterListItemByIndex(characterIndex);
  if (!item) return null;

  const snapshot = await loadCharacterSnapshot(item.chaId);
  if (!snapshot) return null;

  const cloned = safeStructuredClone(snapshot);
  cloned.name = `${cloned.name} (Copy)`;
  cloned.chaId = v4();
  for (const chat of cloned.chats ?? []) {
    chat.id = v4();
    for (const msg of chat.message ?? []) {
      msg.chatId = v4();
    }
  }

  const newChaId = await createCharacterFromLegacy(cloned);
  const newIndex = characterListState.items.findIndex(
    (entry) => entry.chaId === newChaId,
  );
  return newIndex >= 0 ? newIndex : null;
}
