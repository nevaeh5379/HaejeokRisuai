import { z } from "zod";
import { colorSchemeSchema } from "@risuai/protocol/domain/colorScheme.ts";
import {
  customTextThemeSchema,
  folderSchema,
  llmFlagSchema,
  llmFormatSchema,
  llmTokenizerSchema,
  personaSchema,
  pluginSchema,
  seperateModelsSchema,
} from "@risuai/protocol/domain/databaseValueSchemas.ts";
import { risuModuleSchema } from "@risuai/protocol/domain/moduleSchema.ts";
import {
  hypaV2DataSchema,
  hypaV3DataSchema,
  messageGenerationInfoSchema,
  messagePresetInfoSchema,
  openAIChatSchema,
} from "@risuai/protocol/domain/restoreRecord.ts";
import type { Chat } from "@risuai/protocol/domain/legacy/chat.ts";
import type {
  character,
  groupChat,
} from "@risuai/protocol/domain/legacy/character.ts";
import type {
  PluginDatabase,
  PluginDatabaseLite,
} from "./host/databaseTypes";
import {
  legacyCharacterSchema,
  legacyChatSchema,
  legacyGroupChatSchema,
  legacyMessageSchema,
} from "src/ts/storage/database/legacyEntitySchemas";
import {
  mcpToolSchema,
  rpcToolCallContentSchema,
} from "src/ts/process/mcp/mcpSchemas";
import { rpcPayloadSchema } from "./rpcTypes";

export const stringSchema = z.string();
export const numberSchema = z.number();
export const optionalStringSchema = z.string().optional();
export const stringOrNullSchema = z.string().nullable();
export const stringOrNumberSchema = z.union([z.string(), z.number()]);
export const stringOrStringArraySchema = z.union([
  z.string(),
  z.array(z.string()),
]);
export const uint8ArraySchema = z.instanceof(Uint8Array);
export const includeOnlySchema = z
  .union([z.array(z.string()), z.literal("all")])
  .optional();
export const snapshotTargetSchema = z.union([z.number(), z.string()]);
export const iconTypeSchema = z.enum(["html", "img", "none"]).optional();
export const scriptModeSchema = z.enum([
  "display",
  "output",
  "input",
  "process",
]);
export const replacerModeSchema = z.enum(["beforeRequest", "afterRequest"]);
export const chatListenerModeSchema = z.literal("output");

export const chatPanelOptionsSchema = z
  .object({ id: z.string().optional(), className: z.string().optional() })
  .optional();

export const buttonRequestSchema = z.object({
  name: z.string(),
  icon: z.string(),
  iconType: z.enum(["html", "img", "none"]),
  location: z.enum(["action", "chat", "hamburger"]).optional(),
  id: z.string().optional(),
});

export const mcpModuleArgSchema = z.object({
  identifier: z.string(),
  name: z.string(),
  version: z.string(),
  description: z.string(),
});

export const mcpToolListSchema = z.array(mcpToolSchema);
export const mcpToolCallResultSchema = z.array(rpcToolCallContentSchema);
export const openAIChatListSchema = z.array(openAIChatSchema);

export const beforeTtsResultSchema = z
  .object({
    text: z.string().optional(),
    skip: z.boolean().optional(),
  })
  .optional();

export const afterTtsResultSchema = z
  .object({
    audio: z.instanceof(ArrayBuffer).optional(),
    mimeType: z.string().optional(),
    skip: z.boolean().optional(),
  })
  .optional();

export const providerResultSchema = z.object({
  success: z.boolean(),
  content: z.union([z.string(), z.instanceof(ReadableStream)]),
});

const llmParameterSchema = z.enum([
  "temperature",
  "top_k",
  "repetition_penalty",
  "min_p",
  "top_a",
  "top_p",
  "frequency_penalty",
  "presence_penalty",
  "reasoning_effort",
  "reasoning_effort_min_medium",
  "reasoning_effort_none",
  "reasoning_effort_xhigh",
  "thinking_tokens",
  "verbosity",
]);

const llmProviderSchema = z.literal([
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
]);

const llmModelSchema = z.object({
  id: z.string(),
  name: z.string(),
  shortName: z.string().optional(),
  fullName: z.string().optional(),
  internalID: z.string().optional(),
  provider: llmProviderSchema,
  flags: z.array(llmFlagSchema),
  format: llmFormatSchema,
  parameters: z.array(llmParameterSchema),
  tokenizer: llmTokenizerSchema,
  recommended: z.boolean().optional(),
  keyIdentifier: z.string().optional(),
  endpoint: z.string().optional(),
});

