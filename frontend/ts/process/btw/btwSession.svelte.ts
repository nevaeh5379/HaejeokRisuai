import { v4 } from "uuid";
import type {
  BtwSession,
  BtwSessionConfig,
  botPreset,
  groupChat,
  Message,
  MessagePresetInfo,
} from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import {
  CHARACTER_KEYS,
  type CharacterFields,
} from "@risuai/protocol/domain/character.ts";
import {
  GROUP_CHAT_KEYS,
  type GroupChatFields,
} from "@risuai/protocol/domain/groupChat.ts";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import {
  PRESET_SETTING_KEYS,
  createPresetSettings,
  type PresetSettings,
} from "@risuai/protocol/domain/presetSchema.ts";
import type { StoredBotPreset } from "@risuai/storage-core/sqlStorage";

type Chat = ChatFields & {
  message: Message[];
  messagesFullyLoaded?: boolean;
  messagesLoaded?: boolean;
  messageOffset?: number;
  messageTotal?: number;
  preventMessageCompaction?: boolean;
};
import { safeStructuredClone } from "../../util/polyfill";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { preLoadChat } from "../coldstorage/coldstorage.svelte";
import { getModules, getModuleToggles } from "../modules/modules";
import { getGlobalChatVar } from "../../parser/chatVar.svelte";
import { parseToggleSyntax } from "../../util/util";
import { findCharacterIndexbyId } from "../../character/lookup";
import { createBlankChar } from "../../character/defaults";
import { ChatTokenizer } from "../../tokenizer/tokenizer";

const CHARACTER_READ_KEYS = CHARACTER_KEYS as [
  keyof CharacterFields,
  ...(keyof CharacterFields)[],
];
const GROUP_READ_KEYS = GROUP_CHAT_KEYS as [
  keyof GroupChatFields,
  ...(keyof GroupChatFields)[],
];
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

type SqlStorage = Awaited<ReturnType<typeof getSqlStorage>>;

const ALL_PRESET_READ_KEYS: [keyof PresetFields, ...(keyof PresetFields)[]] = [
  "id",
  "position",
  "name",
  "image",
  ...PRESET_SETTING_KEYS,
];

async function loadActivePresetData(sql: SqlStorage) {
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
    name: raw.name ?? "",
    image: raw.image ?? "",
    settings: createPresetSettings(raw),
  };
}

async function loadPresetByIdData(
  id: string,
  sql: SqlStorage,
): Promise<StoredBotPreset> {
  const raw = await sql.preset.read(id, ...ALL_PRESET_READ_KEYS);
  const parsed = createPresetSettings(raw);
  return {
    ...parsed,
    id: raw.id,
    name: raw.name ?? "",
    image: raw.image ?? "",
  } as StoredBotPreset;
}

/**
 * Loads the full character or group room row by ID directly from SQL storage.
 * ID로 전체 캐릭터 또는 그룹 방 행을 SQL 저장소에서 직접 불러옵니다.
 *
 * @param chaId - Character or group ID to read. 조회할 캐릭터 또는 그룹 ID입니다.
 * @param sql - SQL storage instance. SQL 저장소 인스턴스입니다.
 * @returns Character or group room, or `null` when missing. 캐릭터 또는 그룹 방이며 없으면 `null`입니다.
 */
async function loadRoomByChaId(
  chaId: string,
  sql: SqlStorage,
): Promise<character | groupChat | null> {
  try {
    const fields = await sql.character.read(chaId, ...CHARACTER_READ_KEYS);
    return fields as unknown as character;
  } catch {
    try {
      const fields = await sql.group.read(chaId, ...GROUP_READ_KEYS);
      return fields as unknown as groupChat;
    } catch {
      return null;
    }
  }
}

/**
 * Loads persisted chat fields together with all messages from SQL storage.
 * 저장된 채팅 필드와 전체 메시지를 SQL 저장소에서 함께 불러옵니다.
 *
 * @param chatId - Chat ID to read. 조회할 채팅 ID입니다.
 * @param sql - SQL storage instance. SQL 저장소 인스턴스입니다.
 * @returns Chat view including its message list. 메시지 목록을 포함한 채팅 뷰입니다.
 */
