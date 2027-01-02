import { z } from "zod";
import type { CharacterOnboarding } from "./databaseRecords.ts";
import { illustrationSchema, illustrationSettingsSchema } from "../src/illustration.ts";
import { openAIChatSchema } from "./chatMessageSchemas.ts";
import { hypaV2DataSchema, hypaV3DataSchema } from "./hypaMemory.ts";
import {
  customScriptSchema,
  loreBookSchema,
  moduleRequestRuleSchema,
  optionalLoreCacheSchema,
  storedModulePayloadSchema,
} from "./moduleSchema.ts";
import { pluginSchema } from "./databaseValueSchemas.ts";
import { presetPatchSchema } from "./presetSchema.ts";
import { scalarValueSchema } from "./primitives.ts";
import { triggerscriptSchema } from "./triggerSchema.ts";
import { settingKeySchema, settingValueSchema } from "./settingSchema.ts";

export { hypaV2DataSchema, hypaV3DataSchema, openAIChatSchema };

/** Persisted module record payload reused across restore, backup, and sync schemas. 복원·백업·동기화 스키마에서 공용으로 사용하는 저장 모듈 레코드 페이로드. */
export const moduleDataSchema = storedModulePayloadSchema;

/** Persisted preset record payload reused across restore, backup, and sync schemas. 복원·백업·동기화 스키마에서 공용으로 사용하는 저장 프리셋 레코드 페이로드. */
export const presetDataSchema = z.object({
  ...presetPatchSchema.shape,
  id: z.string().optional(),
  position: z.number().optional(),
  name: z.string().optional(),
  image: z.string().optional(),
  openAIKey: z.string().optional(),
  forceReplaceUrl2: z.string().optional(),
});

/** Persisted plugin metadata payload without its script body. 스크립트 본문을 제외한 저장 플러그인 메타데이터 페이로드. */
export const pluginDataSchema = pluginSchema
  .omit({ script: true })
  .extend({ id: z.string().optional(), position: z.number().optional() });

export const contextTokenBreakdownSchema = z.object({
  prompt: z.number(),
  persona: z.number(),
  description: z.number(),
  lorebook: z.number(),
  memory: z.number(),
  chat: z.number(),
});

export const messageGenerationInfoSchema = z.object({
  model: z.string().optional(),
  generationId: z.string().optional(),
  inputTokens: z.number().optional(),
  outputTokens: z.number().optional(),
  maxContext: z.number().optional(),
  contextBreakdown: contextTokenBreakdownSchema.optional(),
  stageTiming: z
    .object({
      stage1: z.number().optional(),
      stage2: z.number().optional(),
      stage3: z.number().optional(),
      stage4: z.number().optional(),
    })
    .optional(),
});

export const messagePresetInfoSchema = z.object({
  promptName: z.string().optional(),
  promptToggles: z
    .array(
      z.object({
        key: z.string(),
        value: z.string().nullable().transform((value) => value ?? ""),
      }),
    )
    .optional(),
  promptText: z.array(openAIChatSchema).optional(),
});

/** Message payload stored inside chat or branch records. */
export const messageSchema = z.object({
  illustrations: z.array(illustrationSchema),
  role: z.enum(["user", "char"]),
  data: z.string(),
  saying: z.string(),
  chatId: z.string(),
  position: z.number().optional(),
  time: z.number(),
  generationInfo: messageGenerationInfoSchema,
  promptInfo: messagePresetInfoSchema,
  name: z.string(),
  otherUser: z.boolean(),
  disabled: z.union([z.boolean(), z.literal("allBefore")]),
  isComment: z.boolean(),
});

/**
 * Lorebook evaluation settings attached to a character or group chat.
 * 캐릭터 또는 그룹 채팅에 연결된 로어북 평가 설정.
 */
export const loreSettingsSchema = z.strictObject({
  tokenBudget: z.number(),
  scanDepth: z.number(),
  recursiveScanning: z.boolean(),
  fullWordMatching: z.boolean().optional(),
});

