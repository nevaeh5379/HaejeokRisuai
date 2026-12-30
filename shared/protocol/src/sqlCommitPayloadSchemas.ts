import { z } from "zod";
import type { PresetFields } from "../domain/preset.ts";
import { presetSchema } from "../domain/presetSchema.ts";

/**
 * Declares known fields strictly while preserving unmodeled legacy extensions.
 * 알려진 필드는 엄격히 선언하면서 모델링되지 않은 레거시 확장 필드는 보존한다.
 */
function extensiblePayloadSchema<T extends z.ZodRawShape>(shape: T) {
  return z.strictObject(shape);
}

const nullableString = z.string().nullish();
const nullableNumber = z.number().nullish();
const coercibleNumber = z.union([z.number(), z.string()]).nullish();
const coercibleBoolean = z.union([z.boolean(), z.number(), z.string()]).nullish();
const stringList = z.array(z.string()).nullish();

const loreBookEntrySchema = z.strictObject({
  key: z.string(),
  secondkey: z.string(),
  insertorder: z.number(),
  comment: z.string(),
  content: z.string(),
  mode: z.enum(["multiple", "constant", "normal", "child", "folder"]),
  alwaysActive: z.boolean(),
  selective: z.boolean(),
  extentions: z
    .strictObject({ risu_case_sensitive: z.boolean().optional() })
    .optional(),
  activationPercent: z.number().optional(),
  loreCache: z
    .strictObject({ key: z.string(), data: z.array(z.string()) })
    .optional(),
  useRegex: z.boolean().optional(),
  bookVersion: z.number().optional(),
  id: z.string().optional(),
  folder: z.string().optional(),
});

