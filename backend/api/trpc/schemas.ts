import { z } from "zod";
import type { AuthorNoteUpdate } from "../../../shared/protocol/domain/authorNote.ts";
import type {
  CharacterFields,
  CharacterUpdate,
} from "../../../shared/protocol/domain/character.ts";
import type {
  ChatFields,
  ChatFolderUpdate,
  ChatUpdate,
} from "../../../shared/protocol/domain/chat.ts";
import type {
  GroupChatFields,
  GroupChatUpdate,
} from "../../../shared/protocol/domain/groupChat.ts";
import type { Database } from "../../../shared/protocol/domain/legacy/database.ts";
import type { LorebookUpdate } from "../../../shared/protocol/domain/lorebook.ts";
import {
  FULL_MESSAGE_KEYS,
  type MessageFields,
  type MessagePatch,
} from "../../../shared/protocol/domain/message.ts";
import type { ModuleFields } from "../../../shared/protocol/domain/module.ts";
import {
  customScriptSchema,
  loreBookSchema,
  loreCacheSchema,
  moduleRequestRuleSchema,
  moduleUpdateSchema,
  risuModuleSchema,
} from "../../../shared/protocol/domain/moduleSchema.ts";
import type {
  PersonaFields,
  PersonaUpdate,
} from "../../../shared/protocol/domain/persona.ts";
import type { PluginLoadOptions } from "../../../shared/protocol/domain/pluginStorage.ts";
import type { PluginScript } from "../../../shared/protocol/domain/pluginTypes.ts";
import type {
  PresetFields,
  PresetUpdate,
} from "../../../shared/protocol/domain/preset.ts";
import {
  PRESET_SETTING_KEYS,
  presetSchema,
} from "../../../shared/protocol/domain/presetSchema.ts";
import type { PromptUpdate } from "../../../shared/protocol/domain/prompt.ts";
import { pluginSchema } from "../../../shared/protocol/domain/databaseValueSchemas.ts";
import {
  settingFieldsSchema,
  settingKeySchema,
  settingPatchSchema,
} from "../../../shared/protocol/domain/settingSchema.ts";
import { triggerscriptSchema } from "../../../shared/protocol/domain/triggerSchema.ts";
import { illustrationSettingsSchema } from "../../../shared/protocol/src/illustration.ts";
import type { SqlCommit } from "../../../shared/protocol/src/sqlCommit.ts";
import { createSqlCommitPayloadSchema } from "../../../shared/protocol/src/sqlCommitPayloadSchemas.ts";
import type {
  AssetCatalogInput,
  SqlCreateChatBranchInput,
} from "../../../shared/storage/src/sqlStorageTypes.ts";
import {
  hypaV2DataSchema,
  hypaV3DataSchema,
  messageSchema,
  pluginMetadataSchema,
  restoreRecordSchema,
} from "../../../drivers/common/domainSchemas.ts";
import { databaseBase } from "../../../drivers/common/legacyDatabaseBase.ts";
import {
  characterFieldsBase,
  chatFieldsBase,
  groupChatFieldsBase,
} from "../../../drivers/common/projectionBases.ts";

export {
  customScriptSchema,
  loreBookSchema,
  messageSchema,
  moduleUpdateSchema,
  pluginMetadataSchema,
  restoreRecordSchema,
  settingKeySchema,
  settingPatchSchema,
};

/** Shared pagination options schema. 공통 페이지네이션 옵션 스키마. */
export const pagingOptionsSchema = z.strictObject({
  offset: z.number(),
  limit: z.number(),
});

/** Shared optional pagination options schema. 공통 선택 페이지네이션 옵션 스키마. */
export const optionalPagingOptionsSchema = z
  .strictObject({
    offset: z.number().optional(),
    limit: z.number().optional(),
  })
  .optional();

/** Table data query options schema. 테이블 데이터 조회 옵션 스키마. */
export const tableDataOptionsSchema = z
  .strictObject({
    offset: z.number().optional(),
    limit: z.number().optional(),
    sortColumn: z.string().optional(),
    sortOrder: z.enum(["asc", "desc"]).optional(),
    search: z.string().optional(),
    columns: z.array(z.string()).optional(),
  })
  .optional();

