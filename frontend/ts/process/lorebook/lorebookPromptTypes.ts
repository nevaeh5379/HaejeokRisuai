import type { Message, loreBook } from "@risuai/protocol/domain/database.ts";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { GroupChatFields } from "@risuai/protocol/domain/groupChat.ts";
import type { ChatVarTarget } from "../../parser/chatVar.svelte";

export type LoreChat = ChatFields & { message: Message[] };

export type LoreTargetCharacter = CharacterFields | GroupChatFields;

export type LoreMatchLog = {
  prompt: string;
  source: string;
  activated: string;
};

export type LoreMatchRequest = {
  keys: string[];
  searchDepth: number;
  regex: boolean;
  fullWordMatching: boolean;
  all?: boolean;
  dontSearchWhenRecursive: boolean;
};

export type LoreMatchResult = {
  matched: boolean;
  logs: LoreMatchLog[];
};

export type LoreInjection = {
  operation: "append" | "prepend" | "replace";
  location: string;
  param: string;
  lore: boolean;
};

export type LoreActive = {
  depth: number;
  pos: string;
  prompt: string;
  role: "system" | "user" | "assistant";
  order: number;
  tokens: number;
  priority: number;
  source: string;
  inject: LoreInjection | null;
};

export type RecursivePromptEntry = {
  prompt: string;
  source: string;
  data: string;
};

export type LorePromptContext = {
  targetChar: LoreTargetCharacter;
  sourceChat: LoreChat;
  chatVarTarget: ChatVarTarget;
  userName: string;
  moduleLorebook: loreBook[];
  fullLore: loreBook[];
  currentChat: Message[];
  loreDepth: number;
  loreToken: number;
  fullWordMatchingSetting: boolean;
  chatLength: number;
  recursiveScanning: boolean;
  readOnly: boolean;
  resolveMessageDisplayName: (msg: Message) => string;
};
