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
import { withStrippedNullish } from "./stripNullish.ts";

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
