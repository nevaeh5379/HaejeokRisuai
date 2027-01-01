import { z } from "zod";
import {
  hypaV2DataSchema,
  hypaV3DataSchema,
} from "@risuai/protocol/domain/hypaMemory.ts";
import { loreBookSchema } from "@risuai/protocol/domain/moduleSchema.ts";
import { scalarValueSchema } from "@risuai/protocol/domain/primitives.ts";
import { messageSchema } from "../../../../drivers/common/domainSchemas.ts";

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
