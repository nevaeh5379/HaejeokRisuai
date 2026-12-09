import { get, writable } from "svelte/store";
import { v4 } from "uuid";
import { language } from "src/lang";
import {
  alertAddCharacter,
  alertConfirm,
  alertError,
  alertNormal,
} from "./alert";
import { checkCharOrder, downloadFile } from "./globalApi.svelte";
import { saveImage } from "./storage/files/assetPersistence";
import {
  MobileGUIStack,
  OpenRealmStore,
  PlaygroundStore,
  selectedCharID,
} from "./stores.svelte";
import {
  CHARACTER_READ_KEYS,
  CHAT_READ_KEYS,
  activeCharacterState,
  characterListState,
  clearActiveCharacter,
  getCharacterListItemByIndex,
  refreshActiveCharacter,
  refreshCharacterList,
  selectCharacterById,
  selectChatById,
  selectChatByIndex,
  updateActiveCharacter,
} from "src/ts/storage/sql/activeCharacter.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import {
  persistNewChatMessages,
} from "src/ts/storage/sql/messagePersistence";
import {
  createCharacterFromLegacy,
  loadCharacterSnapshot,
} from "src/ts/plugins/legacyStorageBridge";
import { toLegacyChat } from "src/ts/plugins/legacyObjects";
import { materializeChatNote } from "./authorNote";
import { defaultSdDataFunc } from "./storage/presets/presetDefaults";
import { getCharImage, getCharImagesBatch } from "./characterImage";
import { importCharacter } from "./characterCards";
import { chatTabsStore } from "./chatTabs.svelte";
import { moduleUpdate } from "./process/modules";
import { changeChatTo } from "./globalApi.svelte";
import {
  findCharacterIndexbyId,
  getUserName,
  selectMultipleFile,
  selectSingleFile,
} from "./util";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type {
  Message,
  groupChat,
  loreBook,
} from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type { Chat as LegacyChat } from "@risuai/protocol/domain/legacy/chat.ts";

export { createBlankChar } from "./characterDefaults";
export { getCharImage, getCharImagesBatch } from "./characterImage";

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

export const addingEmotion = writable(false);

/**
 * Adds one or more emotion images to the character at `charId`.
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

interface ImportedChatPayload {
  name?: string;
  note?: string;
  localLore?: loreBook[];
  fmIndex?: number;
  message?: Message[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeImportedMessages(raw: unknown): Message[] {
  if (!Array.isArray(raw)) return [];
  const result: Message[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const role = entry.role === "user" ? "user" : "char";
    const data = typeof entry.data === "string" ? entry.data : "";
    result.push({
      role,
      data,
      saying: typeof entry.saying === "string" ? entry.saying : undefined,
      chatId: typeof entry.chatId === "string" ? entry.chatId : v4(),
      time: typeof entry.time === "number" ? entry.time : undefined,
    });
  }
  return result;
}

/**
 * Imports one or more chats (JSONL, RisuChat JSON, or RisuAllChats JSON)
 * into the currently selected character using SQL storage.
 */
export async function importChat(): Promise<void> {
  const dat = await selectSingleFile(["json", "jsonl", "txt", "html"]);
  if (!dat) return;

  const activeChar = activeCharacterState.character;
  if (!activeChar?.chaId) {
    alertError(language.errors.noData);
    return;
  }

  try {
    const sql = await getSqlStorage();
    const rawText = Buffer.from(dat.data).toString("utf-8");

    if (dat.name.endsWith("jsonl")) {
      const lines = rawText.split("\n").filter((line) => line.trim().length > 0);
      const messages: Message[] = [];
      let isFirst = true;
      for (const line of lines) {
        const parsed: unknown = JSON.parse(line);
        if (isRecord(parsed) && typeof parsed.mes === "string") {
          if (!isFirst) {
            messages.push({
              role: parsed.is_user ? "user" : "char",
              data: formatTavernChat(parsed.mes, activeChar.name),
              chatId: v4(),
            });
          }
        }
        isFirst = false;
      }

      if (messages.length === 0) {
        alertError(language.errors.noData);
        return;
      }

      const created = await sql.chat.create(activeChar.chaId, "Imported Chat");
      await persistNewChatMessages(activeChar.chaId, created.id, messages);
      await refreshActiveCharacter(activeChar.chaId);
      await selectChatById(created.id);
      alertNormal(language.successImport);
      return;
    }

    if (dat.name.endsWith("json")) {
      const parsed: unknown = JSON.parse(rawText);
      if (!isRecord(parsed)) {
        alertError(language.errors.noData);
        return;
      }

      const chatsToImport: ImportedChatPayload[] = [];
      if (parsed.type === "risuAllChats" && Array.isArray(parsed.data)) {
        for (const item of parsed.data) {
          if (isRecord(item)) {
            chatsToImport.push({
              name: typeof item.name === "string" ? item.name : "Imported Chat",
              note: typeof item.note === "string" ? item.note : "",
              localLore: Array.isArray(item.localLore) ? item.localLore : [],
              fmIndex: typeof item.fmIndex === "number" ? item.fmIndex : -1,
              message: normalizeImportedMessages(item.message),
            });
          }
        }
      } else if (parsed.type === "risuChat" && isRecord(parsed.data)) {
        chatsToImport.push({
          name:
            typeof parsed.data.name === "string"
              ? parsed.data.name
              : "Imported Chat",
          note: typeof parsed.data.note === "string" ? parsed.data.note : "",
          localLore: Array.isArray(parsed.data.localLore)
            ? parsed.data.localLore
            : [],
          fmIndex:
            typeof parsed.data.fmIndex === "number" ? parsed.data.fmIndex : -1,
          message: normalizeImportedMessages(parsed.data.message),
        });
      } else if (Array.isArray(parsed.message)) {
        chatsToImport.push({
          name: typeof parsed.name === "string" ? parsed.name : "Imported Chat",
          note: typeof parsed.note === "string" ? parsed.note : "",
          localLore: Array.isArray(parsed.localLore) ? parsed.localLore : [],
          fmIndex: typeof parsed.fmIndex === "number" ? parsed.fmIndex : -1,
          message: normalizeImportedMessages(parsed.message),
        });
      }

      if (chatsToImport.length === 0) {
        alertError(language.errors.noData);
        return;
      }

      let lastChatId: string | null = null;
      for (const chatData of chatsToImport) {
        const created = await sql.chat.create(
          activeChar.chaId,
          chatData.name || "Imported Chat",
        );
        await sql.chat.update(created.id, {
          note: chatData.note ?? "",
          localLore: chatData.localLore ?? [],
          fmIndex: chatData.fmIndex ?? -1,
        });
        await persistNewChatMessages(
          activeChar.chaId,
          created.id,
          chatData.message ?? [],
        );
        lastChatId = created.id;
      }

      await refreshActiveCharacter(activeChar.chaId);
      if (lastChatId) {
        await selectChatById(lastChatId);
      } else {
        changeChatTo(0);
      }
      alertNormal(language.successImport);
      return;
    }

    alertError(language.errors.noData);
  } catch (error) {
    alertError(error instanceof Error ? error : String(error));
  }
}

/**
 * Exports all chats belonging to the active character as a `risuAllChats` JSON file.
 */
export async function exportAllChats(): Promise<void> {
  try {
    const activeChar = activeCharacterState.character;
    if (!activeChar?.chaId) return;

    const sql = await getSqlStorage();
    const refs: Array<{ id: string; position: number }> = [];
    const pageSize = 500;
    for (;;) {
      const batch = await sql.chat.list(activeChar.chaId, {
        offset: refs.length,
        limit: pageSize,
      });
      refs.push(...batch);
      if (batch.length < pageSize) break;
    }

    const allChats: LegacyChat[] = [];
    for (const ref of refs) {
      const fields = await sql.chat.read(ref.id, ...CHAT_READ_KEYS);
      const messages = await sql.message.list(ref.id, { mode: "full" });
      const legacyChat = toLegacyChat(fields, messages);
      allChats.push(await materializeChatNote(legacyChat));
    }

    const date = new Date().toISOString().replace(/[:.]/g, "-");
    const stringl = JSON.stringify({
      type: "risuAllChats",
      ver: 2,
      data: allChats,
      folders: [],
    });
    if (
      !(await downloadFile(
        `${activeChar.name}_all_chats_${date}`.replace(/[<>:"/\\|?*.,]/g, "") +
          ".json",
        stringl,
      ))
    ) {
      throw new Error("Chat export could not be written to disk");
    }
    alertNormal(language.successExport);
  } catch (error) {
    alertError(error instanceof Error ? error : String(error));
  }
}

function formatTavernChat(chat: string, charName: string): string {
  return chat
    .replace(/<([Uu]ser)>|\{\{([Uu]ser)\}\}/g, getUserName())
    .replace(/((\{\{)|<)([Cc]har)(=.+)?((\}\})|>)/g, charName);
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
 * Normalizes lorebook entries to ensure required defaults are present.
 */
export function updateLorebooks(book: loreBook[]): loreBook[] {
  return book.map((entry) => ({
    ...entry,
    key: entry.key ?? "",
    comment: entry.comment ?? "",
    content: entry.content ?? "",
    mode: entry.mode ?? "normal",
    insertorder: entry.insertorder ?? 100,
    alwaysActive: entry.alwaysActive ?? false,
    secondkey: entry.secondkey ?? "",
    selective: entry.selective ?? false,
  }));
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
 * Opens the add-character flow (create scratch, create group, import card, or Realm).
 */
export async function addCharacter(
  arg: {
    reseter?: () => void;
  } = {},
): Promise<void> {
  MobileGUIStack.set(100);
  const reseter = arg.reseter ?? (() => {});
  const r = await alertAddCharacter();
  if (r === "importFromRealm") {
    selectedCharID.set(-1);
    OpenRealmStore.set(true);
    MobileGUIStack.set(0);
    return;
  }
  reseter();
  let newIndex = -1;
  switch (r) {
    case "createfromScratch":
      newIndex = await createNewCharacter();
      break;
    case "createGroup":
      newIndex = await createNewGroup();
      break;
    case "importCharacter":
      await importCharacter();
      await refreshCharacterList();
      newIndex = characterListState.items.length - 1;
      break;
    default:
      MobileGUIStack.set(1);
      return;
  }
  if (newIndex >= 0 && characterListState.items[newIndex]) {
    await changeChar(newIndex);
  }

  MobileGUIStack.set(1);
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

  await selectCharacterById(item.chaId);
  if (arg.chatId) {
    await selectChatById(arg.chatId);
  } else if (arg.chatIndex !== undefined) {
    await selectChatByIndex(arg.chatIndex);
  }

  await characterFormatUpdate(index, { interactionTime: Date.now() });
  moduleUpdate(index);
}

/**
 * Duplicates a chat (including all messages and metadata) in SQL storage.
 */
export async function duplicateChat(
  characterIndex: number,
  chatIndex: number,
  options: { selectNew?: boolean } = {},
): Promise<ChatFields | null> {
  const item = getCharacterListItemByIndex(characterIndex);
  if (!item) return null;

  const sql = await getSqlStorage();
  const chatRefs = await sql.chat.list(item.chaId, {
    offset: chatIndex,
    limit: 1,
  });
  const sourceRef = chatRefs[0];
  if (!sourceRef) return null;

  const [sourceFields, sourceMessages] = await Promise.all([
    sql.chat.read(sourceRef.id, ...CHAT_READ_KEYS),
    sql.message.list(sourceRef.id, { mode: "full" }),
  ]);

  const created = await sql.chat.create(
    item.chaId,
    `${sourceFields.name || "Chat"} (Copy)`,
  );
  await sql.chat.update(created.id, {
    note: sourceFields.note,
    localLore: safeStructuredClone(sourceFields.localLore ?? []),
    sdData: sourceFields.sdData,
    supaMemoryData: sourceFields.supaMemoryData,
    hypaV2Data: sourceFields.hypaV2Data
      ? safeStructuredClone(sourceFields.hypaV2Data)
      : undefined,
    lastMemory: sourceFields.lastMemory,
    suggestMessages: safeStructuredClone(sourceFields.suggestMessages ?? []),
    scriptstate: sourceFields.scriptstate
      ? safeStructuredClone(sourceFields.scriptstate)
      : undefined,
    modules: safeStructuredClone(sourceFields.modules ?? []),
    bindedPersona: sourceFields.bindedPersona,
    fmIndex: sourceFields.fmIndex,
    hypaV3Data: sourceFields.hypaV3Data
      ? safeStructuredClone(sourceFields.hypaV3Data)
      : undefined,
    folderId: sourceFields.folderId,
  });

  const clonedMessages: Message[] = sourceMessages.map((msg) => ({
    ...safeStructuredClone(msg),
    chatId: v4(),
  }));
  await persistNewChatMessages(item.chaId, created.id, clonedMessages);

  if (activeCharacterState.character?.chaId === item.chaId) {
    await refreshActiveCharacter(item.chaId);
    if (options.selectNew) {
      await selectChatById(created.id);
    }
  }

  return await sql.chat.read(created.id, ...CHAT_READ_KEYS);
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
