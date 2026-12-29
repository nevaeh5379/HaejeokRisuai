import { SvelteMap } from "svelte/reactivity";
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
import { CHARACTER_KEYS } from "@risuai/protocol/domain/character.ts";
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
import { toLegacyCharacter } from "../../plugins/legacyObjects";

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
import { loadChatMessages } from "src/ts/storage/sql/messagePersistence";
import { preLoadChat } from "../coldstorage/coldstorage.svelte";
import { getModules, getModuleToggles } from "../modules/modules";
import { getGlobalChatVar } from "../../parser/chatVar.svelte";
import { parseToggleSyntax } from "../../util/util";
import { findCharacterIndexbyId } from "../../character/lookup";
import { createBlankChar } from "../../character/defaults";
import { ChatTokenizer } from "../../tokenizer/tokenizer";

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
  "id", "characterId", "position", "lastDate", "activeBranchId", "note",
  "globalAuthorNoteId", "name", "localLore", "sdData", "supaMemoryData",
  "hypaV2Data", "lastMemory", "suggestMessages", "isStreaming",
  "activeStreamingDisplayOptimizationMode", "scriptstate", "modules",
  "bindedPersona", "fmIndex", "hypaV3Data", "folderId", "bookmarks",
  "useLocallySetGlobalVariables", "GLGlobalVariables", "onboardingDone",
  "btwSessions", "activeBtwSessionId",
];

type SqlStorage = Awaited<ReturnType<typeof getSqlStorage>>;

const ALL_PRESET_READ_KEYS: [keyof PresetFields, ...(keyof PresetFields)[]] = [
  "id", "position", "name", "image", ...PRESET_SETTING_KEYS,
];

type ActivePresetData = Awaited<ReturnType<typeof loadActivePresetData>>;

async function loadActivePresetData(sql: SqlStorage) {
  const active = await sql.preset.active.get();
  let targetId: string | null = active?.id ?? null;
  if (!targetId) {
    const first = await sql.preset.list({ offset: 0, limit: 1 });
    targetId = first.at(0)?.id ?? null;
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
    name: raw.name,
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
    name: raw.name,
    image: raw.image ?? "",
  };
}

/**
 * Loads the full character or group room row by ID directly from SQL storage.
 * ID로 전체 캐릭터 또는 그룹 방 행을 SQL 저장소에서 직접 불러옴.
 *
 * @param chaId - Character or group ID to read. 조회할 캐릭터 또는 그룹 ID.
 * @param sql - SQL storage instance. SQL 저장소 인스턴스.
 * @returns Character or group room, or `null` when missing. 캐릭터 또는 그룹 방, 없으면 `null`.
 */
async function loadRoomByChaId(
  chaId: string,
  sql: SqlStorage,
): Promise<character | groupChat | null> {
  try {
    const fields = await sql.character.read(chaId, ...CHARACTER_READ_KEYS);
    return toLegacyCharacter(fields, [], [], 0);
  } catch {
    try {
      const fields = await sql.group.read(chaId, ...GROUP_READ_KEYS);
      return toGroupRoom(fields);
    } catch {
      return null;
    }
  }
}

/**
 * Loads persisted chat fields together with all messages from SQL storage.
 * 저장된 채팅 필드와 전체 메시지를 SQL 저장소에서 함께 불러옴.
 *
 * @param chatId - Chat ID to read. 조회할 채팅 ID.
 * @param sql - SQL storage instance. SQL 저장소 인스턴스.
 * @returns Chat view including its message list. 메시지 목록을 포함한 채팅 뷰.
 */
async function loadChatView(chatId: string, sql: SqlStorage): Promise<Chat> {
  const [chatFields, messages] = await Promise.all([
    sql.chat.read(chatId, ...CHAT_READ_KEYS),
    loadChatMessages(sql, chatId),
  ]);
  return { ...chatFields, message: messages };
}

/**
 * Builds a synchronous per-session character lookup without retaining a global cache.
 * 전역 캐시 없이 세션별 동기 캐릭터 조회 함수를 구성함.
 *
 * @param room - Active character or group room. 활성 캐릭터 또는 그룹 방.
 * @param sql - SQL storage instance. SQL 저장소 인스턴스.
 * @returns Synchronous lookup returning a blank character for unknown IDs. 알 수 없는 ID에 빈 캐릭터를 반환하는 동기 조회 함수.
 */
async function createCharacterLookup(
  room: character | groupChat,
  sql: SqlStorage,
): Promise<(id: string) => character> {
  const cache = new SvelteMap<string, character>();
  if (room.type !== "group") {
    cache.set(room.chaId, room);
  } else {
    for (const id of [...new Set(room.characters.filter(Boolean))]) {
      try {
        const fields = await sql.character.read(id, ...CHARACTER_READ_KEYS);
        cache.set(id, toLegacyCharacter(fields, [], [], 0));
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
  type ChatGenerationPlan,
  type ChatGenerationRuntime,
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
    stage1Start: 0, stage2Start: 0, stage3Start: 0, stage4Start: 0,
    stage1Duration: 0, stage2Duration: 0, stage3Duration: 0, stage4Duration: 0,
  };
}

/**
 * Resolves BTW coordinates against the resident active character/chat.
 * 활성 캐릭터 및 채팅에 대해 BTW 좌표를 해석함.
 *
 * @param characterIndex - Character list index the BTW flow was opened with.
 * BTW 흐름이 열릴 때의 캐릭터 목록 인덱스.
 * @param chatIndex - Active chat index the BTW flow was opened with.
 * BTW 흐름이 열릴 때의 활성 채팅 인덱스.
 * @returns The resident room and a live chat view, or `null` when the
 * coordinates no longer match the active selection. 좌표가 활성 선택과
 * 더 이상 일치하지 않으면 `null`.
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
 * 활성 프리셋 레코드를 이식 가능한 봇 프리셋 대체 값으로 변환함.
 *
 * @param active - Loaded active preset metadata and settings.
 * 불러온 활성 프리셋 메타데이터와 설정.
 * @returns Portable preset fallback. 이식 가능한 프리셋 대체 값.
 */
function activeAsBotPreset(active: ActivePresetData): botPreset {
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
    // 측면 세션은 Lua/시작/출력 트리거를 통해 부모 채팅을 변경하면 안 됨.
    suppressTriggers: true,
    // BTW should see the frozen parent context, not mutate/refresh long-term memory.
    // BTW는 고정된 부모 컨텍스트를 봐야지 장기 기억을 변경/갱신하면 안 됨.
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
  if (lastSpeaker) return findCharacter(lastSpeaker);
  for (let index = 0; index < room.characters.length; index++) {
    if (room.characterActive[index] === false) continue;
    return findCharacter(room.characters[index]);
  }
  throw new Error("BTW could not resolve a speaker for this group chat");
}

function createSyntheticChat(
  parent: Chat,
  session: BtwSession,
  pendingAssistantId: string,
) {
  const synthetic = safeStructuredClone(parent);
  synthetic.id = `${parent.id}:btw:${session.id}`;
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

const NON_VALUE_TOGGLE_TYPES: readonly string[] = ["group", "groupEnd", "divider", "caption"];

function isValueToggle(toggle: BtwToggleDefinition): boolean {
  if (!toggle.key) return false;
  return !NON_VALUE_TOGGLE_TYPES.includes(toggle.type ?? "");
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
    if (!isValueToggle(toggle)) continue;
    const key = `toggle_${toggle.key}`;
    if (!(key in next)) {
      next[key] = "";
      changed = true;
    }
  }
  if (changed) updateBtwSessionConfig(chat, session, { toggleValues: next });
  return definitions;
}

/**
 * Collects initial `toggle_*` values for a new session from global chat vars.
 * 새 세션의 초기 `toggle_*` 값을 전역 채팅 변수에서 수집함.
 *
 * @param room - Active character or group room. 활성 캐릭터 또는 그룹 방.
 * @param chatId - Parent chat ID. 부모 채팅 ID.
 * @param definitions - Parsed toggle definitions. 파싱된 토글 정의.
 * @returns Toggle key-value record. 토글 키-값 레코드.
 */
function collectToggleValues(
  room: character | groupChat,
  chatId: string,
  definitions: BtwToggleDefinition[],
): Record<string, string> {
  const toggleValues: Record<string, string> = {};
  for (const toggle of definitions) {
    if (!isValueToggle(toggle)) continue;
    const key = `toggle_${toggle.key}`;
    const value = getGlobalChatVar(key, { characterId: room.chaId, chatId });
    toggleValues[key] = value === "null" ? "" : value;
  }
  return toggleValues;
}

/**
 * Resolves the display name for a new session: an explicit name when given,
 * otherwise an auto-incremented `BTW n` label.
 *
 * 새 세션의 표시 이름을 결정함. 이름이 주어지면 사용하고, 그렇지 않으면
 * 자동 증가하는 `BTW n` 레이블을 사용함.
 *
 * @param name - Explicit session name, if any. 명시된 세션 이름(없을 수 있음).
 * @param chat - Parent chat whose session count drives the fallback. 대체값의 세션 개수를 결정하는 부모 채팅.
 * @returns Session name. 세션 이름.
 */
function resolveSessionName(name: string | undefined, chat: Chat): string {
  return name?.trim().slice(0, 48) || `BTW ${(chat.btwSessions?.length ?? 0) + 1}`;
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
  const toggleValues = collectToggleValues(room, chat.id, toggleDefinitions);
  const now = Date.now();
  const session: BtwSession = {
    id: v4(),
    name: resolveSessionName(name, chat),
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

const controllers = new SvelteMap<string, AbortController>();

interface BtwTurn { assistantMessage: Message; assistantId: string; }

interface BtwRunContext {
  room: character | groupChat; parent: Chat; session: BtwSession;
  assistantMessage: Message; assistantId: string;
  characterIndex: number; chatIndex: number;
}

interface BtwPromptAssets {
  currentChar: character; syntheticChat: Chat;
  preset: botPreset | undefined; generation: ChatGenerationOverrides;
  tokenizer: ChatTokenizer; activePresetData: ActivePresetData;
  findCharacter: (id: string) => character;
}

type BuildPromptOutcome = Awaited<ReturnType<typeof buildGenerationPrompt>>;
type OkPrompt = Extract<BuildPromptOutcome, { ok: true }>;

interface BtwPlanAssets {
  runtime: ChatGenerationRuntime<character, ChatModelResponse>;
  plan: Extract<ChatGenerationPlan, { ok: true }>;
}

interface BtwGenerationBundle { assets: BtwPromptAssets; prompt: OkPrompt; plan: BtwPlanAssets; }

/**
 * Appends the user question and an empty assistant placeholder to the session,
 * auto-naming freshly created sessions after the first question, and returns
 * the stored assistant proxy for streaming updates.
 *
 * 세션에 사용자 질문과 빈 어시스턴트 자리표시자를 추가하고, 새로 만든 세션은
 * 첫 질문으로 자동 이름 지정한 뒤, 스트리밍 갱신을 위해 저장된 어시스턴트
 * 프록시를 반환함.
 *
 * @param parent - Parent chat being branched. 분기되는 부모 채팅.
 * @param session - BTW session receiving the turn. 턴을 받을 BTW 세션.
 * @param text - Trimmed user question. 정리된 사용자 질문.
 * @returns Assistant proxy and its pre-generated chat ID. 어시스턴트 프록시와 미리 생성된 채팅 ID.
 */
function pushBtwUserTurn(
  parent: Chat,
  session: BtwSession,
  text: string,
): BtwTurn {
  const assistantId = v4();
  const userMessage: Message = {
    illustrations: [],
    role: "user",
    data: text,
    saying: "",
    time: Date.now(),
    chatId: v4(),
    generationInfo: {},
    promptInfo: {},
    name: "",
    otherUser: false,
    disabled: false,
    isComment: false,
  };
  const assistantDraft: Message = {
    illustrations: [],
    role: "char",
    data: "",
    saying: "",
    time: Date.now(),
    chatId: assistantId,
    generationInfo: {},
    promptInfo: {},
    name: "",
    otherUser: false,
    disabled: false,
    isComment: false,
  };
  if (session.messages.length === 0 && session.name.startsWith("BTW ")) {
    session.name = text.replace(/\s+/g, " ").slice(0, 48);
  }
  session.messages.push(userMessage, assistantDraft);
  markBtwDirty(parent, session);
  // Objects inserted into a Svelte deep-state array are proxied. Keep mutating
  // the stored proxy so streaming chunks are rendered and persisted.
  // Svelte 깊은 상태 배열에 삽입된 객체는 프록시로 감싸짐. 스트리밍
  // 청크가 렌더링되고 저장되도록 저장된 프록시를 계속 변경할 것.
  const assistantMessage = session.messages[session.messages.length - 1];
  return { assistantMessage, assistantId };
}

/**
 * Loads everything a BTW generation needs: speaker, synthetic chat, preset
 * overrides, and tokenizer.
 *
 * BTW 생성에 필요한 모든 것(화자, 합성 채팅, 프리셋 재정의, 토크나이저)을
 * 불러옴.
 *
 * @param ctx - Run context. 실행 컨텍스트.
 * @param sql - SQL storage instance. SQL 저장소 인스턴스.
 * @returns Prompt assets. 프롬프트 자산.
 */
async function prepareBtwGeneration(
  ctx: BtwRunContext,
  sql: SqlStorage,
): Promise<BtwPromptAssets> {
  const baseMessages = ctx.parent.message.slice(
    0,
    ctx.session.baseMessageCount,
  );
  const findCharacter = await createCharacterLookup(ctx.room, sql);
  const currentChar = resolveBtwSpeaker(ctx.room, baseMessages, findCharacter);
  const syntheticChat = createSyntheticChat(
    ctx.parent,
    ctx.session,
    ctx.assistantId,
  );
  await syncBtwToggleValues(ctx.characterIndex, ctx.parent, ctx.session);
  const activePresetData = await loadActivePresetData(sql);
  const preset = await loadPromptPreset(ctx.session.config.promptPresetId);
  const generation = promptOverridesFromPreset(
    preset,
    ctx.session.config,
    activePresetData.settings,
  );
  const isGpt = activePresetData.settings.aiModel.startsWith("gpt");
  const tokenizer = new ChatTokenizer(isGpt ? 5 : 3, isGpt ? "noName" : "name");
  return {
    currentChar,
    syntheticChat,
    preset,
    generation,
    tokenizer,
    activePresetData,
    findCharacter,
  };
}

/**
 * Builds the generation prompt for a BTW turn, rejecting stopped generations.
 *
 * BTW 턴의 생성 프롬프트를 만들고 중단된 생성을 거부함.
 *
 * @param assets - Prompt assets. 프롬프트 자산.
 * @param ctx - Run context. 실행 컨텍스트.
 * @returns The successful prompt result. 성공한 프롬프트 결과.
 */
async function createBtwPrompt(
  assets: BtwPromptAssets,
  ctx: BtwRunContext,
): Promise<OkPrompt> {
  const prompt = await buildGenerationPrompt({
    currentChar: assets.currentChar,
    currentChat: assets.syntheticChat,
    nowChatroom: ctx.room,
    tokenizer: assets.tokenizer,
    maxContextTokens: assets.activePresetData.settings.maxContext,
    selectedChar: ctx.characterIndex,
    selectedChat: ctx.chatIndex,
    stageTimings: createStageTimings(),
    promptInfo: buildPromptInfo(assets.preset, ctx.session),
    findCharacter: assets.findCharacter,
    throwError: (error) => {
      throw new Error(error);
    },
    chatTarget: {
      characterId: ctx.room.chaId,
      chatId: ctx.parent.id,
      globalVariables: assets.generation.chatVariables,
    },
    generation: assets.generation,
  });
  if (!prompt.ok) throw new Error("BTW prompt generation stopped");
  return prompt;
}

/**
 * Creates the node or local context plan for a BTW prompt, rejecting prompts
 * that do not fit the model context.
 *
 * BTW 프롬프트에 대해 노드 또는 로컬 컨텍스트 플랜을 만들고 모델 컨텍스트에
 * 맞지 않는 프롬프트를 거부함.
 *
 * @param assets - Prompt assets. 프롬프트 자산.
 * @param prompt - Successful prompt result. 성공한 프롬프트 결과.
 * @returns Runtime and plan. 런타임과 플랜.
 */
async function createBtwPlan(
  assets: BtwPromptAssets,
  prompt: OkPrompt,
): Promise<BtwPlanAssets> {
  const runtime = await createLocalChatGenerationRuntime(assets.tokenizer);
  const plan =
    (await tryCreateNodeChatGenerationPlan({
      formated: prompt.formated,
      maxContextTokens: assets.activePresetData.settings.maxContext,
      tokenizer: assets.tokenizer,
      runtime,
    })) ??
    (await createChatGenerationPlan(runtime, {
      formated: prompt.formated,
      maxContextTokens: assets.activePresetData.settings.maxContext,
    }));
  if (!plan.ok) {
    throw new Error("BTW context is too large for the current model");
  }
  return { runtime, plan };
}

/**
 * Streams the model response into the assistant placeholder, finalizes its
 * generation info, and notifies plugin output listeners when enabled.
 *
 * 모델 응답을 어시스턴트 자리표시자로 스트리밍하고 생성 정보를 확정한 뒤,
 * 활성화된 경우 플러그인 출력 리스너에 알림.
 *
 * @param ctx - Run context. 실행 컨텍스트.
 * @param bundle - Prompt and plan assets. 프롬프트 및 플랜 자산.
 * @param signal - Abort signal. 중단 시그널.
 */
async function streamBtwResponse(
  ctx: BtwRunContext,
  bundle: BtwGenerationBundle,
  signal: AbortSignal,
): Promise<void> {
  const { assets, prompt, plan } = bundle;
  const response = await executeChatModelRequest(
    plan.runtime,
    {
      plan: plan.plan,
      biases: prompt.biases,
      triggerTarget: { characterId: ctx.room.chaId, chatId: ctx.parent.id },
      currentChar: assets.currentChar,
      isGroupChat: ctx.room.type === "group",
      escape: ctx.room.type === "character" && ctx.room.escapeOutput,
      speakerId: assets.currentChar.chaId,
    },
    signal,
  );
  const result = await consumeBtwResponse(response, signal, (chunk) => {
    ctx.assistantMessage.data = chunk;
    ctx.session.updatedAt = Date.now();
  });
  ctx.assistantMessage.data = result.trim();
  ctx.assistantMessage.generationInfo = {
    model: response.model ?? plan.plan.generationModel,
    generationId: plan.plan.generationId,
    inputTokens: plan.plan.inputTokens,
    outputTokens: plan.plan.outputTokens,
    maxContext: assets.activePresetData.settings.maxContext,
  };
  if (ctx.session.config.pluginsEnabled) {
    await runChatOutputListeners(
      assets.currentChar,
      { ...assets.syntheticChat, message: ctx.session.messages },
      ctx.characterIndex,
      ctx.chatIndex,
      ctx.session.messages.length - 1,
    );
  }
}

/**
 * Runs the whole BTW generation flow for one turn and marks the chat dirty.
 *
 * 한 턴에 대한 전체 BTW 생성 흐름을 실행하고 채팅을 더러움 표시함.
 *
 * @param ctx - Run context. 실행 컨텍스트.
 * @param signal - Abort signal. 중단 시그널.
 */
async function runBtwGeneration(
  ctx: BtwRunContext,
  signal: AbortSignal,
): Promise<void> {
  const sql = await getSqlStorage();
  const assets = await prepareBtwGeneration(ctx, sql);
  const prompt = await createBtwPrompt(assets, ctx);
  const plan = await createBtwPlan(assets, prompt);
  await streamBtwResponse(ctx, { assets, prompt, plan }, signal);
  markBtwDirty(ctx.parent, ctx.session);
}

/**
 * Records a generation failure on the assistant placeholder: cancellation
 * writes a placeholder note, other errors surface in the runtime error map.
 *
 * 어시스턴트 자리표시자에 생성 실패를 기록함. 취소는 자리표시자 메모를
 * 쓰고, 다른 오류는 런타임 오류 맵에 드러남.
 *
 * @param sessionId - Session that failed. 실패한 세션.
 * @param assistantMessage - Assistant placeholder. 어시스턴트 자리표시자.
 * @param error - Caught error. 포착된 오류.
 */
function handleBtwGenerationError(
  sessionId: string,
  assistantMessage: Message,
  error: unknown,
): void {
  if (error instanceof DOMException && error.name === "AbortError") {
    if (!assistantMessage.data) {
      assistantMessage.data = "[BTW generation cancelled]";
    }
    return;
  }
  const message = error instanceof Error ? error.message : String(error);
  btwRuntime.errors[sessionId] = message;
  assistantMessage.data = assistantMessage.data || `[BTW error] ${message}`;
  console.error("[BTW] generation failed", error);
}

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
  const session = target.chat.btwSessions?.find(
    (item) => item.id === sessionId,
  );
  if (!session) throw new Error("BTW session not found");

  const turn = pushBtwUserTurn(target.chat, session, trimmed);
  const controller = new AbortController();
  controllers.set(sessionId, controller);
  btwRuntime.generating[sessionId] = true;
  delete btwRuntime.errors[sessionId];

  try {
    await runBtwGeneration(
      {
        room: target.room,
        parent: target.chat,
        session,
        assistantMessage: turn.assistantMessage,
        assistantId: turn.assistantId,
        characterIndex,
        chatIndex,
      },
      controller.signal,
    );
  } catch (error) {
    handleBtwGenerationError(sessionId, turn.assistantMessage, error);
    markBtwDirty(target.chat, session);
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

  const trimmed = question.trim();
  let session: BtwSession;
  if (trimmed) {
    session = await createSession(characterIndex, chatIndex, question);
  } else {
    session =
      chat.btwSessions?.find((item) => item.id === chat.activeBtwSessionId) ??
      chat.btwSessions?.at(-1) ??
      (await createSession(characterIndex, chatIndex));
    chat.activeBtwSessionId = session.id;
    markBtwDirty(chat);
  }
  if (trimmed) {
    void sendBtwMessage(characterIndex, chatIndex, session.id, question);
  }

  return session;
}

export { btwRuntime } from "./btwRuntime.svelte";