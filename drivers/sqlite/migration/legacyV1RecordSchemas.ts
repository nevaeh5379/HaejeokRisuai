// Legacy SQLite v1 (`sqlite-relational-v1`) boundary schemas with coercion.
// 강제 변환을 포함한 레거시 SQLite v1(`sqlite-relational-v1`) 경계 스키마.

import { z } from "zod";
import {
  characterUpdateObjectSchema,
  chatUpdateObjectSchema,
  groupChatUpdateObjectSchema,
  messageGenerationInfoSchema,
  messagePresetInfoSchema,
  messageSchema,
  pluginDataSchema,
} from "../../../shared/protocol/domain/restoreRecord.ts";
import {
  nullableBoolean,
  nullableNumber,
} from "../../common/codecs/relationalCodecCore.ts";

/**
 * Removes top-level null and undefined entries from a legacy JSON object.
 * 레거시 JSON 객체에서 최상위 null 및 undefined 항목을 제거한다.
 *
 * @param value - Plain object parsed from legacy SQLite JSON. 레거시 SQLite JSON에서 파싱한 일반 객체.
 * @returns Shallow copy without nullish top-level keys. 널 계열 최상위 키가 제거된 얕은 복사본.
 */
function stripNullishEntries(value: object): object {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry != null),
  );
}

/**
 * Wraps a schema so top-level nullish keys are stripped before validation.
 * 검증 전에 최상위 null·undefined 키를 제거하도록 스키마를 감싼다.
 *
 * @param schema - Inner object schema. 내부 객체 스키마.
 * @returns Preprocessed schema. 전처리된 스키마.
 */
function withStrippedNullish<T extends z.ZodType>(schema: T) {
  return z.preprocess(
    (value) =>
      typeof value === "object" && value !== null && !Array.isArray(value)
        ? stripNullishEntries(value)
        : value,
    schema,
  );
}

const sqliteV1Number = z
  .union([z.number(), z.string()])
  .transform((value): number | undefined => nullableNumber(value) ?? undefined)
  .optional();

const sqliteV1Boolean = z
  .union([z.boolean(), z.number(), z.string()])
  .transform((value): boolean | undefined => nullableBoolean(value) ?? undefined)
  .optional();

const sqliteV1ChatFolderSchema = withStrippedNullish(
  z.strictObject({
    id: z.string(),
    name: z.string().optional(),
    color: z.string().optional(),
    folded: z.boolean().optional(),
  }),
);

/**
 * Legacy SQLite v1 `characters.data_json` boundary schema.
 * 레거시 SQLite v1 `characters.data_json` 경계 스키마.
 */
export const sqliteV1CharacterDataSchema = withStrippedNullish(
  z.strictObject({
    ...groupChatUpdateObjectSchema.shape,
    ...characterUpdateObjectSchema.shape,
    type: z.enum(["character", "group"]).optional(),
    viewScreen: z
      .enum(["emotion", "single", "multiple", "none", "imggen", "emp"])
      .optional(),
    chatPage: sqliteV1Number,
    firstMsgIndex: sqliteV1Number,
    creation_date: sqliteV1Number,
    modification_date: sqliteV1Number,
    lastInteraction: sqliteV1Number,
    trashTime: sqliteV1Number,
    utilityBot: sqliteV1Boolean,
    private: sqliteV1Boolean,
    removedQuotes: sqliteV1Boolean,
    supaMemory: sqliteV1Boolean,
    lorePlus: sqliteV1Boolean,
    inlayViewScreen: sqliteV1Boolean,
    largePortrait: sqliteV1Boolean,
    ttsReadOnlyQuoted: sqliteV1Boolean,
    lowLevelAccess: sqliteV1Boolean,
    hideChatIcon: sqliteV1Boolean,
    doNotChangeSeperateModels: sqliteV1Boolean,
    escapeOutput: sqliteV1Boolean,
    prebuiltAssetCommand: sqliteV1Boolean,
    autoMode: sqliteV1Boolean,
    useCharacterLore: sqliteV1Boolean,
    orderByOrder: sqliteV1Boolean,
    oneAtTime: sqliteV1Boolean,
    chatFolders: z.array(sqliteV1ChatFolderSchema).optional(),
    detailsLoaded: sqliteV1Boolean,
  }),
);

/**
 * Legacy SQLite v1 `chats.data_json` boundary schema.
 * 레거시 SQLite v1 `chats.data_json` 경계 스키마.
 */
export const sqliteV1ChatDataSchema = withStrippedNullish(
  z.strictObject({
    ...chatUpdateObjectSchema.shape,
    lastDate: sqliteV1Number,
    fmIndex: sqliteV1Number,
    isStreaming: sqliteV1Boolean,
    useLocallySetGlobalVariables: sqliteV1Boolean,
    onboardingDone: sqliteV1Boolean,
    messageOffset: sqliteV1Number,
    messageTotal: sqliteV1Number,
    messagesLoaded: sqliteV1Boolean,
    messagesFullyLoaded: sqliteV1Boolean,
    detailsLoaded: sqliteV1Boolean,
  }),
);

/**
 * Legacy SQLite v1 `generationInfo` boundary schema with numeric coercion.
 * 숫자 강제 변환을 포함한 레거시 SQLite v1 `generationInfo` 경계 스키마.
 */
export const sqliteV1MessageGenerationInfoSchema = withStrippedNullish(
  z.strictObject({
    ...messageGenerationInfoSchema.shape,
    inputTokens: sqliteV1Number,
    outputTokens: sqliteV1Number,
    maxContext: sqliteV1Number,
    stageTiming: withStrippedNullish(
      z.strictObject({
        stage1: sqliteV1Number,
        stage2: sqliteV1Number,
        stage3: sqliteV1Number,
        stage4: sqliteV1Number,
      }),
    ).optional(),
  }),
);

const sqliteV1PromptInfoSchema = withStrippedNullish(
  z.strictObject({
    ...messagePresetInfoSchema.shape,
    promptToggles: z
      .array(
        withStrippedNullish(
          z.strictObject({
            key: z.string(),
            value: z.string().optional(),
          }),
        ),
      )
      .optional(),
  }),
);

/**
 * Legacy SQLite v1 `messages.data_json` boundary schema.
 * 레거시 SQLite v1 `messages.data_json` 경계 스키마.
 */
export const sqliteV1MessageDataSchema = withStrippedNullish(
  z.strictObject({
    ...messageSchema.partial().shape,
    time: sqliteV1Number,
    otherUser: sqliteV1Boolean,
    isComment: sqliteV1Boolean,
    generationInfo: sqliteV1MessageGenerationInfoSchema.optional(),
    promptInfo: sqliteV1PromptInfoSchema.optional(),
  }),
);

/**
 * Legacy SQLite v1 `plugins.data_json` boundary schema.
 * 레거시 SQLite v1 `plugins.data_json` 경계 스키마.
 */
export const sqliteV1PluginDataSchema = withStrippedNullish(
  pluginDataSchema.partial(),
);
