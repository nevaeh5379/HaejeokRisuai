// Boundary schemas that validate legacy conversation documents before splitting.
// 분해 전에 레거시 대화 문서를 검증하는 경계 스키마.

import { z } from "zod";
import {
  characterUpdateObjectSchema,
  chatUpdateObjectSchema,
  groupChatUpdateObjectSchema,
  messageSchema,
} from "../../../shared/protocol/domain/restoreRecord.ts";
import type { ChatFields } from "../../../shared/protocol/domain/chat.ts";
import type { ChatCreate } from "../../../shared/protocol/domain/storageWrites.ts";
import type {
  CharacterSplitData,
  MessageSplitInput,
} from "../../common/codecs/relationalCodecFields.ts";

/** Removes top-level nullish keys from a legacy document object. 레거시 문서 객체에서 최상위 널 키를 제거한다. */
function stripNullishEntries(value: object): object {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry != null),
  );
}

/**
 * Wraps an object schema so nullish top-level keys are stripped before validation.
 * 검증 전에 최상위 널 키를 제거하도록 객체 스키마를 감싼다.
 *
 * @param schema - Object schema to wrap. 감쌀 객체 스키마.
 * @returns Preprocessed object schema. 전처리된 객체 스키마.
 */
function preprocessedObject<T extends z.ZodType>(schema: T) {
  return z.preprocess(
    (value) =>
      typeof value === "object" &&
      value !== null &&
      !Array.isArray(value)
        ? stripNullishEntries(value)
        : value,
    schema,
  );
}

const legacyChatFolderSchema = preprocessedObject(
  z.strictObject({
    id: z.string(),
    name: z.string().optional(),
    color: z.string().optional(),
    folded: z.boolean().optional(),
  }),
);

const legacyChatFoldersSchema = z.array(legacyChatFolderSchema).optional();

const legacyChatPageSchema = z
  .union([z.number(), z.string()])
  .optional()
  .transform((value) =>
    value === undefined ? undefined : Number(value),
  );

const characterDocumentSchema = preprocessedObject(
  z.object({
    ...characterUpdateObjectSchema.shape,
    chatFolders: legacyChatFoldersSchema,
    chatPage: legacyChatPageSchema,
  }),
);

const groupDocumentSchema = preprocessedObject(
  z.object({
    ...groupChatUpdateObjectSchema.shape,
    chatFolders: legacyChatFoldersSchema,
    chatPage: legacyChatPageSchema,
  }),
);

const legacyBookmarkSchema = z.union([
  z.string(),
  preprocessedObject(
    z.strictObject({
      messageId: z.string(),
      name: z.string().optional(),
    }),
  ),
]);

const chatDocumentSchema = preprocessedObject(
  z
    .object({
      ...chatUpdateObjectSchema.shape,
      bookmarks: z.array(legacyBookmarkSchema).optional(),
      bookmarkNames: z.record(z.string(), z.string()).optional(),
    })
    .transform(({ bookmarkNames, ...data }) => {
      if (data.bookmarks === undefined) return data;
      const labels = bookmarkNames ?? {};
      const bookmarks = data.bookmarks.map((bookmark) => {
        if (typeof bookmark !== "string") return bookmark;
        return { messageId: bookmark, name: labels[bookmark] };
      });
      return { ...data, bookmarks };
    }),
);

const messageGenerationDocumentSchema = preprocessedObject(
  messageSchema.shape.generationInfo,
).optional();

const messagePromptDocumentSchema = preprocessedObject(
  messageSchema.shape.promptInfo,
).optional();

const messageDocumentSchema = preprocessedObject(
  z
    .object({
      ...messageSchema.shape,
      generationInfo: messageGenerationDocumentSchema,
      promptInfo: messagePromptDocumentSchema,
    })
    .partial(),
);

/**
 * Parses one legacy character or group document at the migration boundary.
 * 마이그레이션 경계에서 레거시 캐릭터 또는 그룹 문서 하나를 파싱한다.
 *
 * @param value - Raw legacy document object. 원시 레거시 문서 객체.
 * @param kind - Whether the document represents a group. 문서가 그룹인지 여부.
 * @returns Concrete character/group split input data. 구체 캐릭터·그룹 분해 입력 데이터.
 */
export function parseCharacterDocument(
  value: object,
  kind: "character" | "group",
): CharacterSplitData {
  return kind === "group"
    ? groupDocumentSchema.parse(value)
    : characterDocumentSchema.parse(value);
}

/**
 * Parses one legacy chat document at the migration boundary.
 * 마이그레이션 경계에서 레거시 채팅 문서 하나를 파싱한다.
 *
 * @param value - Raw legacy chat document object. 원시 레거시 채팅 문서 객체.
 * @returns Concrete chat split input data. 구체 채팅 분해 입력 데이터.
 */
export function parseChatDocument(
  value: object,
): ChatCreate | Partial<ChatFields> {
  return chatDocumentSchema.parse(value);
}

/**
 * Parses one legacy message document at the migration boundary.
 * 마이그레이션 경계에서 레거시 메시지 문서 하나를 파싱한다.
 *
 * @param value - Raw legacy message document object. 원시 레거시 메시지 문서 객체.
 * @returns Concrete message split input data. 구체 메시지 분해 입력 데이터.
 */
export function parseMessageDocument(
  value: object,
): MessageSplitInput["data"] {
  return messageDocumentSchema.parse(value);
}
