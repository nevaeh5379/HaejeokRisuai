import { presetStore } from "src/ts/stores/domain/presetStore.svelte";
import { settingsStore } from "src/ts/stores/domain/settingsStore.svelte";
import { executeChatRequestFallbacks } from "@risuai/chat-core/requestLoop.ts";
import { risuEscape, risuUnescape } from "../../parser/parser.svelte";
import { pluginV2 } from "../../plugins/plugins.svelte";
import { safeStructuredClone } from "../../polyfill";

import { sleep } from "../../util";
import { characterStore } from "../../stores/domain/characterStore.svelte";
import { getTools } from "../mcp/mcp";
import { runTrigger } from "../triggers";
import { requestChatDataMain } from "./request";
import type {
  requestDataArgument,
  requestDataResponse,
} from "./requestContracts";
import type { ModelModeExtended } from "./shared";
import { resolveChatTarget } from "../../chatTarget";
import { getModules } from "../modules";
import { resolveModuleRequestRules } from "../moduleRequestRules";
import { captureModuleRequest } from "../moduleRequestCapture";

export async function requestChatData(
  arg: requestDataArgument,
  model: ModelModeExtended,
  abortSignal: AbortSignal = null,
): Promise<requestDataResponse> {
  const db = settingsStore.state;
  const fallBackModels: string[] = safeStructuredClone(
    presetStore.state.fallbackModels?.[model] ?? [],
  );
  const requestCharacter = arg.currentChar ?? characterStore.currentCharacter;
  const requestChat = arg.triggerTarget
    ? resolveChatTarget(arg.triggerTarget)?.chat
    : requestCharacter?.chats?.[requestCharacter.chatPage];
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
    (presetStore.state.seperateModelsForAxModels
      ? (presetStore.state.seperateModels as Record<string, string>)?.[model]
      : undefined) ||
    (model === "model"
      ? presetStore.state.aiModel
      : presetStore.state.subModel);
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
      fallbackWhenBlankResponse: presetStore.state.fallbackWhenBlankResponse,
      bannedCharacterSets: db.banCharacterset,
    },
    {
      beginFallback: () => {
        arg.formated = safeStructuredClone(originalFormated);
      },
      isAborted: () => Boolean(abortSignal?.aborted),
      sleep: async (delayMs) => {
        if (abortSignal?.aborted) return;
        if (!abortSignal) {
          await sleep(delayMs);
          return;
        }
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            abortSignal.removeEventListener("abort", onAbort);
            resolve();
          }, delayMs);
          const onAbort = () => {
            clearTimeout(timer);
            resolve();
          };
          abortSignal.addEventListener("abort", onAbort, { once: true });
        });
      },
      executeAttempt: async ({ fallbackModel }) => {
        if (pluginV2.replacerbeforeRequest.size > 0) {
          for (const replacer of pluginV2.replacerbeforeRequest) {
            arg.formated = await replacer(arg.formated, model);
          }
        }

        try {
          const currentChar = requestCharacter;
          const triggerChat = arg.triggerTarget
            ? resolveChatTarget(arg.triggerTarget)?.chat
            : characterStore.currentChat;
          if (currentChar?.type !== "group" && triggerChat) {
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
        if (abortSignal?.aborted) {
          return {
            type: "fail",
            result: "Aborted",
          };
        }
        const requestPromise = requestChatDataMain(
          {
            ...arg,
            staticModel: selectedModel,
            tools,
          },
          model,
          abortSignal,
        );
        let response: requestDataResponse;
        if (abortSignal) {
          let onAbort: (() => void) | null = null;
          const abortedSentinel = Symbol("request-aborted");
          const abortPromise = new Promise<typeof abortedSentinel>(
            (resolve) => {
              if (abortSignal.aborted) {
                resolve(abortedSentinel);
                return;
              }
              onAbort = () => resolve(abortedSentinel);
              abortSignal.addEventListener("abort", onAbort, { once: true });
            },
          );
          try {
            const raced = await Promise.race([requestPromise, abortPromise]);
            if (raced === abortedSentinel) {
              void requestPromise
                .then((late) => {
                  if (late?.type === "streaming" && late.result) {
                    void late.result.cancel().catch(() => {});
                  }
                })
                .catch(() => {});
              return {
                type: "fail",
                result: "Aborted",
              };
            }
            response = raced;
          } finally {
            if (onAbort) {
              abortSignal.removeEventListener("abort", onAbort);
            }
          }
        } else {
          response = await requestPromise;
        }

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