async function loadChatView(chatId: string, sql: SqlStorage): Promise<Chat> {
  const [chatFields, messages] = await Promise.all([
    sql.chat.read(chatId, ...CHAT_READ_KEYS),
    sql.message.list(chatId, { mode: "full" }),
  ]);
  return { ...chatFields, message: messages } as Chat;
}

/**
 * Builds a synchronous per-session character lookup without retaining a global cache.
 * 전역 캐시 없이 세션별 동기 캐릭터 조회 함수를 구성합니다.
 *
 * @param room - Active character or group room. 활성 캐릭터 또는 그룹 방입니다.
 * @param sql - SQL storage instance. SQL 저장소 인스턴스입니다.
 * @returns Synchronous lookup returning a blank character for unknown IDs. 알 수 없는 ID에는 빈 캐릭터를 반환하는 동기 조회 함수입니다.
 */
async function createCharacterLookup(
  room: character | groupChat,
  sql: SqlStorage,
): Promise<(id: string) => character> {
  const cache = new Map<string, character>();
  if (room.type !== "group") {
    cache.set(room.chaId, room);
  } else {
    for (const id of [...new Set(room.characters.filter(Boolean))]) {
      try {
        const fields = await sql.character.read(id, ...CHARACTER_READ_KEYS);
        cache.set(id, fields as unknown as character);
      } catch {
        cache.set(id, createBlankChar());
      }
    }
  }
  return (id: string) => cache.get(id) ?? createBlankChar();
}
import { buildGenerationPrompt } from "../chat/promptPipeline";
import type { ChatGenerationOverrides } from "../chat/generationContext";
import {
  createChatGenerationPlan,
  executeChatModelRequest,
} from "@risuai/chat-core/generation.ts";
import type {
  ChatModelResponse,
  ChatStageTimings,
} from "@risuai/chat-core/types.ts";
import { createLocalChatGenerationRuntime } from "../chat/localRuntime";
import { tryCreateNodeChatGenerationPlan } from "../chat/nodePlanner";
import { runChatOutputListeners } from "../chat/responseShared.svelte";
import {
  btwRuntime,
  closeBtwSidebar,
  showBtwSidebar,
} from "./btwRuntime.svelte";

export type BtwToggleDefinition = ReturnType<typeof parseToggleSyntax>[number];

function createStageTimings(): ChatStageTimings {
  return {
    stage1Start: 0,
    stage2Start: 0,
    stage3Start: 0,
    stage4Start: 0,
    stage1Duration: 0,
    stage2Duration: 0,
    stage3Duration: 0,
    stage4Duration: 0,
  };
}

/**
 * Resolves BTW coordinates against the resident active character/chat.
 *
 * @param characterIndex - Character list index the BTW flow was opened with.
 * @param chatIndex - Active chat index the BTW flow was opened with.
 * @returns The resident room and a live chat view, or `null` when the
 * coordinates no longer match the active selection.
 */
export async function resolveBtwTarget(
  characterIndex: number,
  chatIndex: number,
): Promise<{ room: character | groupChat; chat: Chat } | null> {
  const chaId = activeSelection.chaId;
  const chatId = activeSelection.chatId;
  if (!chaId || !chatId) return null;
  const sql = await getSqlStorage();
  if (characterIndex !== (await findCharacterIndexbyId(chaId))) return null;
  const chats = await sql.chat.list(chaId);
  if (chatIndex !== chats.findIndex((item) => item.id === chatId)) return null;
  const room = await loadRoomByChaId(chaId, sql);
  if (!room) return null;
  return {
    room,
    chat: await loadChatView(chatId, sql),
  };
}

async function activeChat(characterIndex: number, chatIndex: number) {
  return (await resolveBtwTarget(characterIndex, chatIndex))?.chat ?? null;
}

function markBtwDirty(chat: Chat, session?: BtwSession) {
  if (session) session.updatedAt = Date.now();
  const activeChatId = activeSelection.chatId;
  const chatId = chat.id;
  if (chatId && activeChatId === chatId) {
    void (async () => {
      const sql = await getSqlStorage();
      await sql.chat.update(chatId, {
        btwSessions: chat.btwSessions,
        activeBtwSessionId: chat.activeBtwSessionId,
      });
    })();
  }
}

