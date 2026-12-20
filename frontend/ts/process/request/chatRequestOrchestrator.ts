import { executeChatRequestFallbacks } from "@risuai/chat-core/requestLoop.ts";
import { risuEscape, risuUnescape } from "../../parser/parser.svelte";
import { pluginV2 } from "../../plugins/plugins.svelte";
import { safeStructuredClone } from "../../util/polyfill";

import { sleep } from "../../util/util";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import type {
  CharacterFields,
} from "@risuai/protocol/domain/character.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import { CHARACTER_KEYS } from "@risuai/protocol/domain/character.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { Message } from "@risuai/protocol/domain/database.ts";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { getTools } from "../mcp/mcp";
import { runTrigger } from "../scripts/triggers";
import { requestChatDataMain } from "./request";
import type {
  requestDataArgument,
  requestDataResponse,
} from "./requestContracts";
import type { ModelModeExtended } from "./shared";
import { getModules } from "../modules/modules";
import { resolveModuleRequestRules } from "../modules/moduleRequestRules";
import { captureModuleRequest } from "../modules/moduleRequestCapture";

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

/**
 * Loads all persisted fields of a character directly from SQL storage.
 * SQL 저장소에서 캐릭터의 저장된 필드를 모두 직접 조회합니다.
 *
 * @param chaId - Character ID to read. 조회할 캐릭터 ID입니다.
 * @param sql - SQL storage instance. SQL 저장소 인스턴스입니다.
 * @returns Character fields, or `undefined` when the row cannot be read. 캐릭터 필드이며 조회할 수 없으면 `undefined`입니다.
 */
function toMcpCharacter(
  char: CharacterFields | character | undefined,
): character | undefined {
  if (!char) return undefined;
  return "chats" in char
    ? char
    : { ...char, chats: [], chatFolders: [], chatPage: 0 };
}

async function loadCharacterFieldsById(
  chaId: string,
  sql: ISqlStorage,
): Promise<CharacterFields | undefined> {
  const [firstKey, ...restKeys] = CHARACTER_KEYS;
  if (!firstKey) return undefined;
  try {
    return await sql.character.read(chaId, firstKey, ...restKeys);
  } catch {
    return undefined;
  }
}

async function readActivePresetValues<K extends keyof PresetFields>(
  sql: ISqlStorage,
  keys: readonly [K, ...K[]],
): Promise<Pick<PresetFields, K> | null> {
  const active = await sql.preset.active.get();
  const targetId =
    active?.id ??
    (await sql.preset.list({ offset: 0, limit: 1 }))[0]?.id ??
    null;
  if (!targetId) return null;
  return sql.preset.read(targetId, ...keys);
}

/**
 * Loads chat metadata and active-branch messages directly from SQL storage.
 * SQL 저장소에서 채팅 메타데이터와 활성 브랜치 메시지를 직접 조회합니다.
 *
 * @param chatId - Chat ID to read. 조회할 채팅 ID입니다.
 * @param sql - SQL storage instance. SQL 저장소 인스턴스입니다.
 * @returns Chat fields combined with ordered messages. 채팅 필드와 정렬된 메시지를 합친 뷰입니다.
 */
async function loadChatViewById(
  chatId: string,
  sql: ISqlStorage,
): Promise<ChatFields & { message: Message[] }> {
  const [fields, messages] = await Promise.all([
    sql.chat.read(chatId, ...CHAT_READ_KEYS),
    sql.message.list(chatId, { mode: "full" }),
  ]);
  return { ...fields, message: messages };
}

export async function requestChatData(
  arg: requestDataArgument,
  model: ModelModeExtended,
  abortSignal?: AbortSignal,
): Promise<requestDataResponse> {
  const selectedChaId = activeSelection.chaId;
  const selectedChatId = activeSelection.chatId;
  const sql = await getSqlStorage();
  const [settings, preset] = await Promise.all([
    sql.setting.getMany([
      "enableModuleSubModel",
      "requestRetrys",
      "antiServerOverloads",
      "banCharacterset",
    ]),
    readActivePresetValues(sql, [
      "fallbackModels",
      "seperateModelsForAxModels",
      "seperateModels",
      "fallbackWhenBlankResponse",
      "aiModel",
      "subModel",
    ]),
  ]);
  const enableModuleSubModel = settings.enableModuleSubModel ?? false;
  const requestRetrys = settings.requestRetrys ?? 2;
  const antiServerOverloads = settings.antiServerOverloads ?? false;
  const banCharacterset = settings.banCharacterset ?? [];
  const seperateModelsForAxModels = preset?.seperateModelsForAxModels ?? false;
  const seperateModels = preset?.seperateModels;
  const fallbackWhenBlankResponse = preset?.fallbackWhenBlankResponse ?? false;
  const presetAiModel = preset?.aiModel ?? "gemini-3-flash-preview";
  const presetSubModel = preset?.subModel ?? "gemini-3-flash-preview";
  const fallbackKey = model === "submodel" ? "otherAx" : model;
  const fallBackModels: string[] = safeStructuredClone(
    preset?.fallbackModels?.[fallbackKey] ?? [],
  );
  const requestCharacter =
    arg.currentChar ??
    (selectedChaId
      ? await loadCharacterFieldsById(selectedChaId, sql)
      : undefined);
  const useModuleRules =
    enableModuleSubModel &&
    !arg.moduleSandboxOwnerId &&
    !arg.moduleSandboxGroupId &&
    (model === "submodel" || model === "otherAx");
  let requestChat:
    | Pick<ChatFields, "id" | "modules" | "bindedPersona">
    | undefined;
  if (
    useModuleRules &&
    requestCharacter &&
    selectedChatId &&
    (!arg.triggerTarget || selectedChatId === arg.triggerTarget.chatId)
  ) {
    requestChat = await sql.chat.read(
      selectedChatId,
      "id",
      "modules",
      "bindedPersona",
    );
  }
  // Snapshot configuration before asynchronous hooks or character switches.
  const ruleModules =
    useModuleRules && requestCharacter && (!arg.triggerTarget || requestChat)
      ? (await getModules(requestCharacter, undefined, requestChat)).map(
          (module) => ({
            id: module.id,
            name: module.name,
            subModel: module.subModel,
            subModelRequestRules: safeStructuredClone(
              module.subModelRequestRules,
            ),
          }),
        )
      : [];
  const tools = arg.tools ?? (await getTools(toMcpCharacter(requestCharacter)));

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
    (seperateModelsForAxModels
      ? (seperateModels as Record<string, string>)?.[model]
      : undefined) ||
    (model === "model" ? presetAiModel : presetSubModel);
  const attemptModels = [
    "",
    ...fallBackModels.filter(
      (fallback) => fallback && fallback !== configuredModel,
    ),
  ];

  return executeChatRequestFallbacks(
    {
      fallbackModels: attemptModels,
      requestRetries: requestRetrys,
      antiServerOverloads: antiServerOverloads,
      fallbackWhenBlankResponse: fallbackWhenBlankResponse,
      bannedCharacterSets: banCharacterset,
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
          const activeChatId = activeSelection.chatId;
          const triggerChat =
            activeChatId &&
            (!arg.triggerTarget || activeChatId === arg.triggerTarget.chatId)
              ? await loadChatViewById(activeChatId, sql)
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