export const characterDataSchema = extensiblePayloadSchema({
  type: z.enum(["character", "group"]).nullish(),
  chaId: nullableString,
  name: nullableString,
  image: nullableString,
  firstMessage: nullableString,
  desc: nullableString,
  notes: nullableString,
  creatorNotes: nullableString,
  systemPrompt: nullableString,
  postHistoryInstructions: nullableString,
  personality: nullableString,
  scenario: nullableString,
  exampleMessage: nullableString,
  creator: nullableString,
  characterVersion: nullableString,
  nickname: nullableString,
  viewScreen: nullableString,
  realmId: nullableString,
  license: nullableString,
  defaultVariables: nullableString,
  additionalText: nullableString,
  translatorNote: nullableString,
  backgroundHTML: nullableString,
  backgroundCSS: nullableString,
  chatPage: coercibleNumber,
  firstMsgIndex: coercibleNumber,
  creation_date: coercibleNumber,
  modification_date: coercibleNumber,
  lastInteraction: coercibleNumber,
  trashTime: coercibleNumber,
  utilityBot: coercibleBoolean,
  private: coercibleBoolean,
  removedQuotes: coercibleBoolean,
  supaMemory: coercibleBoolean,
  lorePlus: coercibleBoolean,
  inlayViewScreen: coercibleBoolean,
  largePortrait: coercibleBoolean,
  ttsReadOnlyQuoted: coercibleBoolean,
  lowLevelAccess: coercibleBoolean,
  hideChatIcon: coercibleBoolean,
  doNotChangeSeperateModels: coercibleBoolean,
  escapeOutput: coercibleBoolean,
  prebuiltAssetCommand: coercibleBoolean,
  prebuiltAssetStyle: nullableString,
  autoMode: coercibleBoolean,
  useCharacterLore: coercibleBoolean,
  orderByOrder: coercibleBoolean,
  oneAtTime: coercibleBoolean,
  source: stringList,
  alternateGreetings: stringList,
  group_only_greetings: stringList,
  tags: stringList,
  characters: stringList,
  characterTalks: z.array(z.number()).nullish(),
  characterActive: z.array(z.boolean()).nullish(),
  modules: stringList,
  coldStoragedChats: stringList,
  suggestMessages: stringList,
  prebuiltAssetExclude: stringList,
  replaceGlobalNote: nullableString,
  bias: z.array(z.tuple([z.string(), z.number()])).nullish(),
  emotionImages: z.array(z.tuple([z.string(), z.string()])).nullish(),
  sdData: z.array(z.tuple([z.string(), z.string()])).nullish(),
  chatFolders: z
    .array(
      z.strictObject({
        id: z.string(),
        name: z.string().nullish(),
        color: z.string().nullish(),
        folded: z.boolean().nullish(),
      }),
    )
    .nullish(),
  globalLore: z.array(loreBookEntrySchema).nullish(),
  customscript: z
    .array(
      z.strictObject({
        comment: z.string(),
        in: z.string(),
        out: z.string(),
        type: z.string(),
        flag: z.string().optional(),
        ableFlag: z.boolean().optional(),
      }),
    )
    .nullish(),
  triggerscript: z
    .array(
      z.strictObject({
        comment: z.string(),
        type: z.enum([
          "start",
          "manual",
          "output",
          "input",
          "display",
          "request",
        ]),
        conditions: z.array(
          z.strictObject({
            type: z.string(),
            var: z.string().optional(),
            value: z.string().optional(),
            operator: z.string().optional(),
            type2: z.string().optional(),
            depth: z.number().optional(),
            matchType: z.string().optional(),
          }),
        ),
        effect: z.array(
          z.strictObject({
            type: z.string(),
            var: z.string().optional(),
            value: z.string().optional(),
            operator: z.string().optional(),
            valueType: z.string().optional(),
            indent: z.number().optional(),
            code: z.string().optional(),
            inputVar: z.string().optional(),
            outputVar: z.string().optional(),
            prompt: z.string().optional(),
            model: z.string().optional(),
            role: z.string().optional(),
            index: z.string().optional(),
            indexType: z.string().optional(),
            source: z.string().optional(),
            sourceType: z.string().optional(),
            target: z.string().optional(),
            targetType: z.string().optional(),
            result: z.string().optional(),
            resultType: z.string().optional(),
            regex: z.string().optional(),
            regexType: z.string().optional(),
            flags: z.string().optional(),
            flagsType: z.string().optional(),
            replacement: z.string().optional(),
            replacementType: z.string().optional(),
            delimiter: z.string().optional(),
            delimiterType: z.string().optional(),
            search: z.string().optional(),
            searchType: z.string().optional(),
            start: z.string().optional(),
            startType: z.string().optional(),
            end: z.string().optional(),
            endType: z.string().optional(),
            command: z.string().optional(),
            alertType: z.string().optional(),
            message: z.string().optional(),
            messageType: z.string().optional(),
            name: z.string().optional(),
            nameType: z.string().optional(),
          }),
        ),
        lowLevelAccess: z.boolean().optional(),
      }),
    )
    .nullish(),
  additionalAssets: z.array(z.tuple([z.string(), z.string(), z.string()])).nullish(),
  ccAssets: z
    .array(
      z.strictObject({
        type: z.string(),
        uri: z.string(),
        name: z.string(),
        ext: z.string(),
      }),
    )
    .nullish(),
  depth_prompt: z
    .strictObject({
      depth: z.number(),
      prompt: z.string(),
    })
    .nullish(),
  ttsMode: nullableString,
  ttsSpeech: nullableString,
  oaiVoice: nullableString,
  virtualscript: nullableString,
  detailsLoaded: coercibleBoolean,
});
/** Character or group document payload stored in a commit. 커밋에 저장되는 캐릭터·그룹 문서 페이로드. */
export type SqlCharacterData = z.infer<typeof characterDataSchema>;