/**
 * Converts the active preset record into a portable bot preset fallback.
 * 활성 프리셋 레코드를 이식 가능한 봇 프리셋 대체 값으로 변환합니다.
 *
 * @param active - Loaded active preset metadata and settings. 불러온 활성 프리셋 메타데이터와 설정입니다.
 * @returns Portable preset fallback. 이식 가능한 프리셋 대체 값입니다.
 */
function activeAsBotPreset(
  active: Awaited<ReturnType<typeof loadActivePresetData>>,
): botPreset {
  return {
    ...active.settings,
    name: active.name,
    image: active.image,
  };
}

async function loadPromptPreset(id?: string): Promise<botPreset | undefined> {
  const sql = await getSqlStorage();
  const active = await loadActivePresetData(sql);
  const targetId = id || active.id;
  if (!targetId) return activeAsBotPreset(active);
  try {
    return await loadPresetByIdData(targetId, sql);
  } catch (error) {
    console.warn(
      "[BTW] Failed to load prompt preset; using active prompt",
      error,
    );
    return activeAsBotPreset(active);
  }
}

function promptOverridesFromPreset(
  preset: botPreset | undefined,
  config: BtwSessionConfig,
  activeSettings: PresetSettings,
): ChatGenerationOverrides {
  return {
    ...(preset
      ? {
          promptTemplate: safeStructuredClone(preset.promptTemplate ?? null),
          promptSettings: safeStructuredClone(
            preset.promptSettings ?? activeSettings.promptSettings,
          ),
          mainPrompt: preset.mainPrompt ?? activeSettings.mainPrompt,
          jailbreak: preset.jailbreak ?? activeSettings.jailbreak,
          globalNote: preset.globalNote ?? activeSettings.globalNote,
          formatingOrder: safeStructuredClone(
            preset.formatingOrder ?? activeSettings.formatingOrder,
          ),
          promptPreprocess:
            preset.promptPreprocess ?? activeSettings.promptPreprocess,
        }
      : {}),
    jailbreakToggle: config.jailbreakToggle,
    moduleIds: [...config.moduleIds],
    chatVariables: { ...config.toggleValues },
    // Side sessions must not mutate the parent chat through Lua/start/output triggers.
    suppressTriggers: true,
    // BTW should see the frozen parent context, not mutate/refresh long-term memory.
    skipMemory: true,
    pluginsEnabled: config.pluginsEnabled,
  };
}

function resolveBtwSpeaker(
  room: character | groupChat,
  baseMessages: Message[],
  findCharacter: (id: string) => character,
): character {
  if (room.type !== "group") return room;
  const lastSpeaker = baseMessages.findLast(
    (message) => message.role === "char" && message.saying,
  )?.saying;
  if (lastSpeaker) {
    const found = findCharacter(lastSpeaker);
    if (found) return found;
  }
  for (let index = 0; index < room.characters.length; index++) {
    if (room.characterActive?.[index] === false) continue;
    const found = findCharacter(room.characters[index]);
    if (found) return found;
  }
  throw new Error("BTW could not resolve a speaker for this group chat");
}

function createSyntheticChat(
  parent: Chat,
  session: BtwSession,
  pendingAssistantId: string,
) {
  const synthetic = safeStructuredClone(parent);
  synthetic.id = `${parent.id ?? "chat"}:btw:${session.id}`;
  synthetic.btwSessions = undefined;
  synthetic.activeBtwSessionId = undefined;
  const base = parent.message.slice(0, session.baseMessageCount);
  const sideMessages = session.messages.filter(
    (message) => message.chatId !== pendingAssistantId,
  );
  synthetic.message = safeStructuredClone([...base, ...sideMessages]);
  synthetic.messagesFullyLoaded = true;
  synthetic.messagesLoaded = true;
  synthetic.messageOffset = 0;
  synthetic.messageTotal = synthetic.message.length;
  synthetic.preventMessageCompaction = true;
  synthetic.useLocallySetGlobalVariables = true;
  synthetic.GLGlobalVariables = {
    ...(parent.GLGlobalVariables ?? {}),
    ...session.config.toggleValues,
  };
  return synthetic;
}

