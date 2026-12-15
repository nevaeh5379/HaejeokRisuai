import { activePreset } from "src/ts/storage/sql/presetStorage.svelte";
import { appSettings } from "src/ts/storage/sql/settingsStorage.svelte";
import { executeChatRequestFallbacks } from "@risuai/chat-core/requestLoop.ts";
import { risuEscape, risuUnescape } from "../../parser/parser.svelte";
import { pluginV2 } from "../../plugins/plugins.svelte";
import { safeStructuredClone } from "../../polyfill";

import { sleep } from "../../util";
import { activeCharacterState } from "src/ts/storage/sql/activeCharacter.svelte";
import { getTools } from "../mcp/mcp";
import { runTrigger } from "../triggers";
import { requestChatDataMain } from "./request";
import type {
  requestDataArgument,
  requestDataResponse,
} from "./requestContracts";
import type { ModelModeExtended } from "./shared";
import { getModules } from "../modules";
import { resolveModuleRequestRules } from "../moduleRequestRules";
import { captureModuleRequest } from "../moduleRequestCapture";

export async function requestChatData(
  arg: requestDataArgument,
  model: ModelModeExtended,
  abortSignal?: AbortSignal,
): Promise<requestDataResponse> {
  const db = appSettings;
  const fallbackKey = model === "submodel" ? "otherAx" : model;
  const fallBackModels: string[] = safeStructuredClone(
    activePreset.fallbackModels?.[fallbackKey] ?? [],
  );
  const requestCharacter =
    arg.currentChar ?? activeCharacterState.character ?? undefined;
  const activeChatWithMessages = activeCharacterState.activeChat
    ? {
        ...activeCharacterState.activeChat,
        message: activeCharacterState.messages,
      }
    : undefined;
  const requestChat = arg.triggerTarget
    ? activeChatWithMessages?.id === arg.triggerTarget.chatId
      ? activeChatWithMessages
      : undefined
    : activeChatWithMessages;
  const useModuleRules =
    db.enableModuleSubModel &&
    !arg.moduleSandboxOwnerId &&
    !arg.moduleSandboxGroupId &&
    (model === "submodel" || model === "otherAx");
  // Snapshot configuration before asynchronous hooks or character switches.
  const ruleModules =
    useModuleRules && requestCharacter && (!arg.triggerTarget || requestChat)
      ? getModules(requestCharacter, undefined, requestChat).map((module) => ({
          id: module.id,
          name: module.name,
          subModel: module.subModel,
          subModelRequestRules: safeStructuredClone(
            module.subModelRequestRules,
          ),
        }))
      : [];
  const tools = arg.tools ?? (await getTools(requestCharacter));

  if (arg.escape) {
    arg.useStreaming = false;
    console.warn("Escape is enabled, disabling streaming");
  }

  const originalFormated = safeStructuredClone(arg.formated).map((message) => {
    message.content = risuUnescape(message.content);
    return message;
  });

  // The configured model runs first, with retries, and then each fallback
  // model in order. A fallback equal to the configured model is skipped.
  const configuredModel =
    arg.staticModel ||
    (useModuleRules
      ? resolveModuleRequestRules(
          ruleModules,
          originalFormated,
          arg.sourceModuleId,
        ).model
      : undefined) ||
    (activePreset.seperateModelsForAxModels
      ? (activePreset.seperateModels as Record<string, string>)?.[model]
      : undefined) ||
    (model === "model"
      ? activePreset.aiModel
      : activePreset.subModel);
  const attemptModels = [
    "",
    ...fallBackModels.filter(
      (fallback) => fallback && fallback !== configuredModel,
    ),
  ];

  return executeChatRequestFallbacks(
    {
      fallbackModels: attemptModels,
      requestRetries: db.requestRetrys,
      antiServerOverloads: db.antiServerOverloads,
      fallbackWhenBlankResponse: activePreset.fallbackWhenBlankResponse,
      bannedCharacterSets: db.banCharacterset,
    },
    {
      beginFallback: () => {
        arg.formated = safeStructuredClone(originalFormated);
      },
      isAborted: () => Boolean(abortSignal?.aborted),
      sleep: async (delayMs) => {
        await sleep(delayMs);
      },
      executeAttempt: async ({ fallbackModel }) => {
        if (pluginV2.replacerbeforeRequest.size > 0) {
          for (const replacer of pluginV2.replacerbeforeRequest) {
            arg.formated = await replacer(arg.formated, model);
          }
        }

        try {
          const currentChar = requestCharacter;
          const triggerChat =
            arg.triggerTarget && activeCharacterState.activeChat
              ? activeCharacterState.activeChat.id === arg.triggerTarget.chatId
                ? {
                    ...activeCharacterState.activeChat,
                    message: activeCharacterState.messages,
                  }
                : undefined
              : activeCharacterState.activeChat
                ? {
                    ...activeCharacterState.activeChat,
                    message: activeCharacterState.messages,
                  }
                : undefined;
          if (currentChar && triggerChat) {
            const perf = performance.now();
            const triggerResult = await runTrigger(currentChar, "request", {
              chat: triggerChat,
              target: arg.triggerTarget,
              displayMode: true,
              displayData: JSON.stringify(arg.formated),
            });

            const formated = JSON.parse(
              triggerResult?.displayData ?? JSON.stringify(arg.formated),
            );
            if (!formated || !Array.isArray(formated)) {
              throw new Error("Invalid return");
            }

            arg.formated = formated;
            console.log("Trigger time", performance.now() - perf);
          }
        } catch (error) {
          console.error(error);
        }

        const decision = useModuleRules
          ? resolveModuleRequestRules(
              ruleModules,
              arg.formated,
              arg.sourceModuleId,
            )
          : undefined;
        const selectedModel =
          fallbackModel || decision?.model || arg.staticModel;
        if (decision) {
          captureModuleRequest({
            sourceModuleId: arg.sourceModuleId,
            activeModuleIds: ruleModules.map((module) => module.id),
            messages: arg.formated,
            decision,
            selectedModel,
          });
        }

        const response = await requestChatDataMain(
          {
            ...arg,
            staticModel: selectedModel,
            tools,
          },
          model,
          abortSignal,
        );

        if (response.type === "success" && arg.escape) {
          response.result = risuEscape(response.result);
        }

        if (
          response.type === "success" &&
          pluginV2.replacerafterRequest.size > 0
        ) {
          for (const replacer of pluginV2.replacerafterRequest) {
            response.result = await replacer(response.result, model);
          }
        }

        return response;
      },
    },
  );
}
