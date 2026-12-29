import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { preLoadChat } from "../../ts/process/coldstorage/coldstorage.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import {
  deleteChatMessage,
  deleteChatMessages,
  loadChatMessages,
} from "src/ts/storage/sql/messagePersistence";
import {
  CHARACTER_KEYS,
  type CharacterFields,
} from "@risuai/protocol/domain/character.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { Message } from "@risuai/protocol/domain/database.ts";
import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
import { v4 } from "uuid";
import * as m from "src/paraglide/messages";
import { alertConfirm, alertInput } from "../../ts/gui/alert";
import { getUserName } from "src/ts/util/util";

/** Settings keys read by the chat message component. */
/** 채팅 메시지 컴포넌트가 읽는 설정 키. */
export const CHAT_SETTINGS_KEYS = [
  "askRemoval",
  "instantRemove",
  "translatorType",
  "translateBeforeHTMLFormatting",
  "legacyTranslation",
  "chatLimitSize",
  "requestInfoInsideChat",
  "clickToEdit",
  "zoomsize",
  "lineHeight",
  "enableBlockPartialEdit",
  "enableDragPartialEdit",
  "useChatCopy",
  "translator",
  "swipe",
  "showFirstMessagePages",
  "enableBookmark",
  "iconsize",
  "memoryLimitThickness",
  "theme",
  "guiHTML",
  "roundIcons",
  "streamingDisplayOptimizationMode",
  "customModels",
] as const;

const EMPTY_CUSTOM_MODELS: SettingFields["customModels"] = [];

/** Default values for settings not yet hydrated from SQL storage. */
/** 아직 SQL 저장소에서 불러오지 않은 설정의 기본값. */
export const CHAT_SETTINGS_DEFAULTS = {
  askRemoval: true,
  instantRemove: false,
  translatorType: "none",
  translateBeforeHTMLFormatting: false,
  legacyTranslation: false,
  chatLimitSize: 1,
  clickToEdit: false,
  zoomsize: 100,
  lineHeight: 1.25,
  enableBlockPartialEdit: false,
  enableDragPartialEdit: false,
  useChatCopy: false,
  translator: "",
  swipe: false,
  showFirstMessagePages: false,
  iconsize: 100,
  theme: "default",
  guiHTML: "",
  roundIcons: false,
  customModels: EMPTY_CUSTOM_MODELS,
};

/** Union of setting keys required by the chat message component. */
/** 채팅 메시지 컴포넌트에 필요한 설정 키의 유니온. */
export type ChatSettingKey = (typeof CHAT_SETTINGS_KEYS)[number];

/**
 * Merges persisted chat settings with component defaults.
 * 저장된 채팅 설정을 컴포넌트 기본값과 병합함.
 *
 * @param data - Persisted partial settings. 저장된 부분 설정.
 * @returns Complete settings object with defaults applied. 기본값이 적용된 완전한 설정 객체.
 */
export function mergeChatSettings(
  data?: Partial<Pick<SettingFields, ChatSettingKey>>,
) {
  return {
    ...CHAT_SETTINGS_DEFAULTS,
    ...(data ?? {}),
  };
}

/** Concrete settings shape consumed by chat message components. */
/** 채팅 메시지 컴포넌트가 사용하는 구체적인 설정 형태. */
export type ChatAppSettings = ReturnType<typeof mergeChatSettings>;

/** Settings keys read by chat message body components. */
/** 채팅 메시지 본문 컴포넌트가 읽는 설정 키. */
export const CHAT_BODY_SETTINGS_KEYS = [
  "autoTranslate",
  "autoTranslateCachedOnly",
  "translatorType",
  "translateBeforeHTMLFormatting",
  "legacyTranslation",
  "showTranslationLoading",
  "newImageHandlingBeta",
  "illustration",
  "hideAllImages",
] as const;

