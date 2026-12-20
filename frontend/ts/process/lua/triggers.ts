import type { OpenAIChat } from "@risuai/chat-core/types.ts";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type {
  groupChat,
  triggerscript,
} from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import type { simpleCharacterArgument } from "../../parser/parser.svelte";
import { getModuleTriggers } from "../modules/modules";
import {
  getActiveChatView,
  loadActiveScriptingCharacter,
} from "./helpers";
import { runScripted } from "./index";

/**
 * Runs Lua edit triggers (editInput, editOutput, editDisplay, editRequest) for a character and active modules.
 * 캐릭터와 활성 모듈에 대해 Lua 편집 트리거(editInput, editOutput, editDisplay, editRequest)를 실행합니다.
 */
export async function runLuaEditTrigger<T extends string | OpenAIChat[]>(
  char: CharacterFields | character | groupChat | simpleCharacterArgument,
  mode: string,
  content: T,
  meta?: object,
  chatTarget?: ChatExecutionTarget,
): Promise<T> {
  switch (mode) {
    case "editinput":
      mode = "editInput";
      break;
    case "editoutput":
      mode = "editOutput";
      break;
    case "editdisplay":
      mode = "editDisplay";
      break;
    case "editprocess":
      return content;
  }

  try {
    let data = content;
    const targetCharacter =
      !chatTarget || activeSelection.chaId === chatTarget.characterId
        ? await loadActiveScriptingCharacter()
        : undefined;
    const targetChat =
      !chatTarget || activeSelection.chatId === chatTarget.chatId
        ? await getActiveChatView()
        : undefined;
    const moduleCharacter = char.type === "simple" ? targetCharacter : char;
    const moduleTriggers = await getModuleTriggers(
      moduleCharacter,
      undefined,
      targetChat,
      { onePerModule: true },
    );

    const triggers: triggerscript[] =
      char.type === "group"
        ? moduleTriggers
        : (char.triggerscript || [])
            .map((raw): triggerscript | null => {
              let v: unknown = raw;
              if (typeof v === "string") {
                try {
                  v = JSON.parse(v);
                } catch (e) {}
              }

              if (v && typeof v === "object") {
                return { ...(v as triggerscript), lowLevelAccess: false };
              }

              return null;
            })
            .filter((v): v is triggerscript => v !== null)
            .concat(moduleTriggers);

    for (const trigger of triggers) {
      if (trigger?.effect?.[0]?.type === "triggerlua") {
        const sandboxOwners = trigger.sandboxOwnerModuleIds?.length
          ? trigger.sandboxOwnerModuleIds
          : [undefined];
        for (const sandboxOwnerModuleId of sandboxOwners) {
          const runResult = await runScripted(trigger.effect[0].code, {
            char: char,
            chat: targetChat,
            chatTarget,
            lowLevelAccess: false,
            mode: mode,
            data,
            meta,
            subModel: trigger.subModel,
            sourceModuleId: trigger.sourceModuleId,
            sandboxOwnerModuleId,
            sandboxGroupId: trigger.sandboxGroupId,
            sandboxInstanceId: trigger.sandboxInstanceId,
            sandboxModuleIds: trigger.sandboxModuleIds,
          });
          data = runResult.res ?? data;
        }
      }
    }

    return data;
  } catch (error) {
    return content;
  }
}

/**
 * Runs Lua interaction triggers (onButtonClick or onFormSubmit) for a character and active modules.
 * 캐릭터와 활성 모듈에 대해 Lua 상호작용 트리거(onButtonClick 또는 onFormSubmit)를 실행합니다.
 */
export async function runLuaInteractionTrigger(
  type: "button" | "form",
  char: CharacterFields | character | groupChat | simpleCharacterArgument,
  triggerKey: string,
  meta?: object,
  chatTarget?: ChatExecutionTarget,
): Promise<Awaited<ReturnType<typeof runScripted>> | undefined> {
  const mode = type === "button" ? "onButtonClick" : "onFormSubmit";

  let runResult;
  try {
    const targetCharacter =
      !chatTarget || activeSelection.chaId === chatTarget.characterId
        ? await loadActiveScriptingCharacter()
        : undefined;
    const targetChat =
      !chatTarget || activeSelection.chatId === chatTarget.chatId
        ? await getActiveChatView()
        : undefined;
    const moduleCharacter = char.type === "simple" ? targetCharacter : char;
    const moduleTriggers = await getModuleTriggers(
      moduleCharacter,
      undefined,
      targetChat,
    );
    const triggers: triggerscript[] =
      char.type === "group"
        ? moduleTriggers
        : (char.triggerscript || [])
            .map((raw): triggerscript | null => {
              let v: unknown = raw;
              if (typeof v === "string") {
                try {
                  v = JSON.parse(v);
                } catch (e) {}
              }

              if (!v || typeof v !== "object") return null;

              return {
                ...(v as triggerscript),
                lowLevelAccess:
                  char.type !== "simple"
                    ? (char.lowLevelAccess ?? false)
                    : false,
              };
            })
            .filter((v): v is triggerscript => v !== null)
            .concat(moduleTriggers);

    for (const trigger of triggers) {
      if (trigger?.effect?.[0]?.type === "triggerlua") {
        const sandboxOwners = trigger.sandboxOwnerModuleIds?.length
          ? trigger.sandboxOwnerModuleIds
          : [undefined];
        for (const sandboxOwnerModuleId of sandboxOwners) {
          const latestTargetChat =
            !chatTarget || activeSelection.chatId === chatTarget.chatId
              ? await getActiveChatView()
              : targetChat;
          runResult = await runScripted(trigger.effect[0].code, {
            char: char,
            chat: latestTargetChat,
            chatTarget,
            lowLevelAccess: trigger.lowLevelAccess,
            mode,
            data: triggerKey,
            meta,
            subModel: trigger.subModel,
            sourceModuleId: trigger.sourceModuleId,
            sandboxOwnerModuleId,
            sandboxGroupId: trigger.sandboxGroupId,
            sandboxInstanceId: trigger.sandboxInstanceId,
            sandboxModuleIds: trigger.sandboxModuleIds,
          });
        }
      }
    }
  } catch (error) {
    throw error;
  }
  return runResult;
}

/**
 * Convenience wrapper that executes a Lua button click interaction trigger.
 * Lua 버튼 클릭 상호작용 트리거를 실행하는 편의 래퍼 함수입니다.
 */
export function runLuaButtonTrigger(
  char: character | groupChat | simpleCharacterArgument,
  data: string,
  chatTarget?: ChatExecutionTarget,
) {
  return runLuaInteractionTrigger("button", char, data, undefined, chatTarget);
}