/** Branch messages options schema. 분기 메시지 조회 옵션 스키마. */
export const branchMessagesOptionsSchema = z
  .strictObject({
    messageLimit: z.number().optional(),
    mode: z.enum(["full", "generation", "graph"]).optional(),
  })
  .optional();

/** Branch create input schema. 분기 생성 입력 스키마. */
export const branchCreateInputSchema: z.ZodType<SqlCreateChatBranchInput> =
  z.strictObject({
    id: z.string(),
    chatId: z.string(),
    parentBranchId: z.string().optional(),
    forkMessageId: z.string().optional(),
    reason: z.enum(["manual", "reroll"]),
    createdAt: z.number(),
  });

/** Plugin load options schema. 플러그인 로드 옵션 스키마. */
export const pluginLoadOptionsSchema: z.ZodType<PluginLoadOptions | undefined> =
  z.strictObject({ enabledOnly: z.boolean().optional() }).optional();

/** Plugin realArg patch schema. 플러그인 인자 패치 스키마. */
export const pluginRealArgSchema = z.record(
  z.string(),
  z.union([z.number(), z.string()]),
);

/** Plugin script payload schema. 플러그인 스크립트 페이로드 스키마. */
export const pluginScriptSchema: z.ZodType<PluginScript> = z.strictObject({
  pluginId: z.string(),
  script: z.string(),
});

/** Lorebook partial update schema. 로어북 부분 수정 스키마. */
export const lorebookUpdateSchema: z.ZodType<LorebookUpdate> = z.strictObject({
  name: z.string().optional(),
  data: z.array(loreBookSchema).optional(),
});

/** Global custom script patch schema. 전역 커스텀 스크립트 패치 스키마. */
export const customScriptPatchSchema = customScriptSchema.partial();

/** Asset catalog input entry schema. 에셋 카탈로그 입력 항목 스키마. */
export const assetCatalogInputSchema: z.ZodType<AssetCatalogInput> =
  z.strictObject({
    key: z.string(),
    size: z.number().nullable().optional(),
    etag: z.string().nullable().optional(),
  });

const loreSettingsSchema = z.strictObject({
  tokenBudget: z.number(),
  scanDepth: z.number(),
  recursiveScanning: z.boolean(),
  fullWordMatching: z.boolean().optional(),
});

const charBookExtensionsSchema = z.strictObject({
  risu_fullWordMatching: z.boolean().optional(),
  risu_case_sensitive: z.boolean().optional(),
  risu_activationPercent: z.number().optional(),
  risu_loreCache: loreCacheSchema.optional(),
  selectiveLogic: z.number().optional(),
  useProbability: z.boolean().optional(),
  probability: z.number().optional(),
  position: z.number().optional(),
  depth: z.number().optional(),
  role: z.number().optional(),
  delay: z.number().optional(),
  match_whole_words: z.boolean().optional(),
});

const charExtensionsSchema = z.strictObject({
  moduleSubModel: z.string().optional(),
  moduleSubModelRequestRules: z.array(moduleRequestRuleSchema).optional(),
  moduleNoneImage: z.boolean().optional(),
  pngExif: z.record(z.string(), z.string()).optional(),
  risuRealmImportId: z.string().optional(),
});

const gptSoVitsLangSchema = z.enum([
  "auto",
  "auto_yue",
  "en",
  "zh",
  "ja",
  "yue",
  "ko",
  "all_zh",
  "all_ja",
  "all_yue",
  "all_ko",
]);

const onboardingSchema = z.strictObject({
  enabled: z.boolean(),
  mode: z.enum(["form", "html"]),
  title: z.string().optional(),
  description: z.string().optional(),
  questions: z.array(
    z.strictObject({
      id: z.string(),
      title: z.string(),
      description: z.string().optional(),
      type: z.enum(["single", "multiple", "text"]),
      varName: z.string(),
      required: z.boolean().optional(),
      options: z.array(
        z.strictObject({ label: z.string(), value: z.string() }),
      ),
      placeholder: z.string().optional(),
    }),
  ),
  html: z.string().optional(),
  floatingButton: z.boolean().optional(),
});

