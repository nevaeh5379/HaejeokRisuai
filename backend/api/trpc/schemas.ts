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
import type {
  AssetCatalogInput,
  SqlCreateChatBranchInput,
} from "../../../shared/storage/src/sqlStorageTypes.ts";
import {
  characterUpdateObjectSchema,
  groupChatUpdateObjectSchema,
  chatUpdateObjectSchema,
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

export const characterUpdateSchema: z.ZodType<CharacterUpdate> = characterUpdateObjectSchema;
export const groupChatUpdateSchema: z.ZodType<GroupChatUpdate> = groupChatUpdateObjectSchema;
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
export const messagePatchSchema: z.ZodType<MessagePatch> = messageSchema.partial();

/** Author note partial update schema. 작성자 노트 부분 수정 스키마. */
export const authorNoteUpdateSchema =
  z.strictObject({
    id: z.string().min(1).optional(),
    updatedAt: z.number().int().optional(),
    name: z.string().optional(),
    content: z.string().optional(),
  }) satisfies z.ZodType<AuthorNoteUpdate>;

/** Persona partial update schema. 페르소나 부분 수정 스키마. */
export const personaUpdateSchema: z.ZodType<PersonaUpdate> = z.strictObject({
  id: z.string().min(1).optional(),
  position: z.number().int().nonnegative().optional(),
  name: z.string().optional(),
  icon: z.string().optional(),
  personaPrompt: z.string().optional(),
  note: z.string().optional(),
  largePortrait: z.boolean().optional(),
  embeddedModule: risuModuleSchema.optional(),
});

/** Preset partial update schema. 프리셋 부분 수정 스키마. */
export const presetUpdateSchema = z.strictObject({
  id: z.string().min(1).optional(),
  position: z.number().int().nonnegative().optional(),
  ...presetSchema.partial().shape,
  name: z.string().optional(),
  image: z.string().optional(),
}) satisfies z.ZodType<PresetUpdate>;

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
    promptTemplate: preset.promptTemplate ?? undefined,
    thinkingTokens: preset.thinkingTokens ?? undefined,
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
  .transform((parsed): Database => {
    const base = databaseBase();
    return {
      ...base,
      ...parsed,
      promptTemplate: parsed.promptTemplate ?? base.promptTemplate,
      thinkingTokens: parsed.thinkingTokens ?? base.thinkingTokens,
      hypaV3Settings: parsed.hypaV3Settings
        ? { ...base.hypaV3Settings, ...parsed.hypaV3Settings }
        : base.hypaV3Settings,
      hypaV3Presets: parsed.hypaV3Presets
        ? parsed.hypaV3Presets.map((preset) => ({
            ...preset,
            settings: { ...base.hypaV3Settings, ...preset.settings },
          }))
        : base.hypaV3Presets,
    };
  });

const characterOrder = {
  position: z.number().int().nonnegative().optional(),
  chatFolders: z.array(chatFolderUpdateObjectSchema.extend({ id: z.string() })).optional(),
};
export const characterCreateSchema = characterUpdateObjectSchema.extend(characterOrder);
export const groupCreateSchema = groupChatUpdateObjectSchema.extend(characterOrder);

export const chatCreateSchema = chatUpdateObjectSchema.extend({ characterId: z.string() });