/** Default values for chat body settings not yet hydrated from SQL storage. */
/** 아직 SQL 저장소에서 불러오지 않은 채팅 본문 설정의 기본값. */
export const CHAT_BODY_SETTINGS_DEFAULTS = {
  autoTranslate: false,
  autoTranslateCachedOnly: false,
  translatorType: "none",
  translateBeforeHTMLFormatting: false,
  legacyTranslation: false,
  showTranslationLoading: false,
  newImageHandlingBeta: false,
};

/** Union of setting keys required by chat message body components. */
/** 채팅 메시지 본문 컴포넌트에 필요한 설정 키의 유니온. */
export type ChatBodySettingKey = (typeof CHAT_BODY_SETTINGS_KEYS)[number];

/**
 * Merges persisted chat body settings with component defaults.
 * 저장된 채팅 본문 설정을 컴포넌트 기본값과 병합함.
 *
 * @param data - Persisted partial chat body settings. 저장된 부분 채팅 본문 설정.
 * @returns Complete chat body settings object with defaults applied. 기본값이 적용된 완전한 채팅 본문 설정 객체.
 */
export function mergeChatBodySettings(
  data?: Partial<Pick<SettingFields, ChatBodySettingKey>>,
) {
  return {
    ...CHAT_BODY_SETTINGS_DEFAULTS,
    ...(data ?? {}),
  };
}

/** Concrete settings shape consumed by chat message body components. */
/** 채팅 메시지 본문 컴포넌트가 사용하는 구체적인 설정 형태. */
export type ChatBodyAppSettings = ReturnType<typeof mergeChatBodySettings>;

/** Character fields required to render one message avatar. */
/** 메시지 아바타를 렌더링하는 데 필요한 캐릭터 필드. */
export const CHARACTER_RENDER_KEYS = [
  "type",
  "image",
  "ttsMode",
  "name",
] as const;

/** Chat fields required to render message bookmarks. */
/** 메시지 북마크를 렌더링하는 데 필요한 채팅 필드. */
export const CHAT_RENDER_KEYS = ["id", "bookmarks"] as const;

/** Full chat projection used by message actions. */
/** 메시지 작업에서 사용하는 전체 채팅 필드 목록. */
export const CHAT_READ_KEYS: [keyof ChatFields, ...(keyof ChatFields)[]] = [
  "id",
  "characterId",
  "position",
  "lastDate",
  "activeBranchId",
  "note",
  "globalAuthorNoteId",
  "name",
  "localLore",
  "sdData",
  "supaMemoryData",
  "hypaV2Data",
  "lastMemory",
  "suggestMessages",
  "isStreaming",
  "activeStreamingDisplayOptimizationMode",
  "scriptstate",
  "modules",
  "bindedPersona",
  "fmIndex",
  "hypaV3Data",
  "folderId",
  "bookmarks",
  "useLocallySetGlobalVariables",
  "GLGlobalVariables",
  "onboardingDone",
  "btwSessions",
  "activeBtwSessionId",
];

export const ALL_CHARACTER_READ_KEYS: [keyof CharacterFields, ...(keyof CharacterFields)[]] = [
  "type",
  ...CHARACTER_KEYS,
];

/**
 * Checks whether a character-like runtime value represents a group chat.
 * 캐릭터처럼 보이는 런타임 값이 그룹 채팅인지 확인함.
 *
 * @param value - Character-like value to inspect. 검사할 캐릭터 유사 값.
 * @returns True when the runtime type is `group`. 런타임 타입이 `group`이면 true.
 */
export function isGroupCharacterLike(
  value: { readonly type?: unknown } | null | undefined,
): boolean {
  return value?.type === "group";
}

/**
 * Loads the full active-branch message history for the active chat.
 * 활성 채팅의 전체 활성 브랜치 메시지 이력을 불러옴.
 *
 * @returns Ordered full message list, or an empty array when no chat is active. 전체 메시지 목록이며, 활성 채팅이 없으면 빈 배열.
 */
export async function loadFullMessages(): Promise<Message[]> {
  const chatId = activeSelection.chatId;
  if (!chatId) return [];
  await preLoadChat({ full: true });
  const sql = await getSqlStorage();
  return loadChatMessages(sql, chatId);
}

