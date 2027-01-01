import { z } from "zod";
import type { AuthorNoteRow } from "../src/authorNotes.ts";
import { nonNegativeSafeIntegerSchema } from "./primitives.ts";
import {
  characterDataSchema,
  chatDataSchema,
  messageDataSchema,
  moduleDataSchema,
  pluginDataSchema,
  presetDataSchema,
} from "./recordSchemas.ts";
import { settingValueSchema } from "./settingSchema.ts";

const MAX_RECORD_STRING_BYTES = 16 * 1024;
const utf8Encoder = new TextEncoder();

const boundedStringSchema = z.string().refine(
  (value) =>
    value.length > 0 &&
    utf8Encoder.encode(value).byteLength <= MAX_RECORD_STRING_BYTES,
  "must be a non-empty string within the size limit",
);

const metaRecordSchema = z.strictObject({
  type: z.literal("meta"),
  formatVersion: z.literal(1),
  revision: nonNegativeSafeIntegerSchema,
});

const authorNoteDataSchema: z.ZodType<AuthorNoteRow> = z.strictObject({
  id: boundedStringSchema,
  name: z.string(),
  content: z.string(),
  contentHash: z.string(),
  updatedAt: nonNegativeSafeIntegerSchema,
});

const authorNoteRecordSchema = z.strictObject({
  type: z.literal("author-note"),
  data: authorNoteDataSchema,
});

const authorNoteSettingsRecordSchema = z.strictObject({
  type: z.literal("author-note-settings"),
  allowScriptWrite: z.boolean(),
});

const settingRecordSchema = z.strictObject({
  type: z.literal("setting"),
  key: boundedStringSchema,
  value: settingValueSchema.optional(),
});

const pluginStorageRecordSchema = z.strictObject({
  type: z.literal("plugin-storage"),
  key: boundedStringSchema,
  value: z.string().optional(),
});

const coldStorageRecordSchema = z.strictObject({
  type: z.literal("cold-storage"),
  key: boundedStringSchema,
  value: z.string().optional(),
});

const moduleRecordSchema = z.strictObject({
  type: z.literal("module"),
  position: nonNegativeSafeIntegerSchema,
  id: boundedStringSchema,
  data: moduleDataSchema.optional(),
});

const presetRecordSchema = z.strictObject({
  type: z.literal("preset"),
  position: nonNegativeSafeIntegerSchema,
  id: boundedStringSchema,
  data: presetDataSchema.optional(),
});

const characterRecordSchema = z.strictObject({
  type: z.literal("character"),
  position: nonNegativeSafeIntegerSchema,
  id: boundedStringSchema,
  data: characterDataSchema.optional(),
});

const pluginRecordSchema = z.strictObject({
  type: z.literal("plugin"),
  position: nonNegativeSafeIntegerSchema,
  id: boundedStringSchema,
  data: pluginDataSchema,
  script: z.string(),
});

const chatRecordSchema = z.strictObject({
  type: z.literal("chat"),
  characterId: boundedStringSchema,
  position: nonNegativeSafeIntegerSchema,
  id: boundedStringSchema,
  data: chatDataSchema.optional(),
});

const branchDataSchema = z.strictObject({
  id: boundedStringSchema,
  chatId: boundedStringSchema.optional(),
  parentBranchId: boundedStringSchema.nullish(),
  forkMessageId: boundedStringSchema.nullish(),
  headMessageId: boundedStringSchema.nullish(),
  reason: z.enum(["root", "manual", "reroll"]).optional(),
  createdAt: z.number().optional(),
});

const branchRecordSchema = z.strictObject({
  type: z.literal("branch"),
  chatId: boundedStringSchema,
  data: branchDataSchema,
});

const activeBranchRecordSchema = z.strictObject({
  type: z.literal("active-branch"),
  chatId: boundedStringSchema,
  branchId: boundedStringSchema,
});

const messageRecordSchema = z.strictObject({
  type: z.literal("message"),
  chatId: boundedStringSchema,
  id: boundedStringSchema,
  position: nonNegativeSafeIntegerSchema,
  parentMessageId: boundedStringSchema.optional(),
  originBranchId: boundedStringSchema,
  data: messageDataSchema.optional(),
});

export const storageSyncSqlRecordSchema = z.discriminatedUnion("type", [
  metaRecordSchema,
  authorNoteRecordSchema,
  authorNoteSettingsRecordSchema,
  settingRecordSchema,
  pluginStorageRecordSchema,
  coldStorageRecordSchema,
  moduleRecordSchema,
  presetRecordSchema,
  characterRecordSchema,
  pluginRecordSchema,
  chatRecordSchema,
  branchRecordSchema,
  activeBranchRecordSchema,
  messageRecordSchema,
]);

export type StorageSyncSqlRecord = z.infer<typeof storageSyncSqlRecordSchema>;