/**
 * Known extension fields on a character card `character_book.extensions` object.
 * 캐릭터 카드 `character_book.extensions` 객체의 알려진 확장 필드.
 */
export const charBookExtensionsSchema = z.object({
  risu_fullWordMatching: z.boolean().optional(),
  risu_case_sensitive: z.boolean().optional(),
  risu_activationPercent: z.number().optional(),
  risu_loreCache: optionalLoreCacheSchema,
  selectiveLogic: z.number().optional(),
  useProbability: z.boolean().optional(),
  probability: z.number().optional(),
  position: z.number().optional(),
  depth: z.number().optional(),
  role: z.number().optional(),
  delay: z.number().optional(),
  match_whole_words: z.boolean().optional(),
});

const charExtensionsSchema = z.object({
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

/**
 * Single option inside a character onboarding question.
 * 캐릭터 온보딩 질문 내부의 선택지 하나.
 */
export const onboardingOptionSchema = z.strictObject({
  label: z.string(),
  value: z.string(),
});

/**
 * Single question displayed in a character onboarding form.
 * 캐릭터 온보딩 폼에 표시되는 질문 하나.
 */
export const onboardingQuestionSchema = z.strictObject({
  id: z.string(),
  title: z.string(),
  description: z.string().optional(),
  type: z.enum(["single", "multiple", "text"]),
  varName: z.string(),
  required: z.boolean().optional(),
  options: z.array(onboardingOptionSchema),
  placeholder: z.string().optional(),
});

/**
 * Creator-defined onboarding configuration shown before a chat starts.
 * 채팅 시작 전에 표시되는 제작자 정의 온보딩 설정.
 */
export const onboardingSchema = z.strictObject({
  enabled: z.boolean(),
  mode: z.enum(["form", "html"]),
  title: z.string().optional(),
  description: z.string().optional(),
  questions: z.array(onboardingQuestionSchema),
  html: z.string().optional(),
  floatingButton: z.boolean().optional(),
}) satisfies z.ZodType<CharacterOnboarding>;

const characterVitsSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  files: z.record(z.string(), z.string()),
});

export const characterUpdateObjectSchema = z.object({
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
      ref_audio_data: z.strictObject({ fileName: z.string(), assetId: z.string() }).optional(),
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
      text_split_method: z.enum(["cut0", "cut1", "cut2", "cut3", "cut4", "cut5"]).optional(),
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
  additionalAssets: z.array(z.tuple([z.string(), z.string(), z.string()])).optional(),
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
  scriptstate: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  depth_prompt: z.strictObject({ depth: z.number(), prompt: z.string() }).optional(),
  extentions: charExtensionsSchema.optional(),
  largePortrait: z.boolean().optional(),
  lorePlus: z.boolean().optional(),
  inlayViewScreen: z.boolean().optional(),
  hfTTS: z.strictObject({ model: z.string(), language: z.string() }).optional(),
  vits: characterVitsSchema.optional(),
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
  prebuiltAssetCommand: z
    .union([
      z.boolean(),
      z.string().transform((value) => value.length > 0 && value !== "false"),
    ])
    .optional(),
  prebuiltAssetStyle: z.string().optional(),
  prebuiltAssetExclude: z.array(z.string()).optional(),
  modules: z.array(z.string()).optional(),
  moduleNamespace: z.string().optional(),
  coldstorage: z.string().optional(),
  coldStoragedChats: z.array(z.string()).optional(),
  customModuleToggle: z
    .union([
      z.string(),
      z
        .record(z.string(), scalarValueSchema)
        .transform((value) =>
          Object.keys(value).length === 0 ? "" : JSON.stringify(value),
        ),
    ])
    .optional(),
});

