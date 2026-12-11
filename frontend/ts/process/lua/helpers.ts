import {
  activeCharacterState,
  updateActiveCharacter,
} from "src/ts/storage/sql/activeCharacter.svelte";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type {
  Chat,
  ResolvedScriptingCharacter,
  ScriptingApiContext,
  ScriptingEngineState,
} from "./types";
import {
  ScriptingEditDisplayIds,
  ScriptingLowLevelIds,
  ScriptingSafeIds,
} from "./engine";

/**
 * Builds a live Chat view combining the active chat metadata with current messages.
 * 활성 채팅 메타데이터와 현재 메시지 목록을 결합한 실시간 Chat 뷰를 생성합니다.
 */
export function getActiveChatView(): Chat | undefined {
  if (!activeCharacterState.activeChat) return undefined;
  return {
    ...activeCharacterState.activeChat,
    message: activeCharacterState.messages,
  };
}

/**
 * Creates a ScriptingApiContext bound to an engine state and execution mode.
 * 엔진 상태와 실행 모드에 바인딩된 ScriptingApiContext를 생성합니다.
 */
export function createScriptingApiContext(
  state: ScriptingEngineState,
  mode: string,
): ScriptingApiContext {
  const getScriptingCharacter = (): ResolvedScriptingCharacter | undefined => {
    const scriptingChar = state.char;
    if (scriptingChar && scriptingChar.type !== "simple") {
      return scriptingChar;
    }
    return activeCharacterState.character ?? undefined;
  };

  const getStoredScriptingCharacter = ():
    | ResolvedScriptingCharacter
    | undefined => {
    const scriptingChar = getScriptingCharacter();
    if (
      scriptingChar?.chaId &&
      activeCharacterState.character?.chaId === scriptingChar.chaId
    ) {
      return activeCharacterState.character;
    }
    return scriptingChar;
  };

  const markStoredScriptingCharacterDirty = ():
    | ResolvedScriptingCharacter
    | undefined => {
    const scriptingChar = getStoredScriptingCharacter();
    if (scriptingChar && scriptingChar.type !== "group") {
      void updateActiveCharacter({
        globalLore: scriptingChar.globalLore,
        backgroundHTML: scriptingChar.backgroundHTML,
        desc: scriptingChar.desc,
        firstMessage: scriptingChar.firstMessage,
      });
    }
    return scriptingChar;
  };

  const getScriptingRequestCharacter = ():
    | CharacterFields
    | character
    | undefined => {
    const scriptingChar = getScriptingCharacter();
    return scriptingChar?.type === "character" ? scriptingChar : undefined;
  };

  return {
    state,
    mode,
    safeIds: ScriptingSafeIds,
    editDisplayIds: ScriptingEditDisplayIds,
    lowLevelIds: ScriptingLowLevelIds,
    getScriptingCharacter,
    getStoredScriptingCharacter,
    markStoredScriptingCharacterDirty,
    getScriptingRequestCharacter,
  };
}