const characterUpdateObjectSchema = z.strictObject({
    illustration: illustrationSettingsSchema.partial().optional(),
    type: z.literal("character").optional(),
    name: z.string().optional(),
    image: z.string().optional(),
    firstMessage: z.string().optional(),
    desc: z.string().optional(),
    notes: z.string().optional(),
    viewScreen: z.enum(["emotion", "none", "imggen"]).optional(),
    bias: z.array(z.tuple([z.string(), z.number()])).optional(),
    emotionImages: z.array(z.tuple([z.string(), z.string()])).optional(),
    globalLore: z.array(loreBookSchema).optional(),
    chaId: z.string().optional(),
    sdData: z.array(z.tuple([z.string(), z.string()])).optional(),
    newGenData: z
      .strictObject({
        prompt: z.string(),
        negative: z.string(),
        instructions: z.string(),
        emotionInstructions: z.string(),
      })
      .optional(),
    customscript: z.array(customScriptSchema).optional(),
    triggerscript: z.array(triggerscriptSchema).optional(),
    utilityBot: z.boolean().optional(),
    exampleMessage: z.string().optional(),
    removedQuotes: z.boolean().optional(),
    creatorNotes: z.string().optional(),
    systemPrompt: z.string().optional(),
    postHistoryInstructions: z.string().optional(),
    alternateGreetings: z.array(z.string()).optional(),
    tags: z.array(z.string()).optional(),
    creator: z.string().optional(),
    characterVersion: z.string().optional(),
    personality: z.string().optional(),
    scenario: z.string().optional(),
    firstMsgIndex: z.number().optional(),
    loreSettings: loreSettingsSchema.optional(),
    loreExt: charBookExtensionsSchema.optional(),
    additionalData: z
      .strictObject({
        tag: z.array(z.string()).optional(),
        creator: z.string().optional(),
        character_version: z.string().optional(),
      })
      .optional(),
    ttsMode: z.string().optional(),
    ttsSpeech: z.string().optional(),
    voicevoxConfig: z
      .strictObject({
        speaker: z.string().optional(),
        SPEED_SCALE: z.number().optional(),
        PITCH_SCALE: z.number().optional(),
        INTONATION_SCALE: z.number().optional(),
        VOLUME_SCALE: z.number().optional(),
      })
      .optional(),
    naittsConfig: z
      .strictObject({
        customvoice: z.boolean().optional(),
        voice: z.string().optional(),
        version: z.string().optional(),
      })
      .optional(),
    gptSoVitsConfig: z
      .strictObject({
        url: z.string().optional(),
        use_auto_path: z.boolean().optional(),
        ref_audio_path: z.string().optional(),
        use_long_audio: z.boolean().optional(),
        ref_audio_data: z
          .strictObject({ fileName: z.string(), assetId: z.string() })
          .optional(),
        volume: z.number().optional(),
        text_lang: gptSoVitsLangSchema.optional(),
        text: z.string().optional(),
        use_prompt: z.boolean().optional(),
        prompt: z.string().nullable().optional(),
        prompt_lang: gptSoVitsLangSchema.optional(),
        top_p: z.number().optional(),
        temperature: z.number().optional(),
        speed: z.number().optional(),
        top_k: z.number().optional(),
        text_split_method: z
          .enum(["cut0", "cut1", "cut2", "cut3", "cut4", "cut5"])
          .optional(),
      })
      .optional(),
    fishSpeechConfig: z
      .strictObject({
        model: z
          .strictObject({
            _id: z.string(),
            title: z.string(),
            description: z.string(),
          })
          .optional(),
        chunk_length: z.number(),
        normalize: z.boolean(),
      })
      .optional(),
    supaMemory: z.boolean().optional(),
    additionalAssets: z
      .array(z.tuple([z.string(), z.string(), z.string()]))
      .optional(),
    additionalAssetFolders: z
      .array(
        z.strictObject({
          id: z.string(),
          name: z.string(),
          parentId: z.string().optional(),
        }),
      )
      .optional(),
    additionalAssetFolderAssignments: z.record(z.string(), z.string()).optional(),
    ttsReadOnlyQuoted: z.boolean().optional(),
    replaceGlobalNote: z.string().optional(),
    backgroundHTML: z.string().optional(),
    reloadKeys: z.number().optional(),
    backgroundCSS: z.string().optional(),
    license: z.string().optional(),
    private: z.boolean().optional(),
    additionalText: z.string().optional(),
    oaiVoice: z.string().optional(),
    oaiTTSConfig: z
      .strictObject({
        enabled: z.boolean().optional(),
        baseURL: z.string().optional(),
        apiKey: z.string().optional(),
        model: z.string().optional(),
        voice: z.string().optional(),
        format: z.enum(["mp3", "opus", "aac", "flac", "wav", "pcm"]).optional(),
      })
      .optional(),
    virtualscript: z.string().optional(),
    scriptstate: z
      .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
      .optional(),
    depth_prompt: z
      .strictObject({ depth: z.number(), prompt: z.string() })
      .optional(),
    extentions: charExtensionsSchema.optional(),
    largePortrait: z.boolean().optional(),
    lorePlus: z.boolean().optional(),
    inlayViewScreen: z.boolean().optional(),
    hfTTS: z
      .strictObject({ model: z.string(), language: z.string() })
      .optional(),
    vits: z
      .strictObject({
        id: z.string(),
        name: z.string(),
        files: z.record(z.string(), z.string()),
      })
      .optional(),
    realmId: z.string().optional(),
    imported: z.boolean().optional(),
    trashTime: z.number().optional(),
    nickname: z.string().optional(),
    source: z.array(z.string()).optional(),
    group_only_greetings: z.array(z.string()).optional(),
    creation_date: z.number().optional(),
    modification_date: z.number().optional(),
    ccAssets: z
      .array(
        z.strictObject({
          type: z.string(),
          uri: z.string(),
          name: z.string(),
          ext: z.string(),
        }),
      )
      .optional(),
    defaultVariables: z.string().optional(),
    onboarding: onboardingSchema.optional(),
    lowLevelAccess: z.boolean().optional(),
    hideChatIcon: z.boolean().optional(),
    lastInteraction: z.number().optional(),
    translatorNote: z.string().optional(),
    doNotChangeSeperateModels: z.boolean().optional(),
    escapeOutput: z.boolean().optional(),
    prebuiltAssetCommand: z.boolean().optional(),
    prebuiltAssetStyle: z.string().optional(),
    prebuiltAssetExclude: z.array(z.string()).optional(),
    modules: z.array(z.string()).optional(),
    moduleNamespace: z.string().optional(),
    coldstorage: z.string().optional(),
    coldStoragedChats: z.array(z.string()).optional(),
    customModuleToggle: z.string().optional(),
  });

