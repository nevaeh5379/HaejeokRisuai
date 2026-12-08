import { activePreset } from "src/ts/storage/sql/presetStorage.svelte";
import { parseKeyValue } from "../util";
import { appSettings } from "src/ts/storage/sql/settingsStorage.svelte";
import {
  activeCharacterState,
  updateActiveChat,
} from "src/ts/storage/sql/activeCharacter.svelte";
import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
import type { ChatState as Chat } from "@risuai/protocol/domain/database.ts";

function resolveVariableTarget(target?: ChatExecutionTarget) {
  const targetActive =
    !target ||
    (target.characterId === activeCharacterState.id &&
      target.chatId === activeCharacterState.activeChatId);
  if (!targetActive) return null;
  const character = activeCharacterState.character;
  const chatFields = activeCharacterState.activeChat;
  if (!character || !chatFields) return null;
  return {
    character,
    chat: {
      ...chatFields,
      message: activeCharacterState.messages,
    } as Chat,
  };
}

export function getChatVar(key: string, target?: ChatExecutionTarget): string {
  const resolved = resolveVariableTarget(target);
  if (!resolved) return "null";

  const { character: char, chat } = resolved;
  const state = chat.scriptstate?.["$" + key];
  if (state === undefined || state === null) {
    const defaultVariables = parseKeyValue(char.defaultVariables).concat(
      parseKeyValue(activePreset.templateDefaultVariables),
    );
    const findResult = defaultVariables.find((f) => {
      return f[0] === key;
    });
    if (findResult) return findResult[1];

    return "null";
  }
  return state.toString();
}

export function setChatVar(
  key: string,
  value: string,
  target?: ChatExecutionTarget,
): boolean {
  const resolved = resolveVariableTarget(target);
  if (!resolved) return false;

  const { chat } = resolved;
  const scriptstate = { ...(chat.scriptstate ?? {}) };

  const stateKey = "$" + key;
  if (scriptstate[stateKey] === value) return false;

  scriptstate[stateKey] = value;
  chat.scriptstate = scriptstate;
  void updateActiveChat({ scriptstate });
  return true;
}

function getCurrentChatForVars(target?: ChatExecutionTarget) {
  return resolveVariableTarget(target)?.chat;
}

export function getGLChatVar(
  key: string,
  target?: ChatExecutionTarget,
): string | undefined {
  return getCurrentChatForVars(target)?.GLGlobalVariables?.[key];
}

export function setGLChatVar(
  key: string,
  value: string,
  target?: ChatExecutionTarget,
): boolean {
  const chat = getCurrentChatForVars(target);
  if (!chat) return false;

  const globals = { ...(chat.GLGlobalVariables ?? {}) };
  if (globals[key] === value) return false;

  globals[key] = value;
  chat.GLGlobalVariables = globals;
  void updateActiveChat({ GLGlobalVariables: globals });
  return true;
}

export function getGlobalChatVar(
  key: string,
  target?: ChatExecutionTarget,
): string {
  const requestValue = target?.globalVariables?.[key];
  if (requestValue !== undefined) return requestValue;
  const localValue = getGLChatVar(key, target);
  if (localValue !== undefined) return localValue;

  return appSettings.globalChatVariables?.[key] ?? "null";
}

export function setGlobalChatVar(
  key: string,
  value: string,
  target?: ChatExecutionTarget,
): boolean {
  const chat = getCurrentChatForVars(target);
  if (chat?.useLocallySetGlobalVariables) {
    return setGLChatVar(key, value, target);
  }

  if (chat?.GLGlobalVariables && key in chat.GLGlobalVariables) {
    const globals = { ...chat.GLGlobalVariables };
    delete globals[key];
    chat.GLGlobalVariables = globals;
    void updateActiveChat({ GLGlobalVariables: globals });
  }

  appSettings.globalChatVariables ??= {};
  if (appSettings.globalChatVariables[key] === value) return false;

  appSettings.globalChatVariables[key] = value;
  return true;
}

export function isLocallyHandledGlobalChatVar(
  key: string,
  target?: ChatExecutionTarget,
): boolean {
  return getGLChatVar(key, target) !== undefined;
}

export function removeLocallyHandledGlobalChatVar(
  key: string,
  target?: ChatExecutionTarget,
): boolean {
  const chat = getCurrentChatForVars(target);
  if (!chat?.GLGlobalVariables || !(key in chat.GLGlobalVariables)) {
    return false;
  }

  const globals = { ...chat.GLGlobalVariables };
  delete globals[key];
  chat.GLGlobalVariables = globals;
  void updateActiveChat({ GLGlobalVariables: globals });
  return true;
}