export const chatDataSchema = extensiblePayloadSchema({
  characterId: nullableString,
  position: nullableNumber,
  lastDate: coercibleNumber,
  activeBranchId: nullableString,
  globalAuthorNoteId: nullableString,
  id: nullableString,
  name: nullableString,
  note: nullableString,
  sdData: nullableString,
  supaMemoryData: nullableString,
  lastMemory: nullableString,
  bindedPersona: nullableString,
  folderId: nullableString,
  activeBtwSessionId: nullableString,
  fmIndex: coercibleNumber,
  isStreaming: coercibleBoolean,
  useLocallySetGlobalVariables: coercibleBoolean,
  onboardingDone: coercibleBoolean,
  activeStreamingDisplayOptimizationMode: z
    .enum(["off", "balanced", "strong"])
    .nullish(),
  suggestMessages: stringList,
  modules: stringList,
  localLore: z.array(loreBookEntrySchema).nullish(),
  scriptstate: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
    .nullish(),
  GLGlobalVariables: z.record(z.string(), z.string()).nullish(),
  messageOffset: coercibleNumber,
  messageTotal: coercibleNumber,
  messagesLoaded: coercibleBoolean,
  messagesFullyLoaded: coercibleBoolean,
  detailsLoaded: coercibleBoolean,
});
/** Chat document payload stored in a commit. 커밋에 저장되는 채팅 문서 페이로드. */
export type SqlChatData = z.infer<typeof chatDataSchema>;

const messageGenerationInfoSchema = extensiblePayloadSchema({
  model: nullableString,
  generationId: nullableString,
  inputTokens: coercibleNumber,
  outputTokens: coercibleNumber,
  maxContext: coercibleNumber,
  stageTiming: extensiblePayloadSchema({
    stage1: coercibleNumber,
    stage2: coercibleNumber,
    stage3: coercibleNumber,
    stage4: coercibleNumber,
  }).nullish(),
}).nullish();

const messagePromptInfoSchema = extensiblePayloadSchema({
  promptName: nullableString,
  promptToggles: z
    .array(extensiblePayloadSchema({ key: z.string(), value: z.string().nullish() }))
    .nullish(),
}).nullish();

export const messageDataSchema = extensiblePayloadSchema({
  chatId: nullableString,
  role: z.enum(["user", "char"]).nullish(),
  data: nullableString,
  saying: nullableString,
  name: nullableString,
  time: coercibleNumber,
  otherUser: coercibleBoolean,
  isComment: coercibleBoolean,
  disabled: z.union([z.boolean(), z.literal("allBefore")]).nullish(),
  generationInfo: messageGenerationInfoSchema,
  promptInfo: messagePromptInfoSchema,
});
/** Message document payload stored in a commit. 커밋에 저장되는 메시지 문서 페이로드. */
export type SqlMessageData = z.infer<typeof messageDataSchema>;

export const presetDataSchema = extensiblePayloadSchema({
  ...presetSchema.partial().shape,
  id: z.string().optional(),
  position: z.number().optional(),
  name: z.string().optional(),
  image: z.string().optional(),
  openAIKey: z.string().optional(),
  forceReplaceUrl2: z.string().optional(),
});
/** Preset document payload stored in a commit. 커밋에 저장되는 프리셋 문서 페이로드. */
export type SqlPresetData = Partial<PresetFields>;

export const moduleDataSchema = extensiblePayloadSchema({
  id: z.string().optional(),
  position: z.number().optional(),
  name: z.string().optional(),
  description: z.string().optional(),
  lowLevelAccess: z.boolean().optional(),
  hideIcon: z.boolean().optional(),
  backgroundEmbedding: z.string().optional(),
  namespace: z.string().optional(),
  customModuleToggle: z.string().optional(),
  icon: z.string().optional(),
  folderId: z.string().optional(),
  subModel: z.string().optional(),
  cjs: z.string().optional(),
  mcp: extensiblePayloadSchema({ url: z.string() }).optional(),
});

export const pluginDataSchema = extensiblePayloadSchema({
  id: z.string().optional(),
  position: z.number().optional(),
  name: z.string(),
  displayName: z.string().nullish(),
  arguments: z
    .record(
      z.string(),
      z.union([z.literal("int"), z.literal("string"), z.array(z.string())]),
    )
    .nullish(),
  realArg: z.record(z.string(), z.union([z.number(), z.string()])).nullish(),
  version: z
    .union([z.literal(1), z.literal(2), z.literal("2.1"), z.literal("3.0")])
    .nullish(),
  customLink: z
    .array(extensiblePayloadSchema({ link: z.string(), hoverText: z.string().optional() }))
    .nullish(),
  argMeta: z.record(z.string(), z.record(z.string(), z.string())).nullish(),
  versionOfPlugin: z.string().nullish(),
  updateURL: z.string().nullish(),
  enabled: z.boolean().nullish(),
  allowedIPC: z.array(z.string()).nullish(),
});
/** Plugin metadata payload stored in a commit without its script. 스크립트를 제외하고 커밋에 저장되는 플러그인 메타데이터 페이로드. */
export type SqlPluginData = z.infer<typeof pluginDataSchema>;