/** Character partial update schema. 캐릭터 부분 수정 스키마. */
export const characterUpdateSchema: z.ZodType<CharacterUpdate> =
  characterUpdateObjectSchema;

const groupChatUpdateObjectSchema = z.strictObject({
    type: z.literal("group").optional(),
    chaId: z.string().optional(),
    name: z.string().optional(),
    image: z.string().optional(),
    firstMessage: z.string().optional(),
    viewScreen: z.enum(["single", "multiple", "none", "emp"]).optional(),
    characters: z.array(z.string()).optional(),
    characterTalks: z.array(z.number()).optional(),
    characterActive: z.array(z.boolean()).optional(),
    globalLore: z.array(loreBookSchema).optional(),
    autoMode: z.boolean().optional(),
    useCharacterLore: z.boolean().optional(),
    emotionImages: z.array(z.tuple([z.string(), z.string()])).optional(),
    customscript: z.array(customScriptSchema).optional(),
    alternateGreetings: z.array(z.string()).optional(),
    creatorNotes: z.string().optional(),
    removedQuotes: z.boolean().optional(),
    firstMsgIndex: z.number().optional(),
    loreSettings: loreSettingsSchema.optional(),
    supaMemory: z.boolean().optional(),
    ttsMode: z.string().optional(),
    suggestMessages: z.array(z.string()).optional(),
    orderByOrder: z.boolean().optional(),
    backgroundHTML: z.string().optional(),
    reloadKeys: z.number().optional(),
    backgroundCSS: z.string().optional(),
    oneAtTime: z.boolean().optional(),
    virtualscript: z.string().optional(),
    lorePlus: z.boolean().optional(),
    trashTime: z.number().optional(),
    nickname: z.string().optional(),
    defaultVariables: z.string().optional(),
    lowLevelAccess: z.boolean().optional(),
    hideChatIcon: z.boolean().optional(),
    lastInteraction: z.number().optional(),
  });

/** Group chat partial update schema. 그룹 채팅 부분 수정 스키마. */
export const groupChatUpdateSchema: z.ZodType<GroupChatUpdate> =
  groupChatUpdateObjectSchema;

const btwSessionSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
  baseMessageCount: z.number(),
  messages: z.array(messageSchema),
  config: z.strictObject({
    promptPresetId: z.string().optional(),
    moduleIds: z.array(z.string()),
    toggleValues: z.record(z.string(), z.string()),
    jailbreakToggle: z.boolean(),
    pluginsEnabled: z.boolean(),
  }),
});

const chatUpdateObjectSchema = z.strictObject({
  id: z.string().optional(),
  characterId: z.string().optional(),
  position: z.number().optional(),
  lastDate: z.number().optional(),
  activeBranchId: z.string().optional(),
  note: z.string().optional(),
  globalAuthorNoteId: z.string().optional(),
  name: z.string().optional(),
  localLore: z.array(loreBookSchema).optional(),
  sdData: z.string().optional(),
  supaMemoryData: z.string().optional(),
  hypaV2Data: hypaV2DataSchema.optional(),
  lastMemory: z.string().optional(),
  suggestMessages: z.array(z.string()).optional(),
  isStreaming: z.boolean().optional(),
  activeStreamingDisplayOptimizationMode: z
    .enum(["off", "balanced", "strong"])
    .optional(),
  scriptstate: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
    .optional(),
  modules: z.array(z.string()).optional(),
  bindedPersona: z.string().optional(),
  fmIndex: z.number().optional(),
  hypaV3Data: hypaV3DataSchema.optional(),
  folderId: z.string().nullable().optional(),
  bookmarks: z
    .array(
      z.strictObject({
        messageId: z.string(),
        name: z.string().optional(),
      }),
    )
    .optional(),
  useLocallySetGlobalVariables: z.boolean().optional(),
  GLGlobalVariables: z.record(z.string(), z.string()).optional(),
  onboardingDone: z.boolean().optional(),
  btwSessions: z.array(btwSessionSchema).optional(),
  activeBtwSessionId: z.string().optional(),
});

/** Chat partial update schema. 채팅 부분 수정 스키마. */
export const chatUpdateSchema: z.ZodType<ChatUpdate> = chatUpdateObjectSchema;

const chatFolderUpdateObjectSchema = z.strictObject({
  id: z.string().optional(),
  name: z.string().optional(),
  color: z.string().optional(),
  folded: z.boolean().optional(),
});

/** Chat folder partial update schema. 채팅 폴더 부분 수정 스키마. */
export const chatFolderUpdateSchema: z.ZodType<ChatFolderUpdate> =
  chatFolderUpdateObjectSchema;

/** Message partial patch schema. 메시지 부분 수정 스키마. */
export const messagePatchSchema: z.ZodType<MessagePatch> = messageSchema
  .omit({ chatId: true })
  .partial();

/** Author note partial update schema. 작성자 노트 부분 수정 스키마. */
export const authorNoteUpdateSchema: z.ZodType<AuthorNoteUpdate> =
  z.strictObject({
    name: z.string().optional(),
    content: z.string().optional(),
  });

/** Persona partial update schema. 페르소나 부분 수정 스키마. */
export const personaUpdateSchema: z.ZodType<PersonaUpdate> = z.strictObject({
  name: z.string().optional(),
  icon: z.string().optional(),
  personaPrompt: z.string().optional(),
  note: z.string().optional(),
  largePortrait: z.boolean().optional(),
  embeddedModule: risuModuleSchema.optional(),
});

/** Preset partial update schema. 프리셋 부분 수정 스키마. */
export const presetUpdateSchema: z.ZodType<PresetUpdate> = z.strictObject({
  ...presetSchema.partial().shape,
  name: z.string().optional(),
  image: z.string().optional(),
});