export const groupChatUpdateObjectSchema = z.object({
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

export const btwSessionSchema = z.strictObject({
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

export const chatUpdateObjectSchema = z.object({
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
  activeStreamingDisplayOptimizationMode: z.enum(["off", "balanced", "strong"]).optional(),
  scriptstate: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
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

export const authorNoteRecordSchema = z.object({
  id: z.string(),
  name: z.string(),
  content: z.string(),
  contentHash: z.string(),
  updatedAt: z.number(),
});

export const branchRecordSchema = z.object({
  id: z.string(),
  chatId: z.string().optional(),
  parentBranchId: z.string().nullish(),
  forkMessageId: z.string().nullish(),
  headMessageId: z.string().nullish(),
  reason: z.enum(["root", "manual", "reroll"]),
  createdAt: z.number().optional(),
});

/** Concrete discriminated schema of a staged backup restore record. */
const backupCharacterFields = {
  reloadKeys: z
    .number()
    .nullable()
    .transform((value) => value ?? undefined)
    .optional(),
  chatFolders: z
    .array(
      z.object({
        id: z.string(),
        name: z.string().optional(),
        color: z.string().optional(),
        folded: z.boolean().optional(),
      }),
    )
    .optional(),
  chatPage: z.number().optional(),
};
export const backupCharacterSchema = z.union([
  characterUpdateObjectSchema.extend({
    ...backupCharacterFields,
    vits: characterVitsSchema
      .nullable()
      .transform((value) => value ?? undefined)
      .optional(),
  }),
  groupChatUpdateObjectSchema.extend({ ...backupCharacterFields, type: z.literal("group") }),
]);
/**
 * Normalizes a plugin custom storage value to a string, accepting unstringified
 * JSON values emitted by older `main` backups.
 * 구 `main` 백업에서 문자열화되지 않고 방출된 JSON 값을 수용해 플러그인 커스텀 스토리지 값을 문자열로 정규화한다.
 */
export const pluginStorageValueSchema = z
  .union([z.string(), z.number(), z.boolean(), z.null(), z.instanceof(Object)])
  .transform((value) =>
    typeof value === "string" ? value : JSON.stringify(value),
  );

export const restoreRecordSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("author-note"),
    data: authorNoteRecordSchema,
  }),
  z.object({
    type: z.literal("author-note-settings"),
    allowScriptWrite: z.boolean(),
  }),
  z.object({
    type: z.literal("meta"),
    formatVersion: z.literal(1),
    revision: z.number(),
  }),
  z.object({
    type: z.literal("setting"),
    key: settingKeySchema,
    value: settingValueSchema.nonoptional(),
  }),
  z.object({
    type: z.literal("plugin-storage"),
    key: z.string(),
    value: pluginStorageValueSchema,
  }),
  z.object({
    type: z.literal("plugin"),
    position: z.number(),
    id: z.string(),
    data: pluginDataSchema,
    script: z.string(),
  }),
  z.object({
    type: z.literal("module"),
    position: z.number(),
    id: z.string(),
    data: moduleDataSchema,
  }),
  z.object({
    type: z.literal("preset"),
    position: z.number(),
    id: z.string(),
    data: presetDataSchema,
  }),
  z.object({
    type: z.literal("character"),
    position: z.number(),
    id: z.string(),
    data: backupCharacterSchema,
  }),
  z.object({
    type: z.literal("chat"),
    characterId: z.string(),
    position: z.number(),
    id: z.string(),
    data: chatUpdateObjectSchema,
  }),
  z.object({
    type: z.literal("branch"),
    chatId: z.string(),
    data: branchRecordSchema,
  }),
  z.object({
    type: z.literal("active-branch"),
    chatId: z.string(),
    branchId: z.string(),
  }),
  z.object({
    type: z.literal("message"),
    chatId: z.string(),
    id: z.string(),
    position: z.number(),
    parentMessageId: z
      .string()
      .nullable()
      .transform((value) => value ?? undefined)
      .optional(),
    originBranchId: z.string(),
    data: messageSchema.partial(),
  }),
  z.object({
    type: z.literal("cold-storage"),
    key: z.string(),
    value: z.string(),
  }),
]);

export type RestoreRecord = z.infer<typeof restoreRecordSchema>;
