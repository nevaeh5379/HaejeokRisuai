import DOMPurify from "dompurify";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { loadCharacterSnapshot } from "../plugins/legacyStorageBridge";
import { get } from "svelte/store";
import { SvelteMap, SvelteSet } from "svelte/reactivity";
import { selectedCharID } from "src/ts/core/stores.svelte";
import type { groupChat, Message } from "@risuai/protocol/domain/database.ts";
import type { character, groupChat as LegacyGroupChat } from "@risuai/protocol/domain/legacy/character.ts";
import type { Message as LegacyMessage } from "@risuai/protocol/domain/legacy/chat.ts";
import { ParseMarkdown } from "src/ts/parser/parser.svelte";
import { getFileSrc } from "src/ts/core/globalApi.svelte";
import { getUserName, getUserIcon } from "src/ts/util/util";
import {
  findCharacterbyId,
  getCharacterListItemByIndex,
} from "src/ts/character/lookup";
import type {
  CharInfo,
  LogExportData,
  LogMessageData,
  MessageRangeOptions,
} from "./types";

/**
 * Native chat data collection for the Log Exporter.
 *
 * Replaces the plugin's host-DOM snapshot approach: chat messages are read
 * directly from RisuAI stores and rendered through the same ParseMarkdown
 * pipeline used by the chat screen, so custom scripts, assets and regex
 * formats all resolve identically to what the user sees.
 */

type LogCharacter = character | LegacyGroupChat;

function toParserCharacter(char: LogCharacter): character | groupChat {
  if (char.type === "group") {
    return { ...char, chats: [] };
  }
  return char;
}

/** Resolves the display name of a message's author. */
async function resolveSpeakerName(
  msg: Message,
  char: LogCharacter,
): Promise<string> {
  if (msg.role === "user") return msg.name || getUserName();

  if (msg.saying) {
    try {
      return (await findCharacterbyId(msg.saying)).name || char.name;
    } catch {
      return char.name;
    }
  }

  return char.name;
}

async function resolveAvatar(url: string | undefined): Promise<string> {
  if (!url) return "";
  try {
    return await getFileSrc(url);
  } catch {
    return url;
  }
}

function getFirstMessageText(
  char: LogCharacter,
  chat: { fmIndex?: number },
): string {
  if (char.type === "group") return "";
  const fmIndex = chat.fmIndex ?? -1;
  if (fmIndex === -1) return char.firstMessage;
  if (fmIndex >= 0 && fmIndex < char.alternateGreetings.length) {
    return char.alternateGreetings[fmIndex];
  }
  return char.firstMessage;
}

function isBlankMessage(text: string): boolean {
  const trimmed = text.trim();
  return trimmed === "" || trimmed === "{{none}}" || trimmed === "{{blank}}";
}

export interface CollectLogDataOptions extends MessageRangeOptions {
  /** Character index (defaults to the currently selected one) */
  characterIndex?: number;
  /** Chat index inside the character (defaults to the active page) */
  chatIndex?: number;
  /** Abort signal support via a cancelled flag holder */
  isCancelled?: { value: boolean };
}

interface RawItem {
  msg: Message;
  isFirstMessage: boolean;
  chatIndex: number;
}

interface ChatContext {
  char: LogCharacter;
  chatPage: number;
  chat: { id?: string; message?: LegacyMessage[]; name?: string; fmIndex?: number };
  charAvatarUrl: string;
  userIconUrl: string;
  avatarCache: Map<string, string>;
}

/** Resolves the chat page index (options override, then active selection). */
function resolveChatPage(
  char: LogCharacter,
  chaId: string,
  options: CollectLogDataOptions,
): number {
  if (options.chatIndex !== undefined) return options.chatIndex;
  if (chaId === activeSelection.chaId && activeSelection.chatId) {
    const activeIndex = char.chats.findIndex(
      (c) => c.id === activeSelection.chatId,
    );
    return activeIndex >= 0 ? activeIndex : 0;
  }
  return 0;
}

/**
 * Converts a legacy chat message snapshot into a domain {@link Message}.
 * 레거시 채팅 메시지 스냅샷을 도메인 {@link Message}로 변환함.
 *
 * @param msg - Legacy message from a character snapshot. 캐릭터 스냅샷의 레거시 메시지.
 * @param index - Zero-based index within the chat. 채팅 내 0 기반 인덱스.
 * @returns Domain message with required status fields normalized. 필수 상태 필드가 정규화된 도메인 메시지.
 */