/**
 * Builds the schema of one versioned row whose document payload is validated by `dataSchema`.
 * `dataSchema`로 문서 페이로드를 검증하는 버전 행 하나의 스키마를 만든다.
 */
function createVersionedRowSchema<T extends z.ZodType>(
  idSchema: z.ZodString,
  positionSchema: z.ZodNumber,
  dataSchema: T,
) {
  return z.strictObject({
    id: idSchema,
    position: positionSchema.optional(),
    data: dataSchema,
  });
}

/**
 * Builds the schema of a root settings section.
 * 루트 설정 섹션의 스키마를 만든다.
 */
function createRootSectionSchema(idSchema: z.ZodString) {
  return z.strictObject({
    upserts: z
      .array(
        extensiblePayloadSchema({
          key: idSchema,
          value: z.unknown().optional(),
        }),
      )
      .optional(),
    deletes: z.array(idSchema).optional(),
  });
}

/**
 * Builds the schema of the plugin custom storage section.
 * 플러그인 커스텀 저장소 섹션의 스키마를 만든다.
 */
function createPluginStorageSectionSchema(idSchema: z.ZodString) {
  return z.strictObject({
    upserts: z
      .array(
        extensiblePayloadSchema({
          key: idSchema,
          value: z.unknown().optional(),
        }),
      )
      .optional(),
    deletes: z.array(idSchema).optional(),
    clear: z.boolean().optional(),
  });
}

/**
 * Builds the schema of the presets section.
 * 프리셋 섹션의 스키마를 만든다.
 */
function createPresetSectionSchema(
  idSchema: z.ZodString,
  positionSchema: z.ZodNumber,
) {
  return z.strictObject({
    upserts: z
      .array(createVersionedRowSchema(idSchema, positionSchema, presetDataSchema))
      .optional(),
    deletes: z.array(idSchema).optional(),
    order: z.array(idSchema).optional(),
    activeId: idSchema.optional(),
  });
}

/**
 * Builds the schema of the modules section.
 * 모듈 섹션의 스키마를 만든다.
 */
function createModuleSectionSchema(
  idSchema: z.ZodString,
  positionSchema: z.ZodNumber,
) {
  return z.strictObject({
    upserts: z
      .array(createVersionedRowSchema(idSchema, positionSchema, moduleDataSchema))
      .optional(),
    deletes: z.array(idSchema).optional(),
    order: z.array(idSchema).optional(),
  });
}

/**
 * Builds the schema of the plugins section.
 * 플러그인 섹션의 스키마를 만든다.
 */
function createPluginSectionSchema(
  idSchema: z.ZodString,
  positionSchema: z.ZodNumber,
) {
  return z.strictObject({
    upserts: z
      .array(createVersionedRowSchema(idSchema, positionSchema, pluginDataSchema))
      .optional(),
    deletes: z.array(idSchema).optional(),
    order: z.array(idSchema).optional(),
    scripts: z
      .array(z.strictObject({ id: idSchema, script: z.string() }))
      .optional(),
    enabled: z
      .array(z.strictObject({ id: idSchema, enabled: z.boolean() }))
      .optional(),
  });
}

/**
 * Builds the schema of character, chat, and message entity rows.
 * 캐릭터·채팅·메시지 엔티티 행의 스키마를 만든다.
 */
function createCharacterEntitySchemas(
  idSchema: z.ZodString,
  positionSchema: z.ZodNumber,
) {
  return {
    characters: z
      .array(
        z.strictObject({
          id: idSchema,
          position: positionSchema,
          data: characterDataSchema,
        }),
      )
      .optional(),
    characterTouches: z
      .array(
        z.strictObject({ id: idSchema, lastInteraction: positionSchema }),
      )
      .optional(),
    characterIds: z.array(idSchema).optional(),
    characterDeletes: z.array(idSchema).optional(),
  };
}