/** Prompt settings partial update schema. 프롬프트 설정 부분 수정 스키마. */
export const promptUpdateSchema: z.ZodType<PromptUpdate> = z.strictObject({
  mainPrompt: z.string().optional(),
  jailbreak: z.string().optional(),
  globalNote: z.string().optional(),
  formatingOrder: presetSchema.shape.formatingOrder.optional(),
  promptTemplate: presetSchema.shape.promptTemplate.optional(),
  promptPreprocess: z.boolean().optional(),
  promptSettings: presetSchema.shape.promptSettings.optional(),
  autoSuggestPrompt: z.string().optional(),
  autoSuggestPrefix: z.string().optional(),
  autoSuggestClean: z.boolean().optional(),
  groupTemplate: z.string().optional(),
  groupOtherBotRole: z.string().optional(),
  systemContentReplacement: z.string().optional(),
  systemRoleReplacement: z.enum(["user", "assistant"]).optional(),
  instructChatTemplate: z.string().optional(),
  JinjaTemplate: z.string().optional(),
  additionalPrompt: z.string().optional(),
  descriptionPrefix: z.string().optional(),
  emotionPrompt: z.string().optional(),
  emotionPrompt2: z.string().optional(),
  supaMemoryPrompt: z.string().optional(),
  translatorPrompt: z.string().optional(),
  igpPrompt: z.string().optional(),
});

/** Character field key schema. 캐릭터 필드 키 스키마. */
export const characterFieldKeySchema: z.ZodType<keyof CharacterFields> =
  z.enum([
    "illustration", "type", "name", "image", "firstMessage", "desc", "notes",
    "viewScreen", "bias", "emotionImages", "globalLore", "chaId", "sdData",
    "newGenData", "customscript", "triggerscript", "utilityBot", "exampleMessage",
    "removedQuotes", "creatorNotes", "systemPrompt", "postHistoryInstructions",
    "alternateGreetings", "tags", "creator", "characterVersion", "personality",
    "scenario", "firstMsgIndex", "loreSettings", "loreExt", "additionalData",
    "ttsMode", "ttsSpeech", "voicevoxConfig", "naittsConfig", "gptSoVitsConfig",
    "fishSpeechConfig", "supaMemory", "additionalAssets", "additionalAssetFolders",
    "additionalAssetFolderAssignments", "ttsReadOnlyQuoted", "replaceGlobalNote",
    "backgroundHTML", "reloadKeys", "backgroundCSS", "license", "private",
    "additionalText", "oaiVoice", "oaiTTSConfig", "virtualscript", "scriptstate",
    "depth_prompt", "extentions", "largePortrait", "lorePlus", "inlayViewScreen",
    "hfTTS", "vits", "realmId", "imported", "trashTime", "nickname", "source",
    "group_only_greetings", "creation_date", "modification_date", "ccAssets",
    "defaultVariables", "onboarding", "lowLevelAccess", "hideChatIcon",
    "lastInteraction", "translatorNote", "doNotChangeSeperateModels",
    "escapeOutput", "prebuiltAssetCommand", "prebuiltAssetStyle",
    "prebuiltAssetExclude", "modules", "moduleNamespace", "coldstorage",
    "coldStoragedChats", "customModuleToggle",
  ]);

/** Group chat field key schema. 그룹 채팅 필드 키 스키마. */
export const groupChatFieldKeySchema: z.ZodType<keyof GroupChatFields> =
  z.enum([
    "type", "chaId", "name", "image", "firstMessage", "viewScreen",
    "characters", "characterTalks", "characterActive", "globalLore", "autoMode",
    "useCharacterLore", "emotionImages", "customscript", "alternateGreetings",
    "creatorNotes", "removedQuotes", "firstMsgIndex", "loreSettings",
    "supaMemory", "ttsMode", "suggestMessages", "orderByOrder",
    "backgroundHTML", "reloadKeys", "backgroundCSS", "oneAtTime",
    "virtualscript", "lorePlus", "trashTime", "nickname", "defaultVariables",
    "lowLevelAccess", "hideChatIcon", "lastInteraction",
  ]);

/** Chat field key schema. 채팅 필드 키 스키마. */
export const chatFieldKeySchema: z.ZodType<keyof ChatFields> = z.enum([
  "id", "characterId", "position", "lastDate", "activeBranchId", "note",
  "globalAuthorNoteId", "name", "localLore", "sdData", "supaMemoryData",
  "hypaV2Data", "lastMemory", "suggestMessages", "isStreaming",
  "activeStreamingDisplayOptimizationMode", "scriptstate", "modules",
  "bindedPersona", "fmIndex", "hypaV3Data", "folderId", "bookmarks",
  "useLocallySetGlobalVariables", "GLGlobalVariables", "onboardingDone",
  "btwSessions", "activeBtwSessionId",
]);

/** Message field key schema. 메시지 필드 키 스키마. */
export const messageFieldKeySchema: z.ZodType<keyof MessageFields> =
  z.enum(FULL_MESSAGE_KEYS);

/** Author note list key schema. 작성자 노트 목록 키 스키마. */
export const authorNoteListKeySchema = z.enum(["name", "updatedAt"]);

/** Persona field key schema. 페르소나 필드 키 스키마. */
export const personaFieldKeySchema: z.ZodType<keyof PersonaFields> = z.enum([
  "id", "position", "name", "icon", "personaPrompt", "note",
  "largePortrait", "embeddedModule",
]);

/** Preset field key schema. 프리셋 필드 키 스키마. */
export const presetFieldKeySchema: z.ZodType<keyof PresetFields> = z.enum([
  "id", "position", "name", "image", ...PRESET_SETTING_KEYS,
]);

/** Module field key schema. 모듈 필드 키 스키마. */
export const moduleFieldKeySchema: z.ZodType<keyof ModuleFields> = z.enum([
  "id", "position", "name", "description", "lorebook", "regex", "cjs",
  "trigger", "lowLevelAccess", "hideIcon", "backgroundEmbedding", "assets",
  "namespace", "customModuleToggle", "mcp", "icon", "folderId", "subModel",
  "subModelRequestRules",
]);

/** Message search scope schema. 메시지 검색 범위 스키마. */
export const messageSearchScopeSchema = z
  .enum(["all", "active", "cold"])
  .optional();

const rawSqlCommitSchema = createSqlCommitPayloadSchema(256);

type RawSqlCommitPayload = z.infer<typeof rawSqlCommitSchema>;

function normalizePluginStorageSection(
  section: RawSqlCommitPayload["pluginStorage"],
): SqlCommit["pluginStorage"] {
  if (!section) return undefined;
  return {
    upserts: section.upserts ?? [],
    deletes: section.deletes ?? [],
    clear: section.clear,
  };
}

function normalizePresetsSection(
  section: RawSqlCommitPayload["presets"],
): SqlCommit["presets"] {
  if (!section) return undefined;
  return {
    upserts: section.upserts ?? [],
    deletes: section.deletes ?? [],
    order: section.order,
    activeId: section.activeId,
  };
}

function normalizeModulesSection(
  section: RawSqlCommitPayload["modules"],
): SqlCommit["modules"] {
  if (!section) return undefined;
  return {
    upserts: section.upserts ?? [],
    deletes: section.deletes ?? [],
    order: section.order,
  };
}

function normalizePluginsSection(
  section: RawSqlCommitPayload["plugins"],
): SqlCommit["plugins"] {
  if (!section) return undefined;
  return {
    upserts: section.upserts ?? [],
    deletes: section.deletes ?? [],
    order: section.order,
    scripts: section.scripts,
    enabled: section.enabled,
  };
}

function normalizeManifestIds<T extends { ids?: string[] }>(
  rows: readonly T[] | undefined,
): Array<Omit<T, "ids"> & { ids: string[] }> {
  return (rows ?? []).map((row) => ({ ...row, ids: row.ids ?? [] }));
}

function normalizeSqlCommitInput(raw: RawSqlCommitPayload): SqlCommit {
  return {
    idempotencyKey: raw.idempotencyKey,
    replaceAll: raw.replaceAll,
    action: raw.action,
    authorNotes: raw.authorNotes,
    baseRevision: raw.baseRevision,
    root: {
      upserts: raw.root?.upserts ?? [],
      deletes: raw.root?.deletes ?? [],
    },
    pluginStorage: normalizePluginStorageSection(raw.pluginStorage),
    presets: normalizePresetsSection(raw.presets),
    modules: normalizeModulesSection(raw.modules),
    plugins: normalizePluginsSection(raw.plugins),
    characters: raw.characters ?? [],
    characterTouches: raw.characterTouches,
    characterIds: raw.characterIds,
    characterDeletes: raw.characterDeletes,
    chats: raw.chats ?? [],
    chatManifests: normalizeManifestIds(raw.chatManifests),
    chatDeletes: raw.chatDeletes,
    messages: raw.messages ?? [],
    messageManifests: normalizeManifestIds(raw.messageManifests),
    messageDeletes: raw.messageDeletes
      ? normalizeManifestIds(raw.messageDeletes)
      : undefined,
  };
}

/**
 * Typed tRPC input schema for `root.commit`.
 * `root.commit`의 타입 지정 tRPC 입력 스키마.
 */
export const sqlCommitInputSchema = rawSqlCommitSchema.transform(
  normalizeSqlCommitInput,
);

const replaceChatSchema = z
  .strictObject({
    ...chatUpdateObjectSchema.shape,
    bookmarks: z.array(z.string()).optional(),
    bookmarkNames: z.record(z.string(), z.string()).optional(),
    message: z.array(messageSchema).optional(),
    messagesLoaded: z.boolean().optional(),
    messagesFullyLoaded: z.boolean().optional(),
    messageOffset: z.number().optional(),
    messageTotal: z.number().optional(),
    preventMessageCompaction: z.boolean().optional(),
    detailsLoaded: z.boolean().optional(),
  })
  .transform((chat) => {
    const { folderId, ...rest } = chat;
    const base = chatFieldsBase();
    return {
      id: base.id,
      characterId: base.characterId,
      position: base.position,
      note: base.note,
      name: base.name,
      localLore: base.localLore,
      ...rest,
      folderId: folderId ?? undefined,
      message: chat.message ?? [],
    };
  });

const replaceChatFolderSchema = z.strictObject({
  id: z.string(),
  name: z.string().optional(),
  color: z.string().optional(),
  folded: z.boolean().default(false),
});

const replaceCharacterSchema = z
  .strictObject({
    ...characterUpdateObjectSchema.shape,
    type: z.literal("character").optional(),
    chats: z.array(replaceChatSchema).optional(),
    chatFolders: z.array(replaceChatFolderSchema).optional(),
    chatPage: z.number().optional(),
    detailsLoaded: z.boolean().optional(),
  })
  .transform((char) => ({
    ...characterFieldsBase(),
    ...char,
    type: "character" as const,
    chats: char.chats ?? [],
    chatFolders: char.chatFolders ?? [],
    chatPage: char.chatPage ?? 0,
  }));

const replaceGroupSchema = z
  .strictObject({
    ...groupChatUpdateObjectSchema.shape,
    type: z.literal("group"),
    chats: z.array(replaceChatSchema).optional(),
    chatFolders: z.array(replaceChatFolderSchema).optional(),
    chatPage: z.number().optional(),
    detailsLoaded: z.boolean().optional(),
  })
  .transform((group) => ({
    ...groupChatFieldsBase(),
    ...group,
    type: "group" as const,
    chats: group.chats ?? [],
    chatFolders: group.chatFolders ?? [],
    chatPage: group.chatPage ?? 0,
  }));

const replacePresetSchema = z
  .strictObject({
    ...presetSchema.partial().shape,
    id: z.string().optional(),
    name: z.string().optional(),
    image: z.string().optional(),
    openAIKey: z.string().optional(),
    forceReplaceUrl2: z.string().optional(),
  })
  .transform((preset) => ({
    ...presetSchema.parse({}),
    ...preset,
    name: preset.name ?? "",
  }));

const replaceAuthorNoteRowSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  content: z.string(),
  contentHash: z.string(),
  updatedAt: z.number(),
});

/**
 * Typed tRPC input schema for `root.replace`, overlaying validated fields onto
 * a fresh `databaseBase()`.
 * 검증된 필드를 새 `databaseBase()`에 병합하는 `root.replace`용 tRPC 입력 스키마.
 */
export const replaceDatabaseInputSchema: z.ZodType<Database> = z
  .strictObject({
    ...settingFieldsSchema.partial().shape,
    plugins: z.array(pluginSchema).optional(),
    characters: z
      .array(z.union([replaceCharacterSchema, replaceGroupSchema]))
      .optional(),
    botPresets: z.array(replacePresetSchema).optional(),
    botPresetsId: z.number().optional(),
    globalAuthorNotes: z.array(replaceAuthorNoteRowSchema).optional(),
    globalAuthorNoteSettings: z
      .strictObject({ allowScriptWrite: z.boolean() })
      .optional(),
    username: z.string().optional(),
    userIcon: z.string().optional(),
    userNote: z.string().optional(),
    personaPrompt: z.string().optional(),
    isSql: z.boolean().optional(),
  })
  .transform((parsed): Database => ({
    ...databaseBase(),
    ...parsed,
  }));