export const providerOptionsSchema = z
  .object({
    tokenizer: z.string().optional(),
    model: llmModelSchema.optional(),
  })
  .optional();

export const globalFetchArgsSchema = z
  .object({
    plainFetchForce: z.boolean().optional(),
    plainFetchDeforce: z.boolean().optional(),
    body: rpcPayloadSchema.optional(),
    headers: z.record(z.string(), z.string()).optional(),
    rawResponse: z.boolean().optional(),
    method: z.enum(["POST", "GET"]).optional(),
    abortSignal: z.instanceof(AbortSignal).optional(),
    useRisuToken: z.boolean().optional(),
    chatId: z.string().optional(),
    interceptor: z.string().optional(),
    requestTimeoutMs: z.number().optional(),
    networkRoute: z.enum(["auto", "local_network"]).optional(),
  })
  .optional();

export const fetchNativeArgsSchema = z
  .object({
    body: z
      .union([z.string(), z.instanceof(Uint8Array), z.instanceof(ArrayBuffer)])
      .optional(),
    headers: z.record(z.string(), z.string()).optional(),
    method: z.enum(["POST", "GET", "PUT", "DELETE", "PATCH"]).optional(),
    signal: z.instanceof(AbortSignal).optional(),
    useRisuTk: z.boolean().optional(),
    chatId: z.string().optional(),
    interceptor: z.string().optional(),
    logFetch: z.boolean().optional(),
    requestTimeoutMs: z.number().optional(),
    networkRoute: z.enum(["auto", "local_network"]).optional(),
  })
  .optional();

const cbsConditionsSchema = z
  .object({
    firstmsg: z.boolean().optional(),
    chatRole: z.string().nullable().optional(),
  })
  .optional();

export const parseRisuChatOptionsSchema = z
  .object({
    messageIndex: z.number().optional(),
    role: z.string().optional(),
    processRegex: z.boolean().optional(),
    runVar: z.boolean().optional(),
    rmVar: z.boolean().optional(),
    tokenizeAccurate: z.boolean().optional(),
    cbsConditions: cbsConditionsSchema,
  })
  .optional();

export const runLlmOptionsSchema = z.object({
  mode: z.enum([
    "model",
    "submodel",
    "memory",
    "emotion",
    "otherAx",
    "translate",
  ]),
  messages: openAIChatListSchema,
  staticModel: z.string().optional(),
  allowPlugins: z.boolean().optional(),
});

const rpcLegacyMessageSchema = legacyMessageSchema.extend({
  saying: z.string().optional(),
  time: z.number().optional(),
  generationInfo: messageGenerationInfoSchema.optional(),
  promptInfo: messagePresetInfoSchema.optional(),
  name: z.string().optional(),
  otherUser: z.boolean().optional(),
  disabled: z.union([z.boolean(), z.literal("allBefore")]).optional(),
  isComment: z.boolean().optional(),
});

export const rpcLegacyChatSchema: z.ZodType<Chat> = legacyChatSchema.extend({
  message: z.array(rpcLegacyMessageSchema).default(() => []),
  hypaV2Data: hypaV2DataSchema.optional(),
  hypaV3Data: hypaV3DataSchema.optional(),
  activeStreamingDisplayOptimizationMode: z
    .enum(["off", "balanced", "strong"])
    .optional(),
  useLocallySetGlobalVariables: z.boolean().optional(),
  GLGlobalVariables: z.record(z.string(), z.string()).optional(),
  onboardingDone: z.boolean().optional(),
});

const loreSettingsSchema = z.object({
  tokenBudget: z.number(),
  scanDepth: z.number(),
  recursiveScanning: z.boolean(),
  fullWordMatching: z.boolean().optional(),
});

const onnxModelFilesSchema = z.object({
  files: z.record(z.string(), z.string()),
  id: z.string(),
  name: z.string().optional(),
});

const sharedCharacterOptionalFields = {
  chats: z.array(rpcLegacyChatSchema).default(() => []),
  alternateGreetings: z.array(z.string()).optional(),
  creatorNotes: z.string().optional(),
  removedQuotes: z.boolean().optional(),
  firstMsgIndex: z.number().optional(),
  loreSettings: loreSettingsSchema.optional(),
  supaMemory: z.boolean().optional(),
  ttsMode: z.string().optional(),
  backgroundHTML: z.string().optional(),
  reloadKeys: z.number().optional(),
  backgroundCSS: z.string().optional(),
  virtualscript: z.string().optional(),
  lorePlus: z.boolean().optional(),
  trashTime: z.number().optional(),
  nickname: z.string().optional(),
  defaultVariables: z.string().optional(),
  lowLevelAccess: z.boolean().optional(),
  hideChatIcon: z.boolean().optional(),
  lastInteraction: z.number().optional(),
  ttsSpeech: z.string().optional(),
  ttsReadOnlyQuoted: z.boolean().optional(),
  exampleMessage: z.string().optional(),
  systemPrompt: z.string().optional(),
  replaceGlobalNote: z.string().optional(),
  additionalText: z.string().optional(),
  personality: z.string().optional(),
  scenario: z.string().optional(),
  translatorNote: z.string().optional(),
  additionalData: z
    .object({
      tag: z.array(z.string()).optional(),
      creator: z.string().optional(),
      character_version: z.string().optional(),
    })
    .optional(),
  depth_prompt: z.object({ depth: z.number(), prompt: z.string() }).optional(),
  additionalAssets: z.array(z.tuple([z.string(), z.string(), z.string()])).optional(),
  utilityBot: z.boolean().optional(),
  license: z.string().optional(),
  realmId: z.string().optional(),
  prebuiltAssetCommand: z.boolean().optional(),
  prebuiltAssetStyle: z.string().optional(),
  prebuiltAssetExclude: z.array(z.string()).optional(),
  modules: z.array(z.string()).optional(),
  coldstorage: z.string().optional(),
  coldStoragedChats: z.array(z.string()).optional(),
  oaiVoice: z.string().optional(),
  vits: onnxModelFilesSchema.optional(),
};

const rpcCharacterSchema: z.ZodType<character> = legacyCharacterSchema.extend(
  {
    ...sharedCharacterOptionalFields,
    exampleMessage: z.string().default(""),
    creatorNotes: z.string().default(""),
    systemPrompt: z.string().default(""),
    alternateGreetings: z.array(z.string()).default(() => []),
    personality: z.string().default(""),
    scenario: z.string().default(""),
    firstMsgIndex: z.number().default(0),
    replaceGlobalNote: z.string().default(""),
    additionalText: z.string().default(""),
    utilityBot: z.boolean().default(false),
    scriptstate: z
      .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
      .optional(),
    largePortrait: z.boolean().optional(),
    inlayViewScreen: z.boolean().optional(),
    imported: z.boolean().optional(),
    source: z.array(z.string()).optional(),
    group_only_greetings: z.array(z.string()).optional(),
    creation_date: z.number().optional(),
    modification_date: z.number().optional(),
    doNotChangeSeperateModels: z.boolean().optional(),
    escapeOutput: z.boolean().optional(),
    moduleNamespace: z.string().optional(),
    customModuleToggle: z.string().optional(),
    private: z.boolean().optional(),
  },
);

const rpcGroupChatSchema: z.ZodType<groupChat> = legacyGroupChatSchema.extend({
  ...sharedCharacterOptionalFields,
  suggestMessages: z.array(z.string()).optional(),
  orderByOrder: z.boolean().optional(),
  oneAtTime: z.boolean().optional(),
});

export const rpcLegacyCharacterSchema = z.union([
  rpcGroupChatSchema,
  rpcCharacterSchema,
]);

export const installablePluginSchema = pluginSchema;
export const installablePluginListSchema = z.array(pluginSchema);

const pluginDatabaseShape = {
  characters: z.array(rpcLegacyCharacterSchema).optional(),
  modules: z.array(risuModuleSchema).optional(),
  enabledModules: z.array(z.string()).optional(),
  moduleIntergration: z.string().optional(),
  temperature: z.number().optional(),
  maxContext: z.number().optional(),
  maxResponse: z.number().optional(),
  frequencyPenalty: z.number().optional(),
  PresensePenalty: z.number().optional(),
  seperateModelsForAxModels: z.boolean().optional(),
  seperateModels: seperateModelsSchema.optional(),
  pluginV2: z.array(pluginSchema).optional(),
  askRemoval: z.boolean().optional(),
  theme: z.string().optional(),
  textTheme: z.string().optional(),
  lineHeight: z.number().optional(),
  customCSS: z.string().optional(),
  guiHTML: z.string().optional(),
  colorSchemeName: z.string().optional(),
  characterOrder: z.array(z.union([z.string(), folderSchema])).optional(),
  personas: z.array(personaSchema).optional(),
  selectedPersona: z.number().optional(),
  pluginCustomStorage: z.record(z.string(), rpcPayloadSchema).optional(),
};

export const pluginDatabaseSchema: z.ZodType<PluginDatabase> = z.object({
  ...pluginDatabaseShape,
  plugins: z.array(pluginSchema).optional(),
});

export const pluginDatabaseLiteSchema: z.ZodType<PluginDatabaseLite> = z.object(
  pluginDatabaseShape,
);

export { colorSchemeSchema, customTextThemeSchema };
