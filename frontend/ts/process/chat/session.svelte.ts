import { SvelteMap } from "svelte/reactivity";
import { loadChatVarTarget } from "../../parser/chatVar.svelte";
import { readNote } from "../../chat/authorNote";
import type {
  Message,
  groupChat,
  MessagePresetInfo,
} from "@risuai/protocol/domain/database.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import { CHARACTER_KEYS } from "@risuai/protocol/domain/character.ts";
import {
  GROUP_CHAT_KEYS,
  type GroupChatFields,
} from "@risuai/protocol/domain/groupChat.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import { changeToPreset } from "../../storage/presets/presetService";
import { PRESET_SETTING_KEYS, createPresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import {
  activeSelection,
  selectCharacter,
  selectChat,
} from "src/ts/storage/sql/activeSelection.svelte";
import {
  getSqlStorage,
  hasSqlStorage,
} from "src/ts/storage/sql/sqlStorageFactory";
import { alertToast } from "../../gui/alert";
import * as m from "src/paraglide/messages";
import { ChatTokenizer } from "../../tokenizer/tokenizer";
import { parseToggleSyntax } from "../../util/util";
import {
  findCharacterIndexbyId,
  findCharacterbyId,
} from "../../character/lookup";
import { createBlankChar } from "../../character/defaults";
import { v4 } from "uuid";
import { selectGroupGenerationOrder } from "@risuai/chat-core/group.ts";
import { risuChatParser } from "../scripts/scripts";
import { getModuleToggles } from "../modules/modules";
import { restoreColdStorageForChat } from "../coldstorage/coldstorage.svelte";
import { setChatProcessStage } from "./runtimeState";
import {
  connectionOpen,
  peerRevertChat,
  peerSafeCheck,
  peerSync,
} from "../../sync/multiuser";
import type { ChatErrorContext } from "./error.svelte";
import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
import { toLegacyCharacter } from "../../plugins/legacyObjects";

type Chat = ChatFields & { message: Message[] };

function textOr(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

const ALL_PRESET_READ_KEYS: [keyof PresetFields, ...(keyof PresetFields)[]] = [
  "id",
  "position",
  "name",
  "image",
  ...PRESET_SETTING_KEYS,
];

async function listPresetSummaries(storage?: ISqlStorage) {
  const sql = storage ?? (await getSqlStorage());
  const total = await sql.preset.count();
  if (total === 0) return [];
  const rows = await sql.preset.list(
    { offset: 0, limit: total },
    "name",
    "image",
    "apiType",
    "aiModel",
  );
  return rows.map((row) => ({
    id: row.id,
    position: row.position,
    name: textOr(row.name, ""),
    image: textOr(row.image, ""),
    apiType: textOr(row.apiType, ""),
    aiModel: textOr(row.aiModel, ""),
    hash: "",
  }));
}

async function loadActivePreset(storage?: ISqlStorage) {
  const sql = storage ?? (await getSqlStorage());
  const active = await sql.preset.active.get();
  let targetId: string | null = active?.id ?? null;
  if (!targetId) {
    const first = await sql.preset.list({ offset: 0, limit: 1 });
    targetId = first[0]?.id ?? null;
  }
  if (!targetId) {
    return {
      id: null,
      name: "",
      image: "",
      settings: createPresetSettings(),
    };
  }
  const raw = await sql.preset.read(targetId, ...ALL_PRESET_READ_KEYS);
  return {
    id: targetId,
    name: textOr(raw.name, ""),
    image: textOr(raw.image, ""),
    settings: createPresetSettings(raw),
  };
}

/**
 * Narrows a field-key list to a non-empty tuple for storage read calls.
 * 저장소 읽기 호출에 사용할 비어 있지 않은 튜플로 필드 키 목록을 좁힘.
 */
function nonEmptyReadKeys<K>(keys: readonly K[]): [K, ...K[]] {
  const [first, ...rest] = keys;
  if (first === undefined) throw new Error("Read keys cannot be empty");
  return [first, ...rest];
}

const CHARACTER_READ_KEYS = nonEmptyReadKeys(CHARACTER_KEYS);
const GROUP_READ_KEYS = nonEmptyReadKeys(GROUP_CHAT_KEYS);

/**
 * Builds a domain group room view for callers that do not need hydrated chats.
 * 하이드레이션된 채팅이 필요 없는 호출자를 위해 도메인 그룹 방 뷰를 만듦.
 */
function toGroupRoom(fields: GroupChatFields): groupChat {
  return { ...fields, chats: [], chatFolders: [], chatPage: 0 };
}
const CHAT_READ_KEYS: [keyof ChatFields, ...(keyof ChatFields)[]] = [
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

export interface GroupGenerationRequest {
  chatProcessIndex: number;
  chatAdditonalTokens: number;
  signal: AbortSignal;
}

export interface PrepareChatSessionOptions {
  chatProcessIndex: number;
  chatAdditonalTokens?: number;
  abortSignal: AbortSignal;
  errorContext: ChatErrorContext;
  throwError: (error: string) => void;
  sendGroupMember: (request: GroupGenerationRequest) => Promise<boolean>;
  targetCharacterId?: string;
  targetChatId?: string;
}

type SessionStatus = "done" | "ready";

interface IChatSession {
  status: SessionStatus;
}

export interface CompletedChatSession extends IChatSession {
  status: "done";
  result: boolean;
}

export interface ReadyChatSession extends IChatSession {
  status: "ready";
  selectedChar: number;
  selectedChat: number;
  nowChatroom: character | groupChat;
  currentChar: character;
  currentChat: Chat;
  /**
   * Execution target carrying the author note snapshot read for this generation.
   * 생성 시점의 author note 스냅샷을 포함한 실행 대상.
   */
  chatTarget: ChatExecutionTarget;
  promptInfo: MessagePresetInfo;
  tokenizer: ChatTokenizer;
  maxContextTokens: number;
  findCharacter: (id: string) => character;
}

export type PrepareChatSessionResult = CompletedChatSession | ReadyChatSession;

async function createCharacterLookup(
  room: character | groupChat,
  storage: Awaited<ReturnType<typeof getSqlStorage>>,
) {
  const cache = new SvelteMap<string, character>();
  if (room.type !== "group") {
    cache.set(room.chaId, room);
  } else {
    const ids = [...new Set(room.characters.filter(Boolean))];
    for (const id of ids) {
      try {
        const fields = await storage.character.read(id, ...CHARACTER_READ_KEYS);
        cache.set(id, toLegacyCharacter(fields, [], [], 0));
      } catch {
        const fallback = await findCharacterbyId(id);
        cache.set(id, fallback);
      }
    }
  }
  return (id: string) => cache.get(id) ?? createBlankChar();
}

async function runCurrentChatVariables(
  chat: Chat,
  currentChar: character,
  chatTarget: ChatExecutionTarget,
) {
  const targetWithNote: ChatExecutionTarget = {
    ...chatTarget,
    authorNoteContent: await readNote(chat),
  };
  for (const message of chat.message) {
    message.data = risuChatParser(message.data, {
      chara: currentChar,
      runVar: true,
      chatTarget: targetWithNote,
    });
  }

  return targetWithNote;
}

async function applyPresetChain(chatProcessIndex: number) {
  if (chatProcessIndex !== -1) return;
  const sql = await getSqlStorage();
  const presetChain = await sql.setting.get("presetChain");
  if (!presetChain) return;
  const names = presetChain.split(",").map((name) => name.trim());
  const name = names[Math.floor(Math.random() * names.length)];
  const summaries = await listPresetSummaries(sql);
  const presetIndex = summaries.findIndex(
    (summary) => summary.name === name,
  );
  if (presetIndex === -1) alertToast(`Cannot find preset: ${name}`);
  else await changeToPreset(presetIndex);
}

async function synchronizePeer(
  throwError: (error: string) => void,
  chatId?: string,
) {
  if (!connectionOpen) return true;
  setChatProcessStage(chatId, 4);
  const safe = await peerSafeCheck();
  if (!safe) {
    void peerRevertChat();
    throwError(m.otherUserRequesting());
    return false;
  }
  await peerSync();
  setChatProcessStage(chatId, 0);
  return true;
}

function buildPromptInfo(
  room: character | groupChat,
  preset: Awaited<ReturnType<typeof loadActivePreset>>,
  settings: {
    promptInfoInsideChat?: boolean;
    globalChatVariables?: { [key: string]: string };
  },
  moduleToggles: string,
): MessagePresetInfo {
  if (!settings.promptInfoInsideChat) return {};
  const promptToggles: { key: string; value: string }[] = parseToggleSyntax(
    preset.settings.customPromptTemplateToggle + moduleToggles,
  ).flatMap((toggle): { key: string; value: string }[] => {
    if (!toggle.key || !toggle.value) return [];
    const toggleKey = toggle.key;
    const toggleValue = toggle.value;
    const raw = (settings.globalChatVariables ?? {})[`toggle_${toggleKey}`];
    if (toggle.type === "select") {
      const selectedIndex = Number(raw);
      const selected = Number.isInteger(selectedIndex)
        ? toggle.options[selectedIndex]
        : undefined;
      return [{ key: toggleValue, value: selected ?? "" }];
    }
    if (toggle.type === "text") {
      return [{ key: toggleValue, value: textOr(raw, "") }];
    }

    return raw === "1" ? [{ key: toggleValue, value: "ON" }] : [];
  });
  return {
    promptName: textOr(preset.name, ""),
    promptToggles,
  };
}

function getGroupOrder(
  room: groupChat,
  findCharacter: (id: string) => character,
  messages: readonly Message[],
) {
  const lastMessage = messages.at(-1);
  return selectGroupGenerationOrder({
    candidates: room.characters.map((id, index) => ({
      id,
      name: findCharacter(id).name,
      talkness: room.characterActive[index] ? room.characterTalks[index] : -1,
      index,
    })),
    lastMessage: lastMessage?.data,
    lastSpeakerId: lastMessage?.saying,
    preserveOrder: room.orderByOrder,
  });
}

async function initializeGeneration(options: PrepareChatSessionOptions) {
  setChatProcessStage(options.targetChatId, 0);
  await applyPresetChain(options.chatProcessIndex);
  return synchronizePeer(options.throwError, options.targetChatId);
}

function applyTargetSelection(options: PrepareChatSessionOptions): void {
  if (
    options.targetCharacterId &&
    options.targetCharacterId !== activeSelection.chaId
  ) {
    selectCharacter(options.targetCharacterId, options.targetChatId);
  } else if (
    options.targetChatId &&
    options.targetChatId !== activeSelection.chatId
  ) {
    selectChat(options.targetChatId);
  }
}

async function loadRoom(
  sql: ISqlStorage,
  characterId: string,
): Promise<character | groupChat | null> {
  try {
    const fields = await sql.character.read(
      characterId,
      ...CHARACTER_READ_KEYS,
    );
    return toLegacyCharacter(fields, [], [], 0);
  } catch {
    try {
      const fields = await sql.group.read(characterId, ...GROUP_READ_KEYS);
      return toGroupRoom(fields);
    } catch {
      return null;
    }
  }
}

function touchInteraction(
  sql: ISqlStorage,
  room: character | groupChat,
  characterId: string,
): void {
  if (!hasSqlStorage()) return;
  const timestamp = Date.now();
  room.lastInteraction = timestamp;
  const touch =
    room.type === "group"
      ? sql.group.update(characterId, { lastInteraction: timestamp })
      : sql.character.update(characterId, { lastInteraction: timestamp });
  void touch.catch((error) =>
    console.error("[session] Failed to touch interaction:", error),
  );
}

async function loadSelectedChat(options: PrepareChatSessionOptions) {
  applyTargetSelection(options);
  const sql = await getSqlStorage();
  const characterId = activeSelection.chaId;
  const chatId = activeSelection.chatId;
  if (!characterId || !chatId) return null;

  const [room, selectedChar, chatList, initialChatFields, rawMessages] =
    await Promise.all([
      loadRoom(sql, characterId),
      findCharacterIndexbyId(characterId),
      sql.chat.list(characterId),
      sql.chat.read(chatId, ...CHAT_READ_KEYS),
      sql.message.list(chatId, { mode: "full" }),
    ]);
  if (!room) return null;

  options.errorContext.selectedChar = selectedChar;
  touchInteraction(sql, room, characterId);
  const selectedChat = chatList.findIndex((item) => item.id === chatId);
  if (selectedChat === -1) return null;
  options.errorContext.selectedChat = selectedChat;
  const { messages, restored } = await restoreColdStorageForChat(
    chatId,
    rawMessages,
    sql,
  );
  const chatFields = restored
    ? await sql.chat.read(chatId, ...CHAT_READ_KEYS)
    : initialChatFields;
  for (const message of messages) {
    message.chatId ??= v4();
  }

  return {
    selectedChar,
    selectedChat,
    nowChatroom: room,
    chatFields,
    messages,
  };
}

interface GroupRunContext {
  options: PrepareChatSessionOptions;
  room: character | groupChat;
  calculatedChatTokens: number;
  findCharacter: (id: string) => character;
  messages: readonly Message[];
}

async function runGroupGeneration(
  context: GroupRunContext,
  room: groupChat,
) {
  const { options, calculatedChatTokens, findCharacter, messages } = context;
  for (const entry of getGroupOrder(room, findCharacter, messages)) {
    const result = await options.sendGroupMember({
      chatProcessIndex: entry.index,
      chatAdditonalTokens: calculatedChatTokens,
      signal: options.abortSignal,
    });
    if (!result) return false;
  }
  return true;
}

async function resolveCurrentCharacter(context: GroupRunContext) {
  const { options, room, findCharacter } = context;
  if (room.type !== "group") {
    return { status: "ready" as const, currentChar: room };
  }

  if (options.chatProcessIndex === -1) {
    return {
      status: "done" as const,
      result: await runGroupGeneration(context, room),
    };
  }

  const characterId = room.characters[options.chatProcessIndex];
  const currentChar = findCharacter(characterId);
  return { status: "ready" as const, currentChar };
}

function createTokenizer(additionalTokens: number, aiModel: string) {
  return new ChatTokenizer(
    additionalTokens,
    aiModel.startsWith("gpt") ? "noName" : "name",
  );
}

interface ReadySessionInput {
  options: PrepareChatSessionOptions;
  selection: NonNullable<Awaited<ReturnType<typeof loadSelectedChat>>>;
  currentChar: character;
  calculatedChatTokens: number;
  findCharacter: (id: string) => character;
  preset: Awaited<ReturnType<typeof loadActivePreset>>;
  settings: {
    promptInfoInsideChat?: boolean;
    globalChatVariables?: { [key: string]: string };
  };
  moduleToggles: string;
}

async function buildReadySession(
  input: ReadySessionInput,
): Promise<ReadyChatSession> {
  const {
    options,
    selection,
    currentChar,
    calculatedChatTokens,
    findCharacter,
    preset,
  } = input;
  options.errorContext.currentChar = currentChar;
  const tokenizer = createTokenizer(
    options.chatAdditonalTokens ?? calculatedChatTokens,
    preset.settings.aiModel,
  );
  const currentChat: Chat = {
    ...selection.chatFields,
    message: selection.messages,
  };
  const chatTarget = await loadChatVarTarget(
    {
      characterId: selection.nowChatroom.chaId,
      chatId: selection.chatFields.id,
    },
    {
      character: currentChar,
      chat: currentChat,
      templateDefaultVariables: textOr(
        preset.settings.templateDefaultVariables,
        "",
      ),
    },
  );
  const chatTargetWithNote = await runCurrentChatVariables(
    currentChat,
    currentChar,
    chatTarget,
  );
  return {
    status: "ready",
    selectedChar: selection.selectedChar,
    selectedChat: selection.selectedChat,
    nowChatroom: selection.nowChatroom,
    currentChar,
    currentChat,
    chatTarget: chatTargetWithNote,
    promptInfo: buildPromptInfo(
      selection.nowChatroom,
      preset,
      input.settings,
      input.moduleToggles,
    ),
    tokenizer,
    maxContextTokens: preset.settings.maxContext,
    findCharacter,
  };
}

export async function prepareChatSession(
  options: PrepareChatSessionOptions,
): Promise<PrepareChatSessionResult> {
  if (!(await initializeGeneration(options))) {
    return { status: "done", result: false };
  }

  const selection = await loadSelectedChat(options);
  if (!selection) return { status: "done", result: false };

  const sql = await getSqlStorage();
  const [preset, settings] = await Promise.all([
    loadActivePreset(sql),
    sql.setting.getMany(["promptInfoInsideChat", "globalChatVariables"]),
  ]);
  const calculatedChatTokens = preset.settings.aiModel.startsWith("gpt")
    ? 5
    : 3;
  const findCharacter = await createCharacterLookup(
    selection.nowChatroom,
    sql,
  );
  const groupContext: GroupRunContext = {
    options,
    room: selection.nowChatroom,
    calculatedChatTokens,
    findCharacter,
    messages: selection.messages,
  };
  const speaker = await resolveCurrentCharacter(groupContext);
  if (speaker.status === "done") return speaker;
  const moduleToggles = await getModuleToggles(selection.nowChatroom);
  return buildReadySession({
    options,
    selection,
    currentChar: speaker.currentChar,
    calculatedChatTokens,
    findCharacter,
    preset,
    settings,
    moduleToggles,
  });
}