/**
 * Reads all persisted fields for the active chat.
 * 활성 채팅의 모든 영속 필드를 읽음.
 *
 * @returns Full chat fields, or null when no chat is active. 전체 채팅 필드이며, 활성 채팅이 없으면 null.
 */
export async function loadFullChat(): Promise<ChatFields | null> {
  const chatId = activeSelection.chatId;
  if (!chatId) return null;
  const sql = await getSqlStorage();
  return sql.chat.read(chatId, ...CHAT_READ_KEYS);
}

/**
 * Reads all fields for the active character.
 * 활성 캐릭터의 모든 필드를 읽음.
 *
 * @returns Full character fields, or null when no character is active. 전체 캐릭터 필드이며, 활성 캐릭터가 없으면 null.
 */
export async function loadFullCharacter(): Promise<CharacterFields | null> {
  const chaId = activeSelection.chaId;
  if (!chaId) return null;
  const sql = await getSqlStorage();
  return sql.character.read(chaId, ...ALL_CHARACTER_READ_KEYS);
}

/**
 * Collects non-empty persistent message identifiers in order.
 * 순서대로 비어 있지 않은 영속 메시지 식별자를 수집함.
 *
 * @param messages - Messages to inspect. 검사할 메시지 목록.
 * @returns Persistent message identifiers. 영속 메시지 식별자 목록.
 */
export function collectMessageIds(messages: readonly Message[]): string[] {
  const ids: string[] = [];
  for (const message of messages) {
    if (message.chatId) {
      ids.push(message.chatId);
    }
  }
  return ids;
}

/**
 * Deletes one message when it has a persistent identifier.
 * 영속 식별자가 있는 메시지 하나를 삭제함.
 *
 * @param chatId - Owning chat identifier. 소유 채팅 식별자.
 * @param message - Message to delete. 삭제할 메시지.
 */
async function deleteSingleMessage(
  chatId: string,
  message: Message | undefined,
): Promise<void> {
  if (message?.chatId) {
    await deleteChatMessage(chatId, message.chatId);
  }
}

/**
 * Deletes the selected message and every message after it.
 * 선택한 메시지와 그 이후의 모든 메시지를 삭제함.
 *
 * @param chatId - Owning chat identifier. 소유 채팅 식별자.
 * @param messages - Full message list. 전체 메시지 목록.
 * @param targetIndex - First index to delete. 삭제를 시작할 인덱스.
 */
async function deleteMessagesFromIndex(
  chatId: string,
  messages: readonly Message[],
  targetIndex: number,
): Promise<void> {
  const deletedIds = collectMessageIds(messages.slice(targetIndex));
  if (deletedIds.length > 0) {
    await deleteChatMessages(chatId, deletedIds);
  }
}

/**
 * Removes one message or a suffix of messages after user confirmation.
 * 사용자 확인 후 메시지 하나 또는 이후 메시지 전체를 제거함.
 *
 * @param targetIndex - Message index being removed. 제거할 메시지 인덱스.
 * @param shiftKey - Whether shift-range deletion was requested. Shift 범위 삭제 요청 여부.
 * @param recursiveDelete - Whether long-press recursive deletion was requested. 길게 누르기 연속 삭제 요청 여부.
 * @param settings - Chat settings controlling confirmation. 확인 동작을 제어하는 채팅 설정.
 */
export async function removeMessageAt(
  targetIndex: number,
  shiftKey: boolean,
  recursiveDelete: boolean | undefined,
  settings: ChatAppSettings,
): Promise<void> {
  if (targetIndex < 0) return;
  const [currentChat, messages] = await Promise.all([
    loadFullChat(),
    loadFullMessages(),
  ]);
  if (!currentChat) return;

  if (shiftKey) {
    await deleteMessagesFromIndex(currentChat.id, messages, targetIndex);
    return;
  }

  const confirmed = settings.askRemoval
    ? await alertConfirm(m.removeChat())
    : true;
  if (!confirmed) return;

  if (!(settings.instantRemove || recursiveDelete)) {
    await deleteSingleMessage(currentChat.id, messages.at(targetIndex));
    return;
  }

  const instantConfirmed = await alertConfirm(m.instantRemoveConfirm());
  if (!instantConfirmed) {
    await deleteMessagesFromIndex(currentChat.id, messages, targetIndex);
    return;
  }
  await deleteSingleMessage(currentChat.id, messages.at(targetIndex));
}

