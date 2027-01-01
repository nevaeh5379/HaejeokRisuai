import { z } from "zod";
import {
  hypaV2DataSchema,
  hypaV3DataSchema,
} from "@risuai/protocol/domain/hypaMemory.ts";
import { scalarValueSchema } from "@risuai/protocol/domain/primitives.ts";
import { messageSchema } from "../../../../drivers/common/domainSchemas.ts";

const loreBookSchema = z.strictObject({
  key: z.string(),
  secondkey: z.string(),
  insertorder: z.number(),
  comment: z.string(),
  content: z.string(),
  mode: z.enum(["multiple", "constant", "normal", "child", "folder"]),
  alwaysActive: z.boolean(),
  selective: z.boolean(),
  extentions: z
    .strictObject({ risu_case_sensitive: z.boolean() })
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

export const coldStorageMessageSchema = messageSchema;

export const coldStorageMessageListSchema = z.array(coldStorageMessageSchema);

export const coldStorageChatRecordSchema = z.strictObject({
  message: coldStorageMessageListSchema,
  hypaV2Data: hypaV2DataSchema.optional(),
  hypaV3Data: hypaV3DataSchema.optional(),
  scriptstate: z.record(z.string(), scalarValueSchema).optional(),
  localLore: z.array(loreBookSchema).optional(),
});

export const coldStorageCharacterResourceSchema = z.strictObject({
  type: z.string().optional(),
  image: z.string().optional(),
  emotionImages: z.array(z.tuple([z.string(), z.string()])).optional(),
  additionalAssets: z
    .array(z.tuple([z.string(), z.string(), z.string()]))
    .optional(),
});

export const coldStorageCharacterPayloadSchema = z.strictObject({
  character: coldStorageCharacterResourceSchema,
});

export const coldStorageBackupDataSchema = z.union([
  coldStorageMessageListSchema,
  z
    .strictObject({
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