async function consumeBtwResponse(
  response: ChatModelResponse,
  signal: AbortSignal,
  onChunk: (text: string) => void,
) {
  if (response.type === "fail") throw new Error(response.result);
  if (response.type === "success") {
    onChunk(response.result);
    return response.result;
  }
  if (response.type === "multiline") {
    const result = response.result.map(([, text]) => text).join("\n");
    onChunk(result);
    return result;
  }

  const reader = response.result.getReader();
  const abort = () => void reader.cancel().catch(() => {});
  signal.addEventListener("abort", abort, { once: true });
  let result = "";
  try {
    while (!signal.aborted) {
      const chunk = await reader.read();
      if (chunk.value) {
        const firstKey = Object.keys(chunk.value)[0];
        const next = firstKey ? (chunk.value[firstKey] ?? result) : result;
        result = next;
        onChunk(result);
      }
      if (chunk.done) break;
    }
  } finally {
    signal.removeEventListener("abort", abort);
    void reader.cancel().catch(() => {});
  }
  if (signal.aborted) {
    throw new DOMException("BTW generation aborted", "AbortError");
  }
  return result;
}

function buildPromptInfo(
  preset: botPreset | undefined,
  session: BtwSession,
): MessagePresetInfo {
  return {
    promptName: preset?.name ?? "BTW",
    promptToggles: Object.entries(session.config.toggleValues)
      .filter(([key]) => key.startsWith("toggle_"))
      .map(([key, value]) => ({ key: key.slice(7), value })),
  };
}

export async function getBtwToggleDefinitions(
  characterIndex: number,
  session: BtwSession,
): Promise<BtwToggleDefinition[]> {
  const chaId = activeSelection.chaId;
  if (!chaId) return [];
  const sql = await getSqlStorage();
  if (characterIndex !== (await findCharacterIndexbyId(chaId))) return [];
  const room = await loadRoomByChaId(chaId, sql);
  if (!room) return [];
  const [preset, moduleToggles] = await Promise.all([
    loadPromptPreset(session.config.promptPresetId),
    getModuleToggles(room, session.config.moduleIds),
  ]);
  return parseToggleSyntax(
    `${preset?.customPromptTemplateToggle ?? ""}\n${moduleToggles}`,
  );
}

export async function syncBtwToggleValues(
  characterIndex: number,
  chat: Chat,
  session: BtwSession,
) {
  const definitions = await getBtwToggleDefinitions(characterIndex, session);
  const next = { ...session.config.toggleValues };
  let changed = false;
  for (const toggle of definitions) {
    if (
      !toggle.key ||
      ["group", "groupEnd", "divider", "caption"].includes(toggle.type ?? "")
    ) {
      continue;
    }

    const key = `toggle_${toggle.key}`;
    if (!(key in next)) {
      next[key] = "";
      changed = true;
    }
  }
  if (changed) updateBtwSessionConfig(chat, session, { toggleValues: next });
  return definitions;
}

async function createSession(
  characterIndex: number,
  chatIndex: number,
  name?: string,
): Promise<BtwSession> {
  await preLoadChat({ full: true });
  const target = await resolveBtwTarget(characterIndex, chatIndex);
  if (!target) throw new Error("BTW target chat not found");
  const { room, chat } = target;
  const sql = await getSqlStorage();
  const activePresetData = await loadActivePresetData(sql);
  const moduleIds = (await getModules(room)).map((module) => module.id);
  const preset = await loadPromptPreset(activePresetData.id ?? undefined);
  const moduleToggles = await getModuleToggles(room, moduleIds);
  const toggleDefinitions = parseToggleSyntax(
    `${preset?.customPromptTemplateToggle ?? ""}\n${moduleToggles}`,
  );
  const toggleValues: Record<string, string> = {};
  for (const toggle of toggleDefinitions) {
    if (
      !toggle.key ||
      ["group", "groupEnd", "divider", "caption"].includes(toggle.type ?? "")
    ) {
      continue;
    }

    const key = `toggle_${toggle.key}`;
    const value = getGlobalChatVar(key, {
      characterId: room.chaId,
      chatId: chat.id!,
    });
    toggleValues[key] = value === "null" ? "" : value;
  }
  const now = Date.now();
  const session: BtwSession = {
    id: v4(),
    name:
      name?.trim().slice(0, 48) || `BTW ${(chat.btwSessions?.length ?? 0) + 1}`,
    createdAt: now,
    updatedAt: now,
    baseMessageCount: chat.message.length,
    messages: [],
    config: {
      promptPresetId: activePresetData.id || undefined,
      moduleIds,
      toggleValues,
      jailbreakToggle: (await sql.setting.get("jailbreakToggle")) ?? false,
      pluginsEnabled: true,
    },
  };
  chat.btwSessions ??= [];
  chat.btwSessions.push(session);
  chat.activeBtwSessionId = session.id;
  markBtwDirty(chat, session);
  return session;
}