function toDomainMessage(msg: LegacyMessage, index: number): Message {
  return {
    id: msg.chatId ?? `log-msg-${index}`,
    role: msg.role,
    data: msg.data,
    saying: msg.saying,
    time: msg.time,
    generationInfo: msg.generationInfo,
    promptInfo: msg.promptInfo,
    name: msg.name,
    otherUser: msg.otherUser ?? false,
    disabled: msg.disabled ?? false,
    isComment: msg.isComment ?? false,
  };
}

function buildRawItems(
  char: LogCharacter,
  chat: { message?: LegacyMessage[]; fmIndex?: number },
): RawItem[] {
  const firstMessageText = getFirstMessageText(char, chat);
  const hasFirstMessage =
    char.type !== "group" && !isBlankMessage(firstMessageText);
  const items: RawItem[] = [];
  if (hasFirstMessage) {
    items.push({
      msg: {
        id: "first-message",
        role: "char",
        data: firstMessageText,
        name: char.name,
        otherUser: false,
        disabled: false,
        isComment: false,
      },
      isFirstMessage: true,
      chatIndex: -1,
    });
  }
  const chatMessages = chat.message ?? [];
  for (let i = 0; i < chatMessages.length; i++) {
    items.push({
      msg: toDomainMessage(chatMessages[i], i),
      isFirstMessage: false,
      chatIndex: i,
    });
  }
  return items;
}

function selectSingleMessage(
  allRawItems: RawItem[],
  singleMessage: number,
): RawItem[] {
  if (singleMessage === -1) {
    return allRawItems.filter((item) => item.isFirstMessage);
  }
  const matched = allRawItems.filter(
    (item) => !item.isFirstMessage && item.chatIndex === singleMessage,
  );
  if (matched.length > 0) return matched;
  if (singleMessage >= 0 && singleMessage < allRawItems.length) {
    return [allRawItems[singleMessage]];
  }
  return [];
}

function passesStart(item: RawItem, startIndex: number): boolean {
  if (startIndex === -1) return true;
  if (item.isFirstMessage) return false;
  return item.chatIndex >= startIndex;
}

function passesEnd(item: RawItem, endIndex: number): boolean {
  if (endIndex === -1) return item.isFirstMessage;
  return item.isFirstMessage || item.chatIndex <= endIndex;
}

function selectRangedItems(
  allRawItems: RawItem[],
  options: CollectLogDataOptions,
): RawItem[] {
  const startIndex = options.startIndex ?? -1;
  const endIndex = options.endIndex;
  return allRawItems.filter((item) => {
    if (!passesStart(item, startIndex)) return false;
    if (endIndex !== undefined && !passesEnd(item, endIndex)) return false;
    return true;
  });
}

function selectRawItems(
  allRawItems: RawItem[],
  options: CollectLogDataOptions,
): RawItem[] {
  if (options.singleMessage !== undefined) {
    return selectSingleMessage(allRawItems, options.singleMessage);
  }
  if (
    options.startIndex === undefined &&
    options.endIndex === undefined
  ) {
    return allRawItems;
  }
  return selectRangedItems(allRawItems, options);
}

async function resolveAvatarForMessage(
  msg: Message,
  ctx: ChatContext,
): Promise<string> {
  if (msg.role === "user") return ctx.userIconUrl;
  const sayingId = msg.saying;
  if (sayingId) {
    const cached = ctx.avatarCache.get(sayingId);
    if (cached !== undefined) return cached;
    const said = await findCharacterbyId(sayingId);
    const url = await resolveAvatar(said.image);
    ctx.avatarCache.set(sayingId, url);
    return url;
  }
  if (ctx.char.type === "group") return resolveAvatar(ctx.char.image);
  return ctx.charAvatarUrl;
}

interface ParseConditions {
  firstmsg: boolean;
  chatRole: Message["role"];
}

async function renderMessageHtml(
  msg: Message,
  char: LogCharacter,
  chatID: number,
  cbsConditions: ParseConditions,
): Promise<string> {
  try {
    return await ParseMarkdown(
      msg.data,
      toParserCharacter(char),
      "notrim",
      chatID,
      cbsConditions,
    );
  } catch (e) {
    console.error("[logexporter] ParseMarkdown failed:", e);
    return `<p>${escapeHtml(msg.data)}</p>`;
  }
}

async function buildLogMessage(
  item: RawItem,
  ctx: ChatContext,
): Promise<LogMessageData> {
  const { char, chatPage, chat } = ctx;
  const msg = item.msg;
  const isFm = item.isFirstMessage;
  const chatID = isFm ? -1 : item.chatIndex;
  const cbsConditions: ParseConditions = {
    firstmsg: isFm,
    chatRole: msg.role,
  };

  const name = await resolveSpeakerName(msg, char);
  const avatarUrl = await resolveAvatarForMessage(msg, ctx);

  // Render through the native parser pipeline ('notrim' keeps full HTML)
  const html = await renderMessageHtml(msg, char, chatID, cbsConditions);

  return {
    key: isFm
      ? `${chat.id ?? chatPage}-fm`
      : `${chat.id ?? chatPage}-${item.chatIndex}`,
    role: msg.role,
    name,
    html,
    text: htmlToText(html),
    time: msg.time,
    isUser: msg.role === "user",
    avatarUrl,
    rawMessage: msg,
  };
}

interface SnapshotLoad {
  char: LogCharacter;
  chaId: string;
}

/** Loads the detached character snapshot for the given index. */
async function loadSnapshot(charIndex: number): Promise<SnapshotLoad> {
  const item = await getCharacterListItemByIndex(charIndex);
  if (!item) throw new Error("No character selected");
  const char = await loadCharacterSnapshot(item.chaId);
  if (!char) throw new Error("No character selected");
  return { char, chaId: item.chaId };
}

/** Reads one chat entry without narrowing away its possible absence. */
function pickChat(
  char: LogCharacter,
  chatPage: number,
): ChatContext["chat"] | undefined {
  return char.chats[chatPage];
}

/**
 * Loads and renders the current (or specified) chat into export-ready data.
 */
export async function collectLogData(
  options: CollectLogDataOptions = {},
): Promise<LogExportData> {
  const cancelled = options.isCancelled;

  const selId = options.characterIndex ?? get(selectedCharID);
  // Hydrate a detached snapshot; exporting must never switch the active
  // selection. The snapshot carries every chat with full messages.
  const { char, chaId } = await loadSnapshot(selId);
  if (cancelled?.value) throw new Error("cancelled");

  const chatPage = resolveChatPage(char, chaId, options);
  const chat = pickChat(char, chatPage);
  if (!chat) throw new Error("No chat available");

  const charAvatarUrl = await resolveAvatar(char.image);
  const userIconUrl = await resolveAvatar(await getUserIcon());

  const allRawItems = buildRawItems(char, chat);
  const rawItems = selectRawItems(allRawItems, options);

  const participants = new SvelteSet<string>();
  const ctx: ChatContext = {
    char,
    chatPage,
    chat,
    charAvatarUrl,
    userIconUrl,
    avatarCache: new SvelteMap<string, string>(),
  };

  const messages: LogMessageData[] = [];
  for (let i = 0; i < rawItems.length; i++) {
    if (cancelled?.value) throw new Error("cancelled");
    const message = await buildLogMessage(rawItems[i], ctx);
    participants.add(message.name);
    messages.push(message);
  }

  const chatName = chat.name || `Chat ${chatPage}`;
  const charInfo: CharInfo = {
    name: char.name,
    chatName,
    avatarUrl: charAvatarUrl,
  };

  return {
    charInfo,
    messages,
    participants,
    characterId: char.chaId,
    character: toParserCharacter(char),
  };
}

/**
 * Strips tags from parsed HTML for plain-text exports.
 * 일반 텍스트 내보내기를 위해 파싱된 HTML에서 태그를 제거함.
 */
export function htmlToText(html: string): string {
  try {
    const sanitized = DOMPurify.sanitize(html);
    const doc = new DOMParser().parseFromString(sanitized, "text/html");
    doc.body.querySelectorAll("button").forEach((b) => b.remove());
    return doc.body.textContent.trim();
  } catch {
    return stripTagsManually(html);
  }
}

interface TagScanState {
  insideTag: boolean;
  quote: '"' | "'" | null;
}

/** Advances the manual tag scanner by one character. */
function scanTagChar(char: string, quote: '"' | "'" | null): TagScanState {
  if (quote !== null) {
    if (char === quote) return { insideTag: true, quote: null };
    return { insideTag: true, quote };
  }
  if (char === ">") return { insideTag: false, quote: null };
  if (char === '"' || char === "'") return { insideTag: true, quote: char };
  return { insideTag: true, quote: null };
}

/** Fallback tag stripper used when DOM parsing is unavailable. */
function stripTagsManually(html: string): string {
  let text = "";
  let insideTag = false;
  let quote: '"' | "'" | null = null;
  for (const char of html) {
    if (insideTag) {
      const next = scanTagChar(char, quote);
      insideTag = next.insideTag;
      quote = next.quote;
      continue;
    }
    if (char === "<") {
      insideTag = true;
      continue;
    }
    text += char;
  }
  return text.trim();
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}