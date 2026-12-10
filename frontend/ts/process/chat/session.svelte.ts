import { readNote } from "../../authorNote";
import type {
  groupChat,
  ChatState as Chat,
  MessagePresetInfo,
} from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import { changeToPreset } from "../../storage/presets/presetService";
import { appSettings } from "src/ts/storage/sql/settingsStorage.svelte";
import {
  activeCharacterState,
  getSelectedCharacterId,
  selectCharacterById,
  selectChatById,
} from "src/ts/storage/sql/activeCharacter.svelte";
import {
  getSqlStorage,
  hasSqlStorage,
} from "src/ts/storage/sql/sqlStorageFactory";
import { activePreset, presetMeta } from "../../storage/sql/presetStorage.svelte";
import { alertToast } from "../../alert";
import { language } from "../../../lang";
import { ChatTokenizer } from "../../tokenizer";
import { parseToggleSyntax } from "../../util";
import { findCharacterbyId } from "../../character/lookup";
import { v4 } from "uuid";
import { selectGroupGenerationOrder } from "@risuai/chat-core/group.ts";
import { risuChatParser } from "../scripts";
import { getModuleToggles } from "../modules";
import { pluginV2 } from "../../plugins/plugins.svelte";
import { preLoadChat } from "../coldstorage.svelte";
import { setChatProcessStage } from "./runtimeState";
import {
  connectionOpen,
  peerRevertChat,
  peerSafeCheck,
  peerSync,
} from "../../sync/multiuser";
import type { ChatErrorContext } from "./error.svelte";
import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";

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
   * 생성 시점의 author note 스냅샷을 포함한 실행 대상입니다.
   * Execution target carrying the author note snapshot read for this generation.
   */
  chatTarget: ChatExecutionTarget;
  promptInfo: MessagePresetInfo;
  tokenizer: ChatTokenizer;
  maxContextTokens: number;
  findCharacter: (id: string) => character;
}

export type PrepareChatSessionResult = CompletedChatSession | ReadyChatSession;

function createCharacterLookup() {
  const cache: Record<string, character> = {};
  return (id: string) => {
    if (cache[id]) return cache[id];
    const found = findCharacterbyId(id);
    cache[id] = found;
    return found;
  };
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
  if (chatProcessIndex !== -1 || !appSettings.presetChain) return;
  const names = appSettings.presetChain
    .split(",")
    .map((name) => name.trim());
  const name = names[Math.floor(Math.random() * names.length)];
  const presetIndex = presetMeta.summaries.findIndex(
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
    peerRevertChat();
    throwError(language.otherUserRequesting);
    return false;
  }
  await peerSync();
  setChatProcessStage(chatId, 0);
  return true;
}

function buildPromptInfo(room: character | groupChat): MessagePresetInfo {
  if (!appSettings.promptInfoInsideChat) return {};
  const promptToggles = parseToggleSyntax(
    activePreset.customPromptTemplateToggle + getModuleToggles(room),
  ).flatMap((toggle) => {
    const raw = appSettings.globalChatVariables[`toggle_${toggle.key}`];
    if (toggle.type === "select" || toggle.type === "text") {
      return [{ key: toggle.value, value: toggle.options[raw] }];
    }

    return raw === "1" ? [{ key: toggle.value, value: "ON" }] : [];
  });
  return {
    promptName: presetMeta.activeName ?? "",
    promptToggles,
  };
}

function getGroupOrder(
  room: groupChat,
  findCharacter: (id: string) => character,
) {
  const lastMessage = activeCharacterState.messages.at(-1);
  return selectGroupGenerationOrder({
    candidates: room.characters.map((id, index) => ({
      id,
      name: findCharacter(id)?.name ?? "",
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

async function loadSelectedChat(options: PrepareChatSessionOptions) {
  appSettings.statics.messages += 1;
  if (
    options.targetCharacterId &&
    options.targetCharacterId !== activeCharacterState.id
  ) {
    await selectCharacterById(options.targetCharacterId);
  }
  if (
    options.targetChatId &&
    options.targetChatId !== activeCharacterState.activeChatId
  ) {
    await selectChatById(options.targetChatId);
  }
  const nowChatroom = activeCharacterState.character;
  if (!nowChatroom) return null;

  const selectedChar = getSelectedCharacterId();
  options.errorContext.selectedChar = selectedChar;
  if (hasSqlStorage()) {
    const timestamp = Date.now();
    nowChatroom.lastInteraction = timestamp;
    void getSqlStorage().then((sql) =>
      sql.character
        .update(nowChatroom.chaId, { lastInteraction: timestamp })
        .catch((error) =>
          console.error("[session] Failed to touch interaction:", error),
        ),
    );
  }
  const selectedChat = activeCharacterState.activeChatIndex;
  if (!activeCharacterState.activeChat) return null;
  options.errorContext.selectedChat = selectedChat;
  await preLoadChat({
    full: true,
    generation: pluginV2.chatOutput.size === 0,
  });
  for (const message of activeCharacterState.messages) {
    message.chatId ??= v4();
  }

  return { selectedChar, selectedChat, nowChatroom };
}

async function runGroupGeneration(
  options: PrepareChatSessionOptions,
  room: groupChat,
  calculatedChatTokens: number,
  findCharacter: (id: string) => character,
) {
  for (const entry of getGroupOrder(room, findCharacter)) {
    const result = await options.sendGroupMember({
      chatProcessIndex: entry.index,
      chatAdditonalTokens: calculatedChatTokens,
      signal: options.abortSignal,
    });
    if (!result) return false;
  }
  return true;
}

async function resolveCurrentCharacter(
  options: PrepareChatSessionOptions,
  room: character | groupChat,
  calculatedChatTokens: number,
  findCharacter: (id: string) => character,
) {
  if (room.type !== "group") {
    return { status: "ready" as const, currentChar: room };
  }

  if (options.chatProcessIndex === -1) {
    return {
      status: "done" as const,
      result: await runGroupGeneration(
        options,
        room,
        calculatedChatTokens,
        findCharacter,
      ),
    };
  }

  const characterId = room.characters[options.chatProcessIndex];
  const currentChar = findCharacter(characterId);
  if (!currentChar) {
    options.throwError(`cannot find character: ${characterId}`);
    return { status: "done" as const, result: false };
  }
  return { status: "ready" as const, currentChar };
}

function createTokenizer(additionalTokens: number) {
  return new ChatTokenizer(
    additionalTokens,
    activePreset.aiModel.startsWith("gpt") ? "noName" : "name",
  );
}

async function buildReadySession(
  options: PrepareChatSessionOptions,
  selection: NonNullable<Awaited<ReturnType<typeof loadSelectedChat>>>,
  currentChar: character,
  calculatedChatTokens: number,
  findCharacter: (id: string) => character,
): Promise<ReadyChatSession> {
  options.errorContext.currentChar = currentChar;
  const tokenizer = createTokenizer(
    options.chatAdditonalTokens ?? calculatedChatTokens,
  );
  const chatTarget: ChatExecutionTarget = {
    characterId: activeCharacterState.id!,
    chatId: activeCharacterState.activeChatId!,
  };
  const currentChat = {
    ...activeCharacterState.activeChat,
    message: activeCharacterState.messages,
  } as Chat;
  const chatTargetWithNote = await runCurrentChatVariables(
    currentChat,
    currentChar,
    chatTarget,
  );
  return {
    status: "ready",
    ...selection,
    currentChar,
    currentChat,
    chatTarget: chatTargetWithNote,
    promptInfo: buildPromptInfo(selection.nowChatroom),
    tokenizer,
    maxContextTokens: activePreset.maxContext,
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

  const calculatedChatTokens = activePreset.aiModel.startsWith("gpt")
    ? 5
    : 3;
  const findCharacter = createCharacterLookup();
  const speaker = await resolveCurrentCharacter(
    options,
    selection.nowChatroom,
    calculatedChatTokens,
    findCharacter,
  );
  if (speaker.status === "done") return speaker;
  return buildReadySession(
    options,
    selection,
    speaker.currentChar,
    calculatedChatTokens,
    findCharacter,
  );
}