export async function createBtwSession(
  characterIndex: number,
  chatIndex: number,
  name?: string,
) {
  return createSession(characterIndex, chatIndex, name);
}

export function selectBtwSession(chat: Chat, sessionId: string) {
  if (!chat.btwSessions?.some((session) => session.id === sessionId)) return;
  chat.activeBtwSessionId = sessionId;
  markBtwDirty(chat);
}

export function deleteBtwSession(chat: Chat, sessionId: string) {
  chat.btwSessions = (chat.btwSessions ?? []).filter(
    (session) => session.id !== sessionId,
  );
  if (chat.activeBtwSessionId === sessionId) {
    chat.activeBtwSessionId = chat.btwSessions.at(-1)?.id;
  }

  markBtwDirty(chat);
}

export function updateBtwSessionConfig(
  chat: Chat,
  session: BtwSession,
  patch: Partial<BtwSessionConfig>,
) {
  session.config = {
    ...session.config,
    ...patch,
    moduleIds: patch.moduleIds
      ? [...patch.moduleIds]
      : session.config.moduleIds,
    toggleValues: patch.toggleValues
      ? { ...patch.toggleValues }
      : session.config.toggleValues,
  };
  markBtwDirty(chat, session);
}

export function renameBtwSession(
  chat: Chat,
  session: BtwSession,
  name: string,
) {
  const trimmed = name.trim();
  if (!trimmed) return;
  session.name = trimmed.slice(0, 80);
  markBtwDirty(chat, session);
}

export function closeBtwPanel() {
  closeBtwSidebar();
}

export function cancelBtwGeneration(sessionId: string) {
  const controller = controllers.get(sessionId);
  controller?.abort();
}

const controllers = new Map<string, AbortController>();

export async function sendBtwMessage(
  characterIndex: number,
  chatIndex: number,
  sessionId: string,
  text: string,
) {
  const trimmed = text.trim();
  if (!trimmed || btwRuntime.generating[sessionId]) return;
  await preLoadChat({ full: true });
  const target = await resolveBtwTarget(characterIndex, chatIndex);
  if (!target) throw new Error("BTW session not found");
  const { room, chat: parent } = target;
  const session = parent.btwSessions?.find((item) => item.id === sessionId);
  if (!session) throw new Error("BTW session not found");

  const userMessage: Message = {
    role: "user",
    data: trimmed,
    time: Date.now(),
    chatId: v4(),
  };
  const assistantMessageDraft: Message = {
    role: "char",
    data: "",
    time: Date.now(),
    chatId: v4(),
  };
  if (session.messages.length === 0 && session.name.startsWith("BTW ")) {
    session.name = trimmed.replace(/\s+/g, " ").slice(0, 48);
  }

  session.messages.push(userMessage, assistantMessageDraft);
  // Objects inserted into a Svelte deep-state array are proxied. Keep mutating
  // the stored proxy so streaming chunks are rendered and persisted.
  const assistantMessage = session.messages.at(-1)!;
  markBtwDirty(parent, session);

  const controller = new AbortController();
  controllers.set(sessionId, controller);
  btwRuntime.generating[sessionId] = true;
  delete btwRuntime.errors[sessionId];

  try {
    const sql = await getSqlStorage();
    const activePresetData = await loadActivePresetData(sql);
    const baseMessages = parent.message.slice(0, session.baseMessageCount);
    const findCharacter = await createCharacterLookup(room, sql);
    const currentChar = resolveBtwSpeaker(room, baseMessages, findCharacter);
    const syntheticChat = createSyntheticChat(
      parent,
      session,
      assistantMessage.chatId!,
    );
    await syncBtwToggleValues(characterIndex, parent, session);
    const preset = await loadPromptPreset(session.config.promptPresetId);
    const generation = promptOverridesFromPreset(
      preset,
      session.config,
      activePresetData.settings,
    );
    const tokenizer = new ChatTokenizer(
      activePresetData.settings.aiModel.startsWith("gpt") ? 5 : 3,
      activePresetData.settings.aiModel.startsWith("gpt")
        ? "noName"
        : "name",
    );
    const prompt = await buildGenerationPrompt({
      currentChar,
      currentChat: syntheticChat,
      nowChatroom: room,
      tokenizer,
      maxContextTokens: activePresetData.settings.maxContext,
      selectedChar: characterIndex,
      selectedChat: chatIndex,
      stageTimings: createStageTimings(),
      promptInfo: buildPromptInfo(preset, session),
      findCharacter,
      throwError: (error) => {
        throw new Error(error);
      },
      chatTarget: {
        characterId: room.chaId,
        chatId: parent.id!,
        globalVariables: generation.chatVariables,
      },
      generation,
    });
    if (!prompt.ok) throw new Error("BTW prompt generation stopped");

    const runtime = await createLocalChatGenerationRuntime(tokenizer);
    const plan =
      (await tryCreateNodeChatGenerationPlan({
        formated: prompt.formated,
        maxContextTokens: activePresetData.settings.maxContext,
        tokenizer,
        runtime,
      })) ??
      (await createChatGenerationPlan(runtime, {
        formated: prompt.formated,
        maxContextTokens: activePresetData.settings.maxContext,
      }));
    if (!plan.ok) {
      throw new Error("BTW context is too large for the current model");
    }

    const response = await executeChatModelRequest(
      runtime,
      {
        plan,
        biases: prompt.biases,
        triggerTarget: {
          characterId: room.chaId,
          chatId: parent.id!,
        },
        currentChar,
        isGroupChat: room.type === "group",
        escape: room.type === "character" && room.escapeOutput,
        speakerId: currentChar.chaId,
      },
      controller.signal,
    );
    const result = await consumeBtwResponse(
      response,
      controller.signal,
      (chunk) => {
        assistantMessage.data = chunk;
        session.updatedAt = Date.now();
      },
    );
    assistantMessage.data = result.trim();
    assistantMessage.generationInfo = {
      model: response.model ?? plan.generationModel,
      generationId: plan.generationId,
      inputTokens: plan.inputTokens,
      outputTokens: plan.outputTokens,
      maxContext: activePresetData.settings.maxContext,
    };
    if (session.config.pluginsEnabled) {
      await runChatOutputListeners(
        currentChar,
        { ...syntheticChat, message: session.messages },
        characterIndex,
        chatIndex,
        session.messages.length - 1,
      );
    }

    markBtwDirty(parent, session);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      if (!assistantMessage.data) {
        assistantMessage.data = "[BTW generation cancelled]";
      }
    } else {
      const message = error instanceof Error ? error.message : String(error);
      btwRuntime.errors[sessionId] = message;
      assistantMessage.data = assistantMessage.data || `[BTW error] ${message}`;
      console.error("[BTW] generation failed", error);
    }
    markBtwDirty(parent, session);
  } finally {
    controllers.delete(sessionId);
    btwRuntime.generating[sessionId] = false;
  }
}

export async function openBtwPanel(
  characterIndex: number,
  chatIndex: number,
  question = "",
) {
  await preLoadChat({ full: true });
  const chat = await activeChat(characterIndex, chatIndex);
  if (!chat) throw new Error("BTW target chat not found");
  showBtwSidebar(characterIndex, chatIndex);

  let session: BtwSession | undefined;
  if (question.trim()) {
    session = await createSession(characterIndex, chatIndex, question);
  } else {
    session = chat.btwSessions?.find(
      (item) => item.id === chat.activeBtwSessionId,
    );
    session ??= chat.btwSessions?.at(-1);
    session ??= await createSession(characterIndex, chatIndex);
    chat.activeBtwSessionId = session.id;
    markBtwDirty(chat);
  }
  if (question.trim()) {
    void sendBtwMessage(characterIndex, chatIndex, session.id, question);
  }

  return session;
}

export { btwRuntime } from "./btwRuntime.svelte";
