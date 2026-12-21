import { z } from "zod";

const scriptStateValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
]);

const loreBookSchema = z.looseObject({
  key: z.string(),
  secondkey: z.string(),
  insertorder: z.number(),
  comment: z.string(),
  content: z.string(),
  mode: z.enum(["multiple", "constant", "normal", "child", "folder"]),
  alwaysActive: z.boolean(),
  selective: z.boolean(),
  extentions: z
    .looseObject({ risu_case_sensitive: z.boolean() })
    .optional(),
  activationPercent: z.number().optional(),
  loreCache: z
    .looseObject({ key: z.string(), data: z.array(z.string()) })
    .optional(),
  useRegex: z.boolean().optional(),
  bookVersion: z.number().optional(),
  id: z.string().optional(),
  folder: z.string().optional(),
});

const hypaV2MainChunkSchema = z.looseObject({
  id: z.number(),
  text: z.string(),
  chatMemos: z.array(z.string().nullable()),
  lastChatMemo: z.string().nullable(),
});

const hypaV2ChunkSchema = z.looseObject({
  mainChunkID: z.number(),
  text: z.string(),
});

const hypaV2DataSchema = z.looseObject({
  lastMainChunkID: z.number(),
  mainChunks: z.array(hypaV2MainChunkSchema),
  chunks: z.array(hypaV2ChunkSchema),
});

const hypaV3SummarySchema = z.looseObject({
  text: z.string(),
  chatMemos: z.array(z.string().nullable()),
  isImportant: z.boolean(),
  categoryId: z.string().optional(),
  tags: z.array(z.string()).optional(),
});

const hypaV3MetricsSchema = z.looseObject({
  lastImportantSummaries: z.array(z.number()),
  lastRecentSummaries: z.array(z.number()),
  lastSimilarSummaries: z.array(z.number()),
  lastRandomSummaries: z.array(z.number()),
});

const hypaV3ModalSettingsSchema = z.looseObject({
  displayMode: z.enum(["All", "Range", "Recent"]),
  displayRangeFrom: z.number(),
  displayRangeTo: z.number(),
  displayRecentCount: z.number(),
  displayImportant: z.boolean(),
  displaySelected: z.boolean(),
});

const hypaV3DataSchema = z.looseObject({
  summaries: z.array(hypaV3SummarySchema),
  categories: z
    .array(z.looseObject({ id: z.string(), name: z.string() }))
    .optional(),
  lastSelectedSummaries: z.array(z.number()).optional(),
  metrics: hypaV3MetricsSchema.optional(),
  modalSettings: hypaV3ModalSettingsSchema.optional(),
});

export const coldStorageMessageSchema = z.looseObject({
  role: z.enum(["user", "char"]),
  data: z.string(),
  chatId: z.string().optional(),
  time: z.number().optional(),
  saying: z.string().optional(),
  name: z.string().optional(),
  otherUser: z.boolean().optional(),
  disabled: z.union([z.literal(false), z.literal(true), z.literal("allBefore")]).optional(),
  isComment: z.boolean().optional(),
});

export const coldStorageMessageListSchema = z.array(coldStorageMessageSchema);

export const coldStorageChatRecordSchema = z.looseObject({
  message: coldStorageMessageListSchema,
  hypaV2Data: hypaV2DataSchema.optional(),
  hypaV3Data: hypaV3DataSchema.optional(),
  scriptstate: z.record(z.string(), scriptStateValueSchema).optional(),
  localLore: z.array(loreBookSchema).optional(),
});

export const coldStorageCharacterResourceSchema = z.looseObject({
  type: z.string().optional(),
  image: z.string().optional(),
  emotionImages: z.array(z.tuple([z.string(), z.string()])).optional(),
  additionalAssets: z
    .array(z.tuple([z.string(), z.string(), z.string()]))
    .optional(),
});

export const coldStorageCharacterPayloadSchema = z.looseObject({
  character: coldStorageCharacterResourceSchema,
});

export const coldStorageBackupDataSchema = z.union([
  coldStorageMessageListSchema,
  z
    .looseObject({
      message: coldStorageMessageListSchema.optional(),
      character: coldStorageCharacterResourceSchema.optional(),
    })
    .refine(
      (value) =>
        value.message !== undefined || value.character !== undefined,
      {
        message:
          "Cold storage payload must contain character or message data",
      },
    ),
]);

export type ColdStorageBackupData = z.infer<
  typeof coldStorageBackupDataSchema
>;