/** Snapshot callback used to detach a message from Svelte state proxies. */
/** Svelte 상태 프록시에서 메시지를 분리하는 스냅샷 콜백. */
export type SnapshotMessage = (message: Message) => Message;

/** Parameters for saving an edit as a new branch. */
/** 편집 내용을 새 브랜치로 저장하기 위한 매개변수. */
interface SaveEditedBranchParams {
  currentChat: ChatFields;
  messages: Message[];
  targetIndex: number;
  newData: string;
  snapshotMessage: SnapshotMessage;
}

/**
 * Creates a manual branch at the target message position.
 * 대상 메시지 위치에 수동 브랜치를 생성함.
 *
 * @param params - Branch creation parameters. 브랜치 생성 매개변수.
 */
async function saveEditedMessageAsBranch(
  params: SaveEditedBranchParams,
): Promise<void> {
  const { currentChat, messages, targetIndex, newData, snapshotMessage } =
    params;
  const storage = await getSqlStorage();
  const branches = await storage.branch.list(currentChat.id);
  const parentBranchId =
    currentChat.activeBranchId ??
    branches.find((branch) => branch.reason === "root")?.id;
  const forkMessageId = messages.at(targetIndex - 1)?.chatId;
  const branch = await storage.branch.create({
    id: v4(),
    chatId: currentChat.id,
    parentBranchId,
    forkMessageId,
    reason: "manual",
    createdAt: Date.now(),
  });
  const currentMessage = messages.at(targetIndex);
  if (!currentMessage) return;
  const editedMessage = {
    ...snapshotMessage(currentMessage),
    chatId: v4(),
    data: newData,
  };
  if (activeSelection.chatId) {
    await storage.chat.update(activeSelection.chatId, {
      activeBranchId: branch.id,
    });
  }
  messages.splice(targetIndex, messages.length - targetIndex, editedMessage);
  await storage.message.create(currentChat.id, editedMessage);
}

/**
 * Persists an edited message, optionally creating a branch first.
 * 편집된 메시지를 저장하며 필요하면 먼저 브랜치를 생성함.
 *
 * @param targetIndex - Position of the edited message. 편집된 메시지의 위치.
 * @param newData - New message text. 새 메시지 본문.
 * @param createBranch - Whether to create a branch for the edit. 편집을 위한 브랜치 생성 여부.
 * @param snapshotMessage - Snapshot helper for message proxies. 메시지 프록시용 스냅샷 도우미.
 */
export async function saveEditedMessage(
  targetIndex: number,
  newData: string,
  createBranch: boolean,
  snapshotMessage: SnapshotMessage,
): Promise<void> {
  if (targetIndex < 0) return;
  const [currentChat, messages] = await Promise.all([
    loadFullChat(),
    loadFullMessages(),
  ]);
  const currentMessage = messages.at(targetIndex);
  if (!currentChat || !currentMessage || currentMessage.data === newData) {
    return;
  }

  if (createBranch) {
    await saveEditedMessageAsBranch({
      currentChat,
      messages,
      targetIndex,
      newData,
      snapshotMessage,
    });
    return;
  }

  currentMessage.data = newData;
  const sql = await getSqlStorage();
  await sql.message.update(currentMessage.chatId, { data: newData });
}

/** Characters excluded from generated bookmark labels. */
/** 생성된 북마크 이름에서 제외할 문자들. */
const BOOKMARK_BLACKLIST = [
  "!",
  "@",
  "#",
  "$",
  "%",
  "^",
  "&",
  "*",
  "(",
  ")",
  "_",
  "+",
  "-",
  "=",
  "[",
  "]",
  "{",
  "}",
  "|",
  ";",
  ":",
  '"',
  "'",
  ",",
  ".",
  "<",
  ">",
  "/",
  "?",
] as const;