/**
 * Builds the schema of chat and message entity rows.
 * 채팅·메시지 엔티티 행의 스키마를 만든다.
 */
function createConversationEntitySchemas(
  idSchema: z.ZodString,
  positionSchema: z.ZodNumber,
) {
  return {
    chats: z
      .array(
        z.strictObject({
          id: idSchema,
          characterId: idSchema,
          position: positionSchema,
          data: chatDataSchema,
        }),
      )
      .optional(),
    chatManifests: z
      .array(
        z.strictObject({
          characterId: idSchema,
          ids: z.array(idSchema).optional(),
        }),
      )
      .optional(),
    chatDeletes: z.array(idSchema).optional(),
    messages: z
      .array(
        z.strictObject({
          id: idSchema,
          chatId: idSchema,
          position: positionSchema,
          data: messageDataSchema,
        }),
      )
      .optional(),
    messageManifests: z
      .array(
        z.strictObject({
          chatId: idSchema,
          ids: z.array(idSchema).optional(),
        }),
      )
      .optional(),
    messageDeletes: z
      .array(
        z.strictObject({
          chatId: idSchema,
          ids: z.array(idSchema).optional(),
        }),
      )
      .optional(),
  };
}

/**
 * Builds the schema of character, chat, and message entity rows.
 * 캐릭터·채팅·메시지 엔티티 행의 스키마를 만든다.
 */
function createEntitySchemas(
  idSchema: z.ZodString,
  positionSchema: z.ZodNumber,
) {
  return {
    ...createCharacterEntitySchemas(idSchema, positionSchema),
    ...createConversationEntitySchemas(idSchema, positionSchema),
  };
}

/**
 * Builds the complete raw SQL commit payload schema for the configured id limit.
 * 설정된 ID 길이 제한에 맞는 전체 원시 SQL 커밋 페이로드 스키마를 만든다.
 */
const authorNoteRowSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  content: z.string(),
  contentHash: z.string(),
  updatedAt: z.number(),
});

const authorNoteOperationSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("create"),
    id: z.string(),
    name: z.string(),
    content: z.string(),
  }),
  z.strictObject({
    type: z.literal("rename"),
    id: z.string(),
    name: z.string(),
  }),
  z.strictObject({
    type: z.literal("content"),
    id: z.string(),
    content: z.string(),
    expectedHash: z.string().nullable(),
    force: z.boolean().optional(),
    script: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal("remove"),
    id: z.string(),
  }),
  z.strictObject({
    type: z.literal("settings"),
    allowScriptWrite: z.boolean(),
  }),
  z.strictObject({
    type: z.literal("restore"),
    rows: z.array(authorNoteRowSchema),
    allowScriptWrite: z.boolean(),
    clear: z.boolean().optional(),
  }),
]);

export function createSqlCommitPayloadSchema(maxIdLength: number) {
  const idSchema = z.string().min(1).max(maxIdLength);
  const positionSchema = z.number().int().min(0);
  const entities = createEntitySchemas(idSchema, positionSchema);
  return z.strictObject({
    idempotencyKey: z.string().min(1).max(Math.min(128, maxIdLength)).optional(),
    replaceAll: z.boolean().optional(),
    action: z.string().optional(),
    baseRevision: positionSchema,
    root: createRootSectionSchema(idSchema).optional(),
    pluginStorage: createPluginStorageSectionSchema(idSchema).optional(),
    authorNotes: z.array(authorNoteOperationSchema).optional(),
    presets: createPresetSectionSchema(idSchema, positionSchema).optional(),
    modules: createModuleSectionSchema(idSchema, positionSchema).optional(),
    plugins: createPluginSectionSchema(idSchema, positionSchema).optional(),
    ...entities,
  });
}

export type ParsedSqlCommitPayload = z.infer<
  ReturnType<typeof createSqlCommitPayloadSchema>
>;
