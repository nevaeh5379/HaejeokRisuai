import { z } from "zod";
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
import type { OpenAIChat } from "@risuai/chat-core/types.ts";
import type { ModuleRequestRule } from "@risuai/protocol/domain/moduleRequestRules.ts";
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

const triggerMultiModalSchema = z.object({
  type: z.enum(["image", "video", "audio", "signature"]),
  base64: z.string(),
  height: z.number().optional(),
  width: z.number().optional(),
});

const triggerChatSchema = z.object({
  role: z.enum(["system", "user", "assistant", "function"]),
  content: z.string(),
  memo: z.string().optional(),
  name: z.string().optional(),
  removable: z.boolean().optional(),
  attr: z.array(z.string()).optional(),
  multimodals: z.array(triggerMultiModalSchema).optional(),
  thoughts: z.array(z.string()).optional(),
  cachePoint: z.boolean().optional(),
});

const triggerChatListSchema = z.array(triggerChatSchema);

/**
 * Loads all persisted fields of a character directly from SQL storage.
 * SQL 저장소에서 캐릭터의 저장된 필드를 모두 직접 조회함.
 *
 * @param chaId - Character ID to read. 조회할 캐릭터 ID.
 * @param sql - SQL storage instance. SQL 저장소 인스턴스.
 * @returns Character fields, or `undefined` when the row cannot be read. 캐릭터 필드, 조회 불가 시 `undefined`.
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
  const firstKey = CHARACTER_KEYS.at(0);
  if (!firstKey) return undefined;
  try {
    return await sql.character.read(chaId, firstKey, ...CHARACTER_KEYS.slice(1));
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
    (await sql.preset.list({ offset: 0, limit: 1 })).at(0)?.id ??
    null;
  if (!targetId) return null;
  return sql.preset.read(targetId, ...keys);
}

/**
 * Loads chat metadata and active-branch messages directly from SQL storage.
 * SQL 저장소에서 채팅 메타데이터와 활성 브랜치 메시지를 직접 조회함.
 *
 * @param chatId - Chat ID to read. 조회할 채팅 ID.
 * @param sql - SQL storage instance. SQL 저장소 인스턴스.
 * @returns Chat fields combined with ordered messages. 채팅 필드와 정렬된 메시지를 합친 뷰.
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

type RuleModuleSnapshot = {
  id: string;
  name: string;
  subModel?: string;
  subModelRequestRules?: ModuleRequestRule[];
};

type ChatRequestSettings = {
  enableModuleSubModel: boolean;
  requestRetrys: number;
  antiServerOverloads: boolean;
  banCharacterset: string[];
};

function resolveChatSettings(
  settings: Awaited<
    ReturnType<ISqlStorage["setting"]["getMany"]>
  >,
): ChatRequestSettings {
  return {
    enableModuleSubModel: settings.enableModuleSubModel ?? false,
    requestRetrys: settings.requestRetrys ?? 2,
    antiServerOverloads: settings.antiServerOverloads ?? false,
    banCharacterset: settings.banCharacterset ?? [],
  };
}

async function readChatRequestConfig(sql: ISqlStorage) {
  const [rawSettings, preset] = await Promise.all([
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
  const settings = resolveChatSettings(rawSettings);
  return { settings, preset };
}

type ChatRequestConfig = Awaited<ReturnType<typeof readChatRequestConfig>>;

type ResolvedChatPreset = {
  seperateModelsForAxModels: boolean;
  seperateModels: PresetFields["seperateModels"] | undefined;
  fallbackWhenBlankResponse: boolean;
  presetAiModel: string;
  presetSubModel: string;
  fallBackModels: string[];
};

function resolveChatPresetConfig(
  preset: ChatRequestConfig["preset"],
  model: ModelModeExtended,
): ResolvedChatPreset {
  if (!preset) {
    return {
      seperateModelsForAxModels: false,
      seperateModels: undefined,
      fallbackWhenBlankResponse: false,
      presetAiModel: "gemini-3-flash-preview",
      presetSubModel: "gemini-3-flash-preview",
      fallBackModels: [],
    };
  }
  const fallbackKey = model === "submodel" ? "otherAx" : model;
  return {
    seperateModelsForAxModels: preset.seperateModelsForAxModels,
    seperateModels: preset.seperateModels,
    fallbackWhenBlankResponse: preset.fallbackWhenBlankResponse,
    presetAiModel: preset.aiModel,
    presetSubModel: preset.subModel,
    fallBackModels: safeStructuredClone(preset.fallbackModels[fallbackKey]),
  };
}

function selectSeparateAxisModel(
  models: PresetFields["seperateModels"] | undefined,
  model: ModelModeExtended,
): string | undefined {
  if (!models) return undefined;
  if (model === "model" || model === "submodel") return undefined;
  return models[model];
}

type ConfiguredModelOptions = {
  arg: requestDataArgument;
  presetConfig: ResolvedChatPreset;
  model: ModelModeExtended;
  useModuleRules: boolean;
  ruleModules: RuleModuleSnapshot[];
  originalFormated: OpenAIChat[];
};

function resolveConfiguredModel(options: ConfiguredModelOptions): string {
  const {
    arg,
    presetConfig,
    model,
    useModuleRules,
    ruleModules,
    originalFormated,
  } = options;
  if (arg.staticModel) return arg.staticModel;
  if (useModuleRules) {
    const moduleModel = resolveModuleRequestRules(
      ruleModules,
      originalFormated,
      arg.sourceModuleId,
    ).model;
    if (moduleModel) return moduleModel;
  }
  if (presetConfig.seperateModelsForAxModels) {
    const separateModel = selectSeparateAxisModel(
      presetConfig.seperateModels,
      model,
    );
    if (separateModel) return separateModel;
  }
  return model === "model"
    ? presetConfig.presetAiModel
    : presetConfig.presetSubModel;
}

async function resolveRequestCharacterForChat(
  arg: requestDataArgument,
  selectedChaId: string | undefined,
  sql: ISqlStorage,
): Promise<CharacterFields | character | undefined> {
  if (arg.currentChar) return arg.currentChar;
  if (!selectedChaId) return undefined;
  return await loadCharacterFieldsById(selectedChaId, sql);
}

async function loadRequestChatIfNeeded(options: {
  useModuleRules: boolean;
  requestCharacter: CharacterFields | character | undefined;
  selectedChatId: string | undefined;
  arg: requestDataArgument;
  sql: ISqlStorage;
}): Promise<Pick<ChatFields, "id" | "modules" | "bindedPersona"> | undefined> {
  const { useModuleRules, requestCharacter, selectedChatId, arg, sql } =
    options;
  if (!useModuleRules || !requestCharacter || !selectedChatId) return undefined;
  if (arg.triggerTarget && selectedChatId !== arg.triggerTarget.chatId) {
    return undefined;
  }
  return await sql.chat.read(
    selectedChatId,
    "id",
    "modules",
    "bindedPersona",
  );
}

async function loadRuleModules(options: {
  useModuleRules: boolean;
  requestCharacter: CharacterFields | character | undefined;
  arg: requestDataArgument;
  requestChat: Pick<ChatFields, "id" | "modules" | "bindedPersona"> | undefined;
}): Promise<RuleModuleSnapshot[]> {
  const { useModuleRules, requestCharacter, arg, requestChat } = options;
  if (!useModuleRules || !requestCharacter) return [];
  if (arg.triggerTarget && !requestChat) return [];
  const modules = await getModules(requestCharacter, undefined, requestChat);
  return modules.map((module) => ({
    id: module.id,
    name: module.name,
    subModel: module.subModel,
    subModelRequestRules: safeStructuredClone(module.subModelRequestRules),
  }));
}

function cloneAndUnescapeFormated(formated: OpenAIChat[]): OpenAIChat[] {
  return safeStructuredClone(formated).map((message) => {
    message.content = risuUnescape(message.content);
    return message;
  });
}

const ABORTED_SENTINEL = Symbol("chat-request-aborted");

async function raceWithAbort<T>(
  promise: Promise<T>,
  abortSignal?: AbortSignal | null,
): Promise<T | typeof ABORTED_SENTINEL> {
  if (!abortSignal) return promise;
  if (abortSignal.aborted) {
    void promise.catch(() => {});
    return ABORTED_SENTINEL;
  }
  let onAbort: (() => void) | null = null;
  const abortPromise = new Promise<typeof ABORTED_SENTINEL>((resolve) => {
    onAbort = () => resolve(ABORTED_SENTINEL);
    abortSignal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    const result = await Promise.race([promise, abortPromise]);
    if (result === ABORTED_SENTINEL) {
      void promise.catch(() => {});
    }
    return result;
  } finally {
    if (onAbort) {
      abortSignal.removeEventListener("abort", onAbort);
    }
  }
}

async function applyBeforeRequestPlugins(
  arg: requestDataArgument,
  model: ModelModeExtended,
  abortSignal?: AbortSignal,
): Promise<boolean> {
  if (pluginV2.replacerbeforeRequest.size === 0) return true;
  for (const replacer of pluginV2.replacerbeforeRequest) {
    const next = await raceWithAbort(
      Promise.resolve(replacer(arg.formated, model)),
      abortSignal,
    );
    if (next === ABORTED_SENTINEL) return false;
    arg.formated = next;
  }
  return true;
}

function parseTriggerFormated(
  displayData: string | undefined,
  fallback: OpenAIChat[],
): OpenAIChat[] {
  const parsedJson: unknown = JSON.parse(
    displayData ?? JSON.stringify(fallback),
  );
  const parsed = triggerChatListSchema.safeParse(parsedJson);
  if (!parsed.success) throw new Error("Invalid return");
  return parsed.data;
}

async function resolveTriggerChat(
  activeChatId: string | undefined,
  arg: requestDataArgument,
  sql: ISqlStorage,
) {
  if (!activeChatId) return undefined;
  if (arg.triggerTarget && activeChatId !== arg.triggerTarget.chatId) {
    return undefined;
  }
  return await loadChatViewById(activeChatId, sql);
}

async function runRequestTrigger(
  arg: requestDataArgument,
  currentChar: CharacterFields | character | undefined,
  triggerChat: Awaited<ReturnType<typeof loadChatViewById>> | undefined,
  abortSignal?: AbortSignal,
): Promise<boolean> {
  if (!currentChar || !triggerChat) return true;
  try {
    const perf = performance.now();
    const triggerResult = await raceWithAbort(
      runTrigger(currentChar, "request", {
        chat: triggerChat,
        target: arg.triggerTarget,
        displayMode: true,
        displayData: JSON.stringify(arg.formated),
      }),
      abortSignal,
    );
    if (triggerResult === ABORTED_SENTINEL) return false;
    arg.formated = parseTriggerFormated(
      triggerResult?.displayData,
      arg.formated,
    );
    console.log("Trigger time", performance.now() - perf);
  } catch (error) {
    console.error(error);
  }
  return true;
}

type ChatAttemptOptions = {
  arg: requestDataArgument;
  model: ModelModeExtended;
  abortSignal?: AbortSignal;
  sql: ISqlStorage;
  requestCharacter: CharacterFields | character | undefined;
  useModuleRules: boolean;
  ruleModules: RuleModuleSnapshot[];
  tools: NonNullable<requestDataArgument["tools"]>;
  fallbackModel: string;
};

function resolveAndCaptureModuleDecision(options: ChatAttemptOptions) {
  const { arg, useModuleRules, ruleModules, fallbackModel } = options;
  const decision = useModuleRules
    ? resolveModuleRequestRules(ruleModules, arg.formated, arg.sourceModuleId)
    : undefined;
  const selectedModel = fallbackModel || decision?.model || arg.staticModel;
  if (decision) {
    captureModuleRequest({
      sourceModuleId: arg.sourceModuleId,
      activeModuleIds: ruleModules.map((module) => module.id),
      messages: arg.formated,
      decision,
      selectedModel,
    });
  }
  return selectedModel;
}

async function applyAfterResponsePlugins(
  response: requestDataResponse,
  arg: requestDataArgument,
  model: ModelModeExtended,
  abortSignal?: AbortSignal,
): Promise<boolean> {
  if (response.type === "success" && arg.escape) {
    response.result = risuEscape(response.result);
  }
  if (
    response.type !== "success" ||
    pluginV2.replacerafterRequest.size === 0
  ) {
    return true;
  }
  for (const replacer of pluginV2.replacerafterRequest) {
    const next = await raceWithAbort(
      Promise.resolve(replacer(response.result, model)),
      abortSignal,
    );
    if (next === ABORTED_SENTINEL) return false;
    response.result = next;
  }
  return true;
}

async function executeChatAttempt(
  options: ChatAttemptOptions,
): Promise<requestDataResponse> {
  const { arg, model, abortSignal, sql, tools } = options;
  if (!(await applyBeforeRequestPlugins(arg, model, abortSignal))) {
    return { type: "fail", result: "Aborted" };
  }
  const triggerChat = await resolveTriggerChat(
    activeSelection.chatId ?? undefined,
    arg,
    sql,
  );
  if (!(await runRequestTrigger(arg, options.requestCharacter, triggerChat, abortSignal))) {
    return { type: "fail", result: "Aborted" };
  }

  const selectedModel = resolveAndCaptureModuleDecision(options);
  const response = await requestChatDataMain(
    { ...arg, staticModel: selectedModel, tools },
    model,
    abortSignal,
  );
  if (!(await applyAfterResponsePlugins(response, arg, model, abortSignal))) {
    return { type: "fail", result: "Aborted" };
  }
  return response;
}

type PreparedChatExecution = {
  settings: ChatRequestSettings;
  presetConfig: ResolvedChatPreset;
  attemptModels: string[];
  attemptBase: Omit<ChatAttemptOptions, "fallbackModel">;
  originalFormated: OpenAIChat[];
};

async function loadChatRuntime(
  arg: requestDataArgument,
  model: ModelModeExtended,
  sql: ISqlStorage,
  enableModuleSubModel: boolean,
) {
  const selectedChaId = activeSelection.chaId ?? undefined;
  const selectedChatId = activeSelection.chatId ?? undefined;
  const requestCharacter = await resolveRequestCharacterForChat(
    arg,
    selectedChaId,
    sql,
  );
  const useModuleRules =
    enableModuleSubModel &&
    !arg.moduleSandboxOwnerId &&
    !arg.moduleSandboxGroupId &&
    (model === "submodel" || model === "otherAx");
  const requestChat = await loadRequestChatIfNeeded({
    useModuleRules,
    requestCharacter,
    selectedChatId,
    arg,
    sql,
  });
  const ruleModules = await loadRuleModules({
    useModuleRules,
    requestCharacter,
    arg,
    requestChat,
  });
  const tools = arg.tools ?? (await getTools(toMcpCharacter(requestCharacter)));
  return { requestCharacter, useModuleRules, ruleModules, tools };
}

async function prepareChatExecution(
  arg: requestDataArgument,
  model: ModelModeExtended,
  abortSignal?: AbortSignal,
): Promise<PreparedChatExecution> {
  const sql = await getSqlStorage();
  const requestConfig = await readChatRequestConfig(sql);
  const presetConfig = resolveChatPresetConfig(requestConfig.preset, model);
  const runtime = await loadChatRuntime(
    arg,
    model,
    sql,
    requestConfig.settings.enableModuleSubModel,
  );

  if (arg.escape) {
    arg.useStreaming = false;
    console.warn("Escape is enabled, disabling streaming");
  }

  const originalFormated = cloneAndUnescapeFormated(arg.formated);
  const configuredModel = resolveConfiguredModel({
    arg,
    presetConfig,
    model,
    useModuleRules: runtime.useModuleRules,
    ruleModules: runtime.ruleModules,
    originalFormated,
  });
  const attemptModels = [
    "",
    ...presetConfig.fallBackModels.filter(
      (fallback) => fallback && fallback !== configuredModel,
    ),
  ];
  const attemptBase: Omit<ChatAttemptOptions, "fallbackModel"> = {
    arg,
    model,
    abortSignal,
    sql,
    requestCharacter: runtime.requestCharacter,
    useModuleRules: runtime.useModuleRules,
    ruleModules: runtime.ruleModules,
    tools: runtime.tools,
  };
  return {
    settings: requestConfig.settings,
    presetConfig,
    attemptModels,
    attemptBase,
    originalFormated,
  };
}

export async function requestChatData(
  arg: requestDataArgument,
  model: ModelModeExtended,
  abortSignal?: AbortSignal,
): Promise<requestDataResponse> {
  const prepared = await prepareChatExecution(arg, model, abortSignal);
  return executeChatRequestFallbacks(
    {
      fallbackModels: prepared.attemptModels,
      requestRetries: prepared.settings.requestRetrys,
      antiServerOverloads: prepared.settings.antiServerOverloads,
      fallbackWhenBlankResponse: prepared.presetConfig.fallbackWhenBlankResponse,
      bannedCharacterSets: prepared.settings.banCharacterset,
    },
    {
      beginFallback: () => {
        arg.formated = safeStructuredClone(prepared.originalFormated);
      },
      isAborted: () => Boolean(abortSignal?.aborted),
      sleep: async (delayMs) => {
        await sleep(delayMs);
      },
      executeAttempt: async ({ fallbackModel }) =>
        await executeChatAttempt({ ...prepared.attemptBase, fallbackModel }),
    },
  );
}