/**
 * Builds a fallback bookmark label from message content.
 * 메시지 내용으로 대체 북마크 이름을 생성함.
 *
 * @param content - Raw message content. 원본 메시지 내용.
 * @returns Generated bookmark label. 생성된 북마크 이름.
 */
function buildDefaultBookmarkName(content: string): string {
  const lines = content.split("\n").slice(Math.floor(content.split("\n").length * 0.5));
  for (const line of lines) {
    if (
      line &&
      !BOOKMARK_BLACKLIST.some((character) => line.startsWith(character))
    ) {
      return line.trim().slice(0, 50) + "...";
    }
  }
  return content.slice(0, 50) + "...";
}

/**
 * Toggles a bookmark on the message at the given index.
 * 지정된 인덱스의 메시지 북마크를 토글함.
 *
 * @param targetIndex - Message index to bookmark. 북마크할 메시지 인덱스.
 * @param displayName - Character display name. 캐릭터 표시 이름.
 */
export async function toggleBookmark(
  targetIndex: number,
  displayName: string,
): Promise<void> {
  const [chat, messages] = await Promise.all([
    loadFullChat(),
    loadFullMessages(),
  ]);
  const message = messages.at(targetIndex);
  if (!chat || !message) return;

  const messageId = message.chatId;

  const bookmarks = chat.bookmarks ? [...chat.bookmarks] : [];
  const bookmarkIndex = bookmarks.findIndex(
    (bookmark) => bookmark.messageId === messageId,
  );
  if (bookmarkIndex > -1) {
    bookmarks.splice(bookmarkIndex, 1);
  } else {
    const sender = message.role === "user" ? await getUserName() : displayName;
    const newName = await alertInput(m.bookmarkAskNameOrDefault(), [], "");
    const bookmarkName =
      newName.trim() !== ""
        ? newName
        : `${sender}| ${buildDefaultBookmarkName(message.data)}`;
    bookmarks.push({ messageId, name: bookmarkName });
  }

  const chatId = activeSelection.chatId;
  if (chatId) {
    const sql = await getSqlStorage();
    await sql.chat.update(chatId, { bookmarks });
  }
}

/**
 * Creates a manual branch immediately after the target message.
 * 대상 메시지 바로 뒤에 수동 브랜치를 생성함.
 *
 * @param targetIndex - Message index to branch from. 분기할 메시지 인덱스.
 */
export async function branchFromMessage(targetIndex: number): Promise<void> {
  if (targetIndex < 0) return;
  const [currentChat, messages] = await Promise.all([
    loadFullChat(),
    loadFullMessages(),
  ]);
  if (!currentChat) {
    throw new Error("Cannot branch a message without a persistent chat id");
  }
  const currentMessage = messages.at(targetIndex);
  if (!currentMessage?.chatId) {
    throw new Error(
      "Cannot branch a message without a persistent message id",
    );
  }
  const storage = await getSqlStorage();
  const branches = await storage.branch.list(currentChat.id);
  const parentBranchId =
    currentChat.activeBranchId ??
    branches.find((branch) => branch.reason === "root")?.id;
  const branch = await storage.branch.create({
    id: v4(),
    chatId: currentChat.id,
    parentBranchId,
    forkMessageId: currentMessage.chatId,
    reason: "manual",
    createdAt: Date.now(),
  });
  const chatId = activeSelection.chatId;
  if (chatId) {
    await storage.chat.update(chatId, { activeBranchId: branch.id });
  }
  messages.splice(targetIndex + 1);
}

/**
 * Toggles a message's disabled flag.
 * 메시지의 비활성화 플래그를 토글함.
 *
 * @param targetIndex - Message index to update. 갱신할 메시지 인덱스.
 */
