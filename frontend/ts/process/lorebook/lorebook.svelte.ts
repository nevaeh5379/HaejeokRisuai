import { SvelteMap, SvelteSet } from "svelte/reactivity";
import {
  loadChatVarTarget,
  type ChatVarTarget,
} from "../../parser/chatVar.svelte";
import type { Message } from "@risuai/protocol/domain/database.ts";
import type { CharacterFields as CharacterFieldMap } from "@risuai/protocol/domain/character.ts";
import { CHARACTER_KEYS } from "@risuai/protocol/domain/character.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { loadChatDataForTarget } from "../coldstorage/coldstorage.svelte";
import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
import { getUserName } from "../../util/util";
import { safeStructuredClone } from "../../util/polyfill";
import { getModuleLorebooks } from "../modules/modules";
import { v4 } from "uuid";
import {
  applyServerRecursiveLore,
  finalizeLoreActives,
  runLoreActivationLoop,
  type ActivationContext,
} from "./lorebookActivation";
import { toModuleCharacter } from "./lorebookCharacter";
import {
  prepareServerLoreMatches,
  prepareServerRecursiveLore,
} from "./lorebookMatching";
import type {
  LoreChat,
  LoreMatchLog,
  LoreMatchResult,
  LorePromptContext,
  LoreTargetCharacter,
  RecursivePromptEntry,
} from "./lorebookPromptTypes";

export {
  importLoreBook,
  exportLoreBook,
  convertExternalLorebook,
  type CCLorebook,
} from "./lorebookTransfer";

const CHARACTER_READ_KEYS: [
  keyof CharacterFieldMap,
  ...(keyof CharacterFieldMap)[],
] = [CHARACTER_KEYS[0], ...CHARACTER_KEYS.slice(1)];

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

export async function addLorebook(type: number) {
  const sql = await getSqlStorage();
  const chaId = activeSelection.chaId;
  if (!chaId) return;
  if (type === 0) {
    const char = await sql.character.read(chaId, "globalLore");
    const globalLore = [...char.globalLore];
    globalLore.push({
      key: "",
      comment: `New Lore ${globalLore.length + 1}`,
      content: "",
      mode: "normal",
      insertorder: 100,
      alwaysActive: false,
      secondkey: "",
      selective: false,
    });
    await sql.character.update(chaId, { globalLore });
  } else {
    const chatId = activeSelection.chatId;
    if (!chatId) return;
    const chat = await sql.chat.read(chatId, "localLore");
    const localLore = [...chat.localLore];
    localLore.push({
      key: "",
      comment: `New Lore ${localLore.length + 1}`,
      content: "",
      mode: "normal",
      insertorder: 100,
      alwaysActive: false,
      secondkey: "",
      selective: false,
    });
    await sql.chat.update(chatId, { localLore });
  }
}

export async function addLorebookFolder(type: number) {
  const sql = await getSqlStorage();
  const chaId = activeSelection.chaId;
  if (!chaId) return;
  const id = v4();
  if (type === 0) {
    const char = await sql.character.read(chaId, "globalLore");
    const globalLore = [...char.globalLore];
    globalLore.push({
      key: "\uf000folder:" + id,
      comment: `New Folder`,
      content: "",
      mode: "folder",
      insertorder: 100,
      alwaysActive: false,
      secondkey: "",
      selective: false,
    });
    await sql.character.update(chaId, { globalLore });
  } else {
    const chatId = activeSelection.chatId;
    if (!chatId) return;
    const chat = await sql.chat.read(chatId, "localLore");
    const localLore = [...chat.localLore];
    localLore.push({
      key: "\uf000folder:" + id,
      comment: `New Folder`,
      content: "",
      mode: "folder",
      insertorder: 100,
      alwaysActive: false,
      secondkey: "",
      selective: false,
    });
    await sql.chat.update(chatId, { localLore });
  }
}

/**
 * Loads the target character and chat for lorebook evaluation.
 * 로어북 평가를 위한 대상 캐릭터와 채팅을 불러옵니다.
 *
 * @param target - Optional explicit chat target. 선택적 명시 채팅 대상입니다.
 * @returns Resolved character and chat rows. 해석된 캐릭터와 채팅 행입니다.
 */
async function loadLoreTarget(
  target: ChatExecutionTarget | undefined,
): Promise<{ char: LoreTargetCharacter | null; chat: LoreChat | null }> {
  const activeChaId = activeSelection.chaId;
  const activeChatId = activeSelection.chatId;
  const targetActive =
    !target ||
    (target.characterId === activeChaId && target.chatId === activeChatId);
  if (!targetActive) {
    const data = await loadChatDataForTarget(
      target.characterId,
      target.chatId,
    );
    if (!data) return { char: null, chat: null };
    return {
      char: data.characterFields,
      chat: data.chatFields
        ? { ...data.chatFields, message: data.messages }
        : null,
    };
  }
  if (!activeChaId || !activeChatId) return { char: null, chat: null };
  const sql = await getSqlStorage();
  const [charFields, chatFields, messages] = await Promise.all([
    sql.character.read(activeChaId, ...CHARACTER_READ_KEYS).catch(() => null),
    sql.chat.read(activeChatId, ...CHAT_READ_KEYS).catch(() => null),
    sql.message
      .list(activeChatId, { mode: "full" })
      .catch((): Message[] => []),
  ]);
  return {
    char: charFields ?? null,
    chat: chatFields ? { ...chatFields, message: messages } : null,
  };
}

/**
 * Loads character display names referenced by chat messages.
 * 채팅 메시지가 참조하는 캐릭터 표시 이름을 불러옵니다.
 *
 * @param messages - Chat messages to inspect. 검사할 채팅 메시지입니다.
 * @returns Map of character IDs to names. 캐릭터 ID에서 이름으로의 맵입니다.
 */
async function loadCharacterNames(
  messages: Message[],
): Promise<Map<string, string>> {
  const sayingIds = new SvelteSet<string>();
  for (const message of messages) {
    if (message.saying) sayingIds.add(message.saying);
  }
  const characterNamesById = new SvelteMap<string, string>();
  if (sayingIds.size === 0) return characterNamesById;
  const sql = await getSqlStorage();
  const namedCharacters = await sql.character
    .readMany([...sayingIds], ["name"])
    .catch(() => []);
  for (const namedCharacter of namedCharacters) {
    characterNamesById.set(namedCharacter.chaId, namedCharacter.name);
  }
  return characterNamesById;
}

type LoreGenerationArg = {
  chat?: LoreChat;
  moduleIds?: string[];
  chatVariables?: Record<string, string>;
  readOnly?: boolean;
};

/**
 * Resolves the stored character and chat rows for a lorebook evaluation.
 * 로어북 평가를 위한 저장된 캐릭터 및 채팅 행을 해석합니다.
 *
 * @param target - Optional explicit chat target. 선택적 명시 채팅 대상입니다.
 * @returns Resolved character and chat rows. 해석된 캐릭터와 채팅 행입니다.
 */
async function resolvePromptTarget(
  target: ChatExecutionTarget | undefined,
): Promise<{ targetChar: LoreTargetCharacter; resolvedChat: LoreChat }> {
  const loaded = await loadLoreTarget(target);
  const errorMessage = target
    ? `Chat target not found: ${target.characterId}/${target.chatId}`
    : "No chat is selected";
  if (!loaded.char) throw new Error(errorMessage);
  const resolvedChat = loaded.chat;
  if (!resolvedChat?.id) throw new Error(errorMessage);
  return { targetChar: loaded.char, resolvedChat };
}

/**
 * Loads chat variables, user name, and module lorebooks for a prompt.
 * 프롬프트에 대한 채팅 변수, 사용자 이름, 모듈 로어북을 불러옵니다.
 *
 * @param target - Optional explicit chat target. 선택적 명시 채팅 대상입니다.
 * @param generation - Optional generation overrides. 선택적 생성 재정의입니다.
 * @param targetChar - Resolved target character. 해석된 대상 캐릭터입니다.
 * @param resolvedChat - Resolved chat row. 해석된 채팅 행입니다.
 * @returns Prompt source values. 프롬프트 소스 값입니다.
 */
async function buildPromptSource(
  target: ChatExecutionTarget | undefined,
  generation: LoreGenerationArg | undefined,
  targetChar: LoreTargetCharacter,
  resolvedChat: LoreChat,
) {
  const sourceChat = generation?.chat ?? resolvedChat;
  const chatVarTarget: ChatVarTarget = await loadChatVarTarget(
    {
      ...(target ?? {}),
      characterId: targetChar.chaId,
      chatId: resolvedChat.id,
      authorNoteContent: target?.authorNoteContent,
      globalVariables: generation?.chatVariables ?? target?.globalVariables,
    },
    {
      character: { defaultVariables: targetChar.defaultVariables },
      chat: sourceChat,
    },
  );
  const userName = await getUserName(chatVarTarget);
  const moduleLorebook = await getModuleLorebooks(
    toModuleCharacter(targetChar),
    generation?.moduleIds,
  );
  return { sourceChat, chatVarTarget, userName, moduleLorebook };
}

/**
 * Loads depth and token budget settings for lorebook evaluation.
 * 로어북 평가를 위한 깊이 및 토큰 예산 설정을 불러옵니다.
 *
 * @param targetChar - Resolved target character. 해석된 대상 캐릭터입니다.
 * @returns Resolved lore depth and token budget. 해석된 로어 깊이와 토큰 예산입니다.
 */
async function loadLorePromptSettings(
  targetChar: LoreTargetCharacter,
): Promise<{ loreDepth: number; loreToken: number }> {
  const sql = await getSqlStorage();
  const globalSettings = await sql.setting.getMany([
    "loreBookDepth",
    "loreBookToken",
  ]);
  return {
    loreDepth:
      targetChar.loreSettings?.scanDepth ?? globalSettings.loreBookDepth ?? 5,
    loreToken:
      targetChar.loreSettings?.tokenBudget ?? globalSettings.loreBookToken ?? 800,
  };
}

/**
 * Creates the message display name resolver for lore matching.
 * 로어 매칭을 위한 메시지 표시 이름 해석자를 생성합니다.
 *
 * @param targetChar - Resolved target character. 해석된 대상 캐릭터입니다.
 * @param currentChat - Current chat messages. 현재 채팅 메시지입니다.
 * @returns Display name resolver function. 표시 이름 해석 함수입니다.
 */
async function createDisplayNameResolver(
  targetChar: LoreTargetCharacter,
  currentChat: Message[],
): Promise<(msg: Message) => string> {
  const characterNamesById = await loadCharacterNames(currentChat);
  return (msg: Message) => {
    if (msg.name) return msg.name;
    if (msg.saying) {
      const found = characterNamesById.get(msg.saying);
      if (found) return found;
    }
    return targetChar.name;
  };
}

/**
 * Builds the immutable prompt context for a lorebook evaluation.
 * 로어북 평가를 위한 불변 프롬프트 컨텍스트를 생성합니다.
 *
 * @param target - Optional explicit chat target. 선택적 명시 채팅 대상입니다.
 * @param generation - Optional generation overrides. 선택적 생성 재정의입니다.
 * @returns Prompt context plus match log. 프롬프트 컨텍스트와 매치 로그입니다.
 */
async function buildLorePromptContext(
  target: ChatExecutionTarget | undefined,
  generation: LoreGenerationArg | undefined,
): Promise<{ ctx: LorePromptContext; matchLog: LoreMatchLog[] }> {
  const { targetChar, resolvedChat } = await resolvePromptTarget(target);
  const source = await buildPromptSource(
    target,
    generation,
    targetChar,
    resolvedChat,
  );
  const currentChat = source.sourceChat.message;
  const fullLore = safeStructuredClone(
    targetChar.globalLore.concat(source.sourceChat.localLore, source.moduleLorebook),
  );
  const { loreDepth, loreToken } = await loadLorePromptSettings(targetChar);
  const resolveMessageDisplayName = await createDisplayNameResolver(
    targetChar,
    currentChat,
  );
  return {
    matchLog: [],
    ctx: {
      targetChar,
      sourceChat: source.sourceChat,
      chatVarTarget: source.chatVarTarget,
      userName: source.userName,
      moduleLorebook: source.moduleLorebook,
      fullLore,
      currentChat,
      loreDepth,
      loreToken,
      fullWordMatchingSetting:
        targetChar.loreSettings?.fullWordMatching ?? false,
      chatLength: currentChat.length + 1, //includes first message
      recursiveScanning: targetChar.loreSettings?.recursiveScanning ?? true,
      readOnly: generation?.readOnly ?? false,
      resolveMessageDisplayName,
    },
  };
}

/**
 * Runs server-side lore resolution when available.
 * 가능한 경우 서버 측 로어 해석을 실행합니다.
 *
 * @param ctx - Prompt context. 프롬프트 컨텍스트입니다.
 * @returns Server recursive result and precomputed map. 서버 재귀 결과와 사전 계산 맵입니다.
 */
async function resolveServerLore(ctx: LorePromptContext): Promise<{
  serverRecursiveLore: Awaited<ReturnType<typeof prepareServerRecursiveLore>>;
  precomputed: Map<string, LoreMatchResult> | null;
}> {
  const serverRecursiveLore = await prepareServerRecursiveLore({
    fullLore: ctx.fullLore,
    recursiveScanning: ctx.recursiveScanning,
    loreDepth: ctx.loreDepth,
    fullWordMatchingSetting: ctx.fullWordMatchingSetting,
    chatLength: ctx.chatLength,
    fmIndex: ctx.sourceChat.fmIndex ?? -1,
    currentChat: ctx.currentChat,
    userName: ctx.userName,
    charName: ctx.targetChar.name,
    resolveMessageDisplayName: ctx.resolveMessageDisplayName,
  });
  if (serverRecursiveLore) return { serverRecursiveLore, precomputed: null };
  const precomputed = await prepareServerLoreMatches({
    fullLore: ctx.fullLore,
    recursiveScanning: ctx.recursiveScanning,
    loreDepth: ctx.loreDepth,
    fullWordMatchingSetting: ctx.fullWordMatchingSetting,
    currentChat: ctx.currentChat,
    userName: ctx.userName,
    charName: ctx.targetChar.name,
    resolveMessageDisplayName: ctx.resolveMessageDisplayName,
  });
  return { serverRecursiveLore: null, precomputed };
}

export async function loadLoreBookV3Prompt(
  target?: ChatExecutionTarget,
  generation?: {
    chat?: LoreChat;
    moduleIds?: string[];
    chatVariables?: Record<string, string>;
    /**
     * Evaluates historical illustration lore without writing persistent activation chat variables.
     *
     * 한국어: 활성화 관련 영구 채팅 변수를 기록하지 않고 과거 삽화 장면의 로어를 평가하는 옵션.
     */
    readOnly?: boolean;
  },
) {
  const { ctx, matchLog } = await buildLorePromptContext(target, generation);
  const { serverRecursiveLore, precomputed } = await resolveServerLore(ctx);
  const recursivePrompt: RecursivePromptEntry[] = [];
  const activationContext: ActivationContext = {
    ...ctx,
    precomputed,
    matchLog,
    recursivePrompt,
    activeTokenTexts: [],
    actives: [],
    activatedIndexes: [],
  };
  if (serverRecursiveLore) {
    applyServerRecursiveLore(serverRecursiveLore, activationContext);
  }
  runLoreActivationLoop(
    ctx.fullLore,
    activationContext,
    !serverRecursiveLore,
  );
  const actives = await finalizeLoreActives(
    activationContext.actives,
    activationContext.activeTokenTexts,
    ctx.loreToken,
  );
  return {
    actives,
    matchLog: activationContext.matchLog,
  };
}
