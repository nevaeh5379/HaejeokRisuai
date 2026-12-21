import { objectProperty } from "@risuai/protocol/objectProperty.ts";
import type { ChatTab, ChatTabGroup } from "../chat/chatTabs.svelte";

/**
 * Reads a required non-empty string field from a runtime object.
 * 런타임 객체에서 필수인 비어있지 않은 문자열 필드를 읽습니다.
 */
export function requiredText(source: object, key: string): string | null {
  const value = objectProperty(source, key);
  if (typeof value !== "string" || value.length === 0) return null;
  return value;
}

/**
 * Parses an unknown value into a list of strings, rejecting invalid items.
 * 알 수 없는 값을 문자열 목록으로 파싱하며, 잘못된 항목이 있으면 거부합니다.
 */
export function parseStringList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return null;
    result.push(item);
  }
  return result;
}

/**
 * Parses the eight required ChatTab fields from a runtime object.
 * 런타임 객체에서 ChatTab의 필수 8개 필드를 파싱합니다.
 */
function parseChatTabFields(value: object): ChatTab | null {
  const id = requiredText(value, "id");
  const groupId = requiredText(value, "groupId");
  const characterId = requiredText(value, "characterId");
  const chatId = requiredText(value, "chatId");
  const unread = objectProperty(value, "unread");
  const draft = objectProperty(value, "draft");
  const translatedDraft = objectProperty(value, "translatedDraft");
  const fileInput = parseStringList(objectProperty(value, "fileInput"));
  if (!id || !groupId || !characterId || !chatId) return null;
  if (!fileInput) return null;
  if (typeof unread !== "boolean") return null;
  if (typeof draft !== "string" || typeof translatedDraft !== "string") {
    return null;
  }
  return {
    id,
    groupId,
    characterId,
    chatId,
    unread,
    draft,
    translatedDraft,
    fileInput,
  };
}

/**
 * Parses an unknown value into a ChatTab, rejecting invalid shapes.
 * 알 수 없는 값을 ChatTab으로 파싱하며, 잘못된 형태는 거부합니다.
 */
export function parseChatTab(value: unknown): ChatTab | null {
  if (!value || typeof value !== "object") return null;
  const tab = parseChatTabFields(value);
  if (!tab) return null;
  const characterName = objectProperty(value, "characterName");
  if (typeof characterName === "string") tab.characterName = characterName;
  const chatName = objectProperty(value, "chatName");
  if (typeof chatName === "string") tab.chatName = chatName;
  return tab;
}

/**
 * Parses an array of stored values into ChatTab instances.
 * 저장된 값의 배열을 ChatTab 인스턴스 배열로 파싱합니다.
 */
export function parseChatTabList(value: unknown): ChatTab[] | null {
  if (!Array.isArray(value)) return null;
  const tabs: ChatTab[] = [];
  for (const item of value) {
    const tab = parseChatTab(item);
    if (!tab) return null;
    tabs.push(tab);
  }
  return tabs;
}

/**
 * Parses an array of stored values into ChatTabGroup instances.
 * 저장된 값의 배열을 ChatTabGroup 인스턴스 배열로 파싱합니다.
 */
export function parseChatTabGroupList(value: unknown): ChatTabGroup[] | null {
  if (!Array.isArray(value)) return null;
  const groups: ChatTabGroup[] = [];
  for (const item of value) {
    const source: unknown = item;
    if (!source || typeof source !== "object") return null;
    const id = objectProperty(source, "id");
    const activeTabId = objectProperty(source, "activeTabId");
    if (typeof id !== "string") return null;
    if (typeof activeTabId !== "string" && activeTabId !== null) return null;
    groups.push({ id, activeTabId });
  }
  return groups;
}
