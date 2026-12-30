import { z } from "zod";
import {
  characterDataSchema,
  chatDataSchema,
  messageDataSchema,
  moduleDataSchema,
  pluginDataSchema,
  presetDataSchema,
} from "../../../../shared/protocol/src/sqlCommitPayloadSchemas.ts";
import type { RestoreRecord } from "../../../../shared/storage/src/sqlStorage.ts";

const authorNoteDataSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  content: z.string(),
  contentHash: z.string(),
  updatedAt: z.number(),
});

const restoreBranchDataSchema = z.strictObject({
  id: z.string(),
  chatId: z.string().optional(),
  parentBranchId: z.string().nullish(),
  forkMessageId: z.string().nullish(),
  headMessageId: z.string().nullish(),
  reason: z.enum(["root", "manual", "reroll"]),
  createdAt: z.number().optional(),
});

const restoreRecordSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("author-note"),
    data: authorNoteDataSchema,
  }),
  z.strictObject({
    type: z.literal("author-note-settings"),
    allowScriptWrite: z.boolean(),
  }),
  z.strictObject({
    type: z.literal("meta"),
    formatVersion: z.literal(1),
    revision: z.number(),
  }),
  z.strictObject({
    type: z.literal("setting"),
    key: z.string(),
    value: z.unknown(),
  }),
  z.strictObject({
    type: z.literal("plugin-storage"),
    key: z.string(),
    value: z.unknown(),
  }),
  z.strictObject({
    type: z.literal("plugin"),
    position: z.number(),
    id: z.string(),
    data: pluginDataSchema,
    script: z.string(),
  }),
  z.strictObject({
    type: z.literal("module"),
    position: z.number(),
    id: z.string(),
    data: moduleDataSchema,
  }),
  z.strictObject({
    type: z.literal("preset"),
    position: z.number(),
    id: z.string(),
    data: presetDataSchema,
  }),
  z.strictObject({
    type: z.literal("character"),
    position: z.number(),
    id: z.string(),
    data: characterDataSchema,
  }),
  z.strictObject({
    type: z.literal("chat"),
    characterId: z.string(),
    position: z.number(),
    id: z.string(),
    data: chatDataSchema,
  }),
  z.strictObject({
    type: z.literal("branch"),
    chatId: z.string(),
    data: restoreBranchDataSchema,
  }),
  z.strictObject({
    type: z.literal("active-branch"),
    chatId: z.string(),
    branchId: z.string(),
  }),
  z.strictObject({
    type: z.literal("message"),
    chatId: z.string(),
    id: z.string(),
    position: z.number(),
    parentMessageId: z.string().optional(),
    originBranchId: z.string(),
    data: messageDataSchema,
  }),
  z.strictObject({
    type: z.literal("cold-storage"),
    key: z.string(),
    value: z.string(),
  }),
]);

/**
 * Parses a streamed backup record into the restore contract, returning null for unrecognized values.
 * 스트리밍된 백업 레코드를 복원 계약 형태로 파싱하며, 인식할 수 없는 값은 null을 반환한다.
 *
 * @param value - Record from the stream parser. 스트림 파서에서 나온 레코드.
 * @returns Parsed restore record, or null. 파싱된 복원 레코드, 인식 불가 시 null.
 */
export function parseRestoreRecord(value: unknown): RestoreRecord | null {
  const parsed = restoreRecordSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}