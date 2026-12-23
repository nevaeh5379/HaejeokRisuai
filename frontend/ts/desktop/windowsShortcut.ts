import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import * as m from "src/paraglide/messages";
import { alertError, alertNormal } from "../gui/alert";
import { getCharImage } from "../character/image";
import { openChatTargetInTab } from "../chat/chatTabs.svelte";
import { isTauri, isTauriWindows } from "../core/platform";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import {
  MobileGUIStack,
  PlaygroundStore,
  botMakerMode,
  settingsOpen,
} from "../core/stores.svelte";

export interface ChatShortcutTarget {
  characterId: string;
  chatId: string;
}

const ICO_SIZES = [16, 32, 48, 64, 256] as const;

/** Returns the first item of a list, or undefined when empty. */
function firstOrNull<T>(items: T[]): T | undefined {
  return items.length > 0 ? items[0] : undefined;
}

function drawRoundedCenterCrop(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  size: number,
): void {
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  const side = Math.min(srcW, srcH);
  const sx = Math.max(0, (srcW - side) / 2);
  const sy = Math.max(0, (srcH - side) / 2);
  const radius = Math.max(2, Math.round(size * 0.18));

  ctx.clearRect(0, 0, size, size);
  ctx.save();
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(0, 0, size, size, radius);
  } else ctx.rect(0, 0, size, size);

  ctx.clip();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
  ctx.restore();
}

async function canvasToPngArrayBuffer(
  canvas: HTMLCanvasElement,
): Promise<ArrayBuffer | null> {
  if (typeof canvas.toBlob !== "function") return null;
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), "image/png"),
  );
  if (!blob) return null;
  return await blob.arrayBuffer();
}

/** Loads the avatar image element for the given source URL. */
function loadAvatarImage(src: string): Promise<HTMLImageElement> {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const element = new Image();
    element.crossOrigin = "anonymous";
    element.decoding = "async";
    element.onload = () => resolve(element);
    element.onerror = () =>
      reject(new Error("Failed to load character avatar"));
    element.src = src;
  });
}

/** Rasterizes every ICO size and encodes the result with icojs. */
async function encodeIcoFromSizes(
  img: HTMLImageElement,
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
): Promise<Uint8Array | null> {
  const imageBuffers: Array<{ buffer: ArrayBuffer }> = [];

  for (const size of ICO_SIZES) {
    canvas.width = size;
    canvas.height = size;
    drawRoundedCenterCrop(ctx, img, size);
    const pngBuffer = await canvasToPngArrayBuffer(canvas);
    if (pngBuffer) imageBuffers.push({ buffer: pngBuffer });
  }

  if (imageBuffers.length === 0) return null;

  const { encodeIco } = await import("icojs");
  const icoArrayBuffer = await encodeIco(imageBuffers);
  return new Uint8Array(icoArrayBuffer);
}

async function buildCharacterIcoBytes(
  imageLoc: string | undefined,
): Promise<Uint8Array | null> {
  if (
    !imageLoc ||
    typeof document === "undefined" ||
    typeof Image === "undefined"
  ) {
    return null;
  }

  try {
    const src = await getCharImage(imageLoc, "plain");
    if (!src || src === "/none.webp") return null;

    const img = await loadAvatarImage(src);

    if (!img.naturalWidth || !img.naturalHeight) return null;

    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;

    try {
      return await encodeIcoFromSizes(img, canvas, ctx);
    } finally {
      // Release canvas backing store immediately to keep memory footprint minimal.
      canvas.width = 0;
      canvas.height = 0;
    }
  } catch (error) {
    console.warn(
      "[WindowsShortcut] Failed to build custom character icon:",
      error,
    );
    return null;
  }
}

interface ShortcutChatInfo {
  chatId: string | null;
  chatName: string;
}

/** Resolves the target chat, preferring the active selection when it matches. */
async function resolveShortcutChat(
  sql: ISqlStorage,
  chaId: string,
  chatIndex: number,
): Promise<ShortcutChatInfo | null> {
  const activeChatId = activeSelection.chatId;
  if (chaId === activeSelection.chaId && activeChatId) {
    try {
      const activeChat = await sql.chat.read(
        activeChatId,
        "name",
        "position",
      );
      if (activeChat.position === chatIndex) {
        return { chatId: activeChatId, chatName: activeChat.name || "Chat" };
      }
    } catch {
      // fall through to the list lookup below
    }
  }
  try {
    const chats = await sql.chat.list(chaId, {
      offset: chatIndex,
      limit: 1,
    });
    const chat = firstOrNull(chats);
    if (!chat) return null;
    return { chatId: chat.id, chatName: chat.name || "Chat" };
  } catch {
    return null;
  }
}

export async function createWindowsChatShortcut(
  characterIndex: number,
  chatIndex: number,
): Promise<boolean> {
  if (!isTauriWindows) return false;

  const sql = await getSqlStorage();
  const characters = await sql.character.list({
    offset: characterIndex,
    limit: 1,
  });
  const character = firstOrNull(characters);
  if (!character) {
    void alertError("Chat shortcut target is not ready.");
    return false;
  }

  const chat = await resolveShortcutChat(sql, character.chaId, chatIndex);
  if (!chat || !chat.chatId) {
    void alertError("Chat shortcut target is not ready.");
    return false;
  }

  try {
    const icoBytes = await buildCharacterIcoBytes(character.image ?? undefined);
    await invoke<string>("create_windows_chat_shortcut", {
      characterId: character.chaId,
      chatId: chat.chatId,
      botName: character.name || "Character",
      chatName: chat.chatName,
      iconIcoBytes: icoBytes ? Array.from(icoBytes) : null,
    });
    alertNormal(m.desktopShortcutCreated());
    return true;
  } catch (error) {
    void alertError(String(error));
    return false;
  }
}

export async function openChatFromShortcutTarget(
  target: ChatShortcutTarget | null | undefined,
): Promise<boolean> {
  const characterId = target?.characterId;
  const chatId = target?.chatId;
  if (!characterId || !chatId) return false;

  try {
    const sql = await getSqlStorage();
    await sql.character.read(characterId, "name");
  } catch {
    return false;
  }

  settingsOpen.set(false);
  PlaygroundStore.set(0);
  botMakerMode.set(false);
  MobileGUIStack.set(1);

  const opened = await openChatTargetInTab(characterId, chatId);
  if (opened && isTauri) {
    const { publishCurrentTauriChatWorkspaceState } =
      await import("./tauriChatWindows");
    await publishCurrentTauriChatWorkspaceState();
  }
  return opened;
}

let shortcutListenerInitialized = false;

export async function initializeWindowsChatShortcutRuntime(): Promise<void> {
  if (!isTauri) return;

  if (!shortcutListenerInitialized) {
    shortcutListenerInitialized = true;
    await listen<ChatShortcutTarget>("tauri-open-chat", (event) => {
      void (async () => {
        void invoke("take_pending_chat_shortcut").catch(() => undefined);
        await openChatFromShortcutTarget(event.payload);
      })();
    });
  }

  try {
    const pendingTarget = await invoke<ChatShortcutTarget | null>(
      "take_pending_chat_shortcut",
    );
    if (pendingTarget) await openChatFromShortcutTarget(pendingTarget);
  } catch (error) {
    console.warn(
      "[WindowsShortcut] Failed to check pending chat shortcut:",
      error,
    );
  }
}