export async function toggleMessageDisabled(targetIndex: number): Promise<void> {
  const [currentChat, messages] = await Promise.all([
    loadFullChat(),
    loadFullMessages(),
  ]);
  const currentMessage = messages.at(targetIndex);
  if (!currentChat || !currentMessage) return;
  currentMessage.disabled = !currentMessage.disabled;
  void getSqlStorage().then((sql) =>
    sql.message.update(currentMessage.chatId, {
      disabled: currentMessage.disabled,
    }),
  );
}

/**
 * Toggles whether messages above the target are disabled.
 * 대상 위의 메시지 비활성화 여부를 토글함.
 *
 * @param targetIndex - Message index to update. 갱신할 메시지 인덱스.
 */
export async function toggleMessagesAboveDisabled(
  targetIndex: number,
): Promise<void> {
  const [currentChat, messages] = await Promise.all([
    loadFullChat(),
    loadFullMessages(),
  ]);
  const currentMessage = messages.at(targetIndex);
  if (!currentChat || !currentMessage) return;
  currentMessage.disabled =
    currentMessage.disabled === "allBefore" ? false : "allBefore";
  void getSqlStorage().then((sql) =>
    sql.message.update(currentMessage.chatId, {
      disabled: currentMessage.disabled,
    }),
  );
}

/**
 * Toggles the role of the message at the target index.
 * 대상 인덱스 메시지의 역할을 토글함.
 *
 * @param targetIndex - Message index to update. 갱신할 메시지 인덱스.
 */
export async function toggleMessageRole(targetIndex: number): Promise<void> {
  const [currentChat, messages] = await Promise.all([
    loadFullChat(),
    loadFullMessages(),
  ]);
  const currentMessage = messages.at(targetIndex);
  if (currentChat && currentMessage) {
    currentMessage.role = currentMessage.role === "char" ? "user" : "char";
    void getSqlStorage().then((sql) =>
      sql.message.update(currentMessage.chatId, { role: currentMessage.role }),
    );
  }
  displayControllerReload();
}

/**
 * Requests a display controller reload after message mutations.
 * 메시지 변경 후 디스플레이 컨트롤러 새로고침을 요청함.
 */
function displayControllerReload(): void {
  void import("src/ts/chatRender").then(({ displayController }) => {
    displayController.reload();
  });
}

/**
 * Returns the configured chat column width.
 * 설정된 채팅 컬럼 너비를 반환함.
 *
 * @param chatLimitSize - Configured width preset index. 설정된 너비 프리셋 인덱스.
 * @returns CSS max-width value. CSS max-width 값.
 */
export function getMaxWidth(chatLimitSize: number | undefined): string {
  switch (chatLimitSize) {
    case -1:
      return "100%";
    case 0:
      return "600px";
    case 1:
      return "800px";
    case 2:
      return "1200px";
    default:
      return "100%";
  }
}

const bookmarkIdSetCache = new WeakMap<
  readonly { messageId: string }[],
  Set<string>
>();

/**
 * Checks whether a message ID is bookmarked using a per-array memoized Set so
 * all mounted chat messages share O(1) bookmark lookup.
 * 배열별로 메모이제이션된 Set을 사용하여 마운트된 모든 채팅 메시지가
 * O(1)로 북마크 여부를 조회하도록 함.
 *
 * @param bookmarks - Chat bookmarks array. 채팅 북마크 배열.
 * @param messageId - Message ID to look up. 조회할 메시지 ID.
 * @returns `true` if bookmarked. 북마크되어 있으면 `true`.
 */
export function hasBookmarkId(
  bookmarks: readonly { messageId: string }[] | undefined,
  messageId: string | undefined,
): boolean {
  if (!bookmarks || bookmarks.length === 0 || !messageId) return false;
  let idSet = bookmarkIdSetCache.get(bookmarks);
  if (!idSet) {
    idSet = new Set<string>();
    for (const bookmark of bookmarks) idSet.add(bookmark.messageId);
    bookmarkIdSetCache.set(bookmarks, idSet);
  }
  return idSet.has(messageId);
}
