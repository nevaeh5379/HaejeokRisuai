import type {
  groupChat,
  Message,
} from "@risuai/protocol/domain/database.ts";
import type { ChatFields, ExactChatUpdate } from "@risuai/protocol/domain/chat.ts";
import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import * as m from "src/paraglide/messages";
import { ChatTokenizer } from "../../tokenizer/tokenizer";
import { setChatProcessStage } from "./runtimeState";
import { hanuraiMemory } from "../memory/hanuraiMemory";
import { hypaMemoryV2 } from "../memory/hypav2";
import { hypaMemoryV3 } from "../memory/hypav3";
import { supaMemory } from "../memory/supaMemory";
import type { OpenAIChat } from "@risuai/chat-core/types.ts";

type Chat = ChatFields & { message: Message[] };
type MemorySettings = Pick<
  SettingFields,
  "supaModelType" | "hanuraiEnable" | "hypav2" | "hypaV3" | "hypaMemory"
>;

interface MemoryState {
  chats: OpenAIChat[];
  currentTokens: number;
  currentChat: Chat;
}

async function updateChatFields<T extends ExactChatUpdate<T>>(patch: T): Promise<void> {
  const chatId = activeSelection.chatId;
  if (!chatId) return;
  const sql = await getSqlStorage();
  await sql.chat.update(chatId, patch);
}

function memoryEnabled(
  room: character | groupChat,
  settings: Partial<MemorySettings>,
) {
  return Boolean(
    room.supaMemory &&
      ((settings.supaModelType ?? "none") !== "none" ||
        settings.hanuraiEnable ||
        settings.hypav2 ||
        settings.hypaV3),
  );
}

async function trimHistoryToContext(
  chats: OpenAIChat[],
  currentTokens: number,
  maxContextTokens: number,
  tokenizer: ChatTokenizer,
) {
  if (currentTokens <= maxContextTokens) {
    return { ok: true as const, chats, currentTokens };
  }

  const tokenCounts = await tokenizer.tokenizeChatsDetailed(chats);
  let remainingTokens = currentTokens;
  let removeCount = 0;
  while (remainingTokens > maxContextTokens && removeCount < chats.length - 1) {
    remainingTokens -= tokenCounts[removeCount++];
  }

  if (remainingTokens > maxContextTokens) {
    return { ok: false as const, chats, currentTokens: remainingTokens };
  }

  if (removeCount > 0) chats.splice(0, removeCount);
  return { ok: true as const, chats, currentTokens: remainingTokens };
}

export interface ApplyChatMemoryOptions {
  chats: OpenAIChat[];
  currentTokens: number;
  maxContextTokens: number;
  currentChat: Chat;
  nowChatroom: character | groupChat;
  currentChar: character;
  tokenizer: ChatTokenizer;
  selectedChar: number;
  selectedChat: number;
  stage1Start: number;
  throwError: (error: string) => void;
  /** Bypass configured memory engines while still applying normal context trimming. */
  skipMemory?: boolean;
}

async function applyWithoutMemory(
  options: ApplyChatMemoryOptions,
  state: MemoryState,
) {
  const trimmed = await trimHistoryToContext(
    state.chats,
    state.currentTokens,
    options.maxContextTokens,
    options.tokenizer,
  );
  if (!trimmed.ok) {
    options.throwError(
      `${m.errors_toomuchtoken()}\n\nRequired Tokens: ${trimmed.currentTokens}`,
    );
    return { ok: false as const };
  }

  state.chats = trimmed.chats;
  state.currentTokens = trimmed.currentTokens;
  state.currentChat.lastMemory = state.chats[0].memo;
  void updateChatFields({ lastMemory: state.currentChat.lastMemory });
  return { ok: true as const, state };
}

async function applyHanuraiMemory(
  options: ApplyChatMemoryOptions,
  state: MemoryState,
) {
  const result = await hanuraiMemory(state.chats, {
    currentTokens: state.currentTokens,
    maxContextTokens: options.maxContextTokens,
    tokenizer: options.tokenizer,
    serverIndexId: state.currentChat.id,
  });
  if (result === false) return { ok: false as const };
  return {
    ok: true as const,
    state: { ...state, chats: result.chats, currentTokens: result.tokens },
  };
}

