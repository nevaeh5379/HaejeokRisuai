import { z } from "zod";
import type { ChatTab, ChatTabGroup } from "../chat/chatTabs.svelte";

const OptionalStringSchema = z.string().optional().catch(undefined);

const StringListSchema = z.array(z.string());

const ChatTabSchema = z.strictObject({
  id: z.string().min(1),
  groupId: z.string().min(1),
  characterId: z.string().min(1),
  chatId: z.string().min(1),
  unread: z.boolean(),
  draft: z.string(),
  translatedDraft: z.string(),
  fileInput: StringListSchema,
  characterName: OptionalStringSchema,
  chatName: OptionalStringSchema,
});

const ChatTabListSchema = z.array(ChatTabSchema);

const ChatTabGroupSchema = z.strictObject({
  id: z.string(),
  activeTabId: z.string().nullable(),
});

const ChatTabGroupListSchema = z.array(ChatTabGroupSchema);

/**
 * Converts a parsed chat tab schema result into a `ChatTab`, omitting absent
 * optional name fields.
 * 파싱된 채팅 탭 스키마 결과를 `ChatTab`으로 변환하며 없는 선택적 이름 필드는
 * 생략함.
 */
function toChatTab(parsed: z.infer<typeof ChatTabSchema>): ChatTab {
  const tab: ChatTab = {
    id: parsed.id,
    groupId: parsed.groupId,
    characterId: parsed.characterId,
    chatId: parsed.chatId,
    unread: parsed.unread,
    draft: parsed.draft,
    translatedDraft: parsed.translatedDraft,
    fileInput: parsed.fileInput,
  };
  if (parsed.characterName !== undefined) {
    tab.characterName = parsed.characterName;
  }
  if (parsed.chatName !== undefined) tab.chatName = parsed.chatName;
  return tab;
}

/**
 * Reads a required non-empty string field from a runtime object.
 * 런타임 객체에서 필수인 비어있지 않은 문자열 필드를 읽음.
 */
export function requiredText(source: object, key: string): string | null {
  for (const [entryKey, value] of Object.entries(source)) {
    if (entryKey === key) {
      return typeof value === "string" && value.length > 0 ? value : null;
    }
  }
  return null;
}

/**
 * Parses an unknown value into a list of strings, rejecting invalid items.
 * 알 수 없는 값을 문자열 목록으로 파싱하고, 잘못된 항목이 있으면 거부함.
 */
export function parseStringList(value: unknown): string[] | null {
  const parsed = StringListSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Parses an unknown value into a ChatTab, rejecting invalid shapes.
 * 알 수 없는 값을 ChatTab으로 파싱하고, 잘못된 형태는 거부함.
 */
export function parseChatTab(value: unknown): ChatTab | null {
  const parsed = ChatTabSchema.safeParse(value);
  return parsed.success ? toChatTab(parsed.data) : null;
}

/**
 * Parses an array of stored values into ChatTab instances.
 * 저장된 값의 배열을 ChatTab 인스턴스 배열로 파싱함.
 */
export function parseChatTabList(value: unknown): ChatTab[] | null {
  const parsed = ChatTabListSchema.safeParse(value);
  return parsed.success ? parsed.data.map(toChatTab) : null;
}

/**
 * Parses an array of stored values into ChatTabGroup instances.
 * 저장된 값의 배열을 ChatTabGroup 인스턴스 배열로 파싱함.
 */
export function parseChatTabGroupList(value: unknown): ChatTabGroup[] | null {
  const parsed = ChatTabGroupListSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