async function applyHypaV2Memory(
  options: ApplyChatMemoryOptions,
  state: MemoryState,
) {
  const result = await hypaMemoryV2(
    state.chats,
    state.currentTokens,
    options.maxContextTokens,
    state.currentChat,
    options.nowChatroom,
    options.tokenizer,
    {
      currentChar: options.currentChar,
      chatTarget: {
        characterId: activeSelection.chaId ?? options.currentChar.chaId,
        chatId: activeSelection.chatId ?? state.currentChat.id,
      },
    },
  );
  if (result.error) {
    options.throwError(result.error);
    return { ok: false as const };
  }

  state.currentChat.hypaV2Data = result.memory ?? state.currentChat.hypaV2Data;
  void updateChatFields({ hypaV2Data: state.currentChat.hypaV2Data });
  return {
    ok: true as const,
    state: {
      chats: result.chats,
      currentTokens: result.currentTokens,
      currentChat: state.currentChat,
    },
  };
}

async function applyHypaV3Memory(
  options: ApplyChatMemoryOptions,
  state: MemoryState,
) {
  const result = await hypaMemoryV3(
    state.chats,
    state.currentTokens,
    options.maxContextTokens,
    state.currentChat,
    options.nowChatroom,
    options.tokenizer,
    {
      currentChar: options.currentChar,
      chatTarget: {
        characterId: activeSelection.chaId ?? options.currentChar.chaId,
        chatId: activeSelection.chatId ?? state.currentChat.id,
      },
    },
  );
  if (result.error) {
    if (result.memory) {
      state.currentChat.hypaV3Data = result.memory;
      void updateChatFields({ hypaV3Data: state.currentChat.hypaV3Data });
    }
    options.throwError(result.error);
    return { ok: false as const };
  }

  state.currentChat.hypaV3Data = result.memory ?? state.currentChat.hypaV3Data;
  void updateChatFields({ hypaV3Data: state.currentChat.hypaV3Data });
  return {
    ok: true as const,
    state: {
      chats: result.chats,
      currentTokens: result.currentTokens,
      currentChat: state.currentChat,
    },
  };
}

async function applySupaMemory(
  options: ApplyChatMemoryOptions,
  state: MemoryState,
  settings: Partial<MemorySettings>,
) {
  const result = await supaMemory(
    state.chats,
    state.currentTokens,
    options.maxContextTokens,
    state.currentChat,
    options.nowChatroom,
    options.tokenizer,
    {
      asHyper: settings.hypaMemory ?? false,
      chatTarget: {
        characterId: activeSelection.chaId ?? options.currentChar.chaId,
        chatId: activeSelection.chatId ?? state.currentChat.id,
      },
      currentChar: options.currentChar,
    },
  );
  if (result.error) {
    options.throwError(result.error);
    return { ok: false as const };
  }

  state.currentChat.supaMemoryData =
    result.memory ?? state.currentChat.supaMemoryData;
  state.currentChat.lastMemory = result.lastId ?? state.currentChat.lastMemory;
  void updateChatFields({
    supaMemoryData: state.currentChat.supaMemoryData,
    lastMemory: state.currentChat.lastMemory,
  });
  return {
    ok: true as const,
    state: {
      ...state,
      chats: result.chats,
      currentTokens: result.currentTokens,
    },
  };
}

function runConfiguredMemory(
  options: ApplyChatMemoryOptions,
  state: MemoryState,
  settings: Partial<MemorySettings>,
) {
  if (settings.hanuraiEnable) {
    return applyHanuraiMemory(options, state);
  }
  if (settings.hypav2) return applyHypaV2Memory(options, state);
  if (settings.hypaV3) return applyHypaV3Memory(options, state);
  return applySupaMemory(options, state, settings);
}

export async function applyChatMemory(options: ApplyChatMemoryOptions) {
  const stage1Duration = Date.now() - options.stage1Start;
  const initialState: MemoryState = {
    chats: options.chats,
    currentTokens: options.currentTokens,
    currentChat: options.currentChat,
  };
  const sql = await getSqlStorage();
  const settings = await sql.setting.getMany([
    "supaModelType",
    "hanuraiEnable",
    "hypav2",
    "hypaV3",
    "hypaMemory",
  ]);

  if (options.skipMemory || !memoryEnabled(options.nowChatroom, settings)) {
    const result = await applyWithoutMemory(options, initialState);
    if (!result.ok) return { ok: false as const };
    return {
      ok: true as const,
      ...result.state,
      stage1Duration,
      stage2Duration: 0,
    };
  }

  setChatProcessStage(options.currentChat.id, 2);
  const stage2Start = Date.now();
  const result = await runConfiguredMemory(options, initialState, settings);
  if (!result.ok) return { ok: false as const };
  setChatProcessStage(options.currentChat.id, 1);
  return {
    ok: true as const,
    ...result.state,
    stage1Duration,
    stage2Duration: Date.now() - stage2Start,
  };
}
