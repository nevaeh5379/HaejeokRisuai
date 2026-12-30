import { z } from "zod";
import type {
  NodePostgresBotChatStats,
  NodePostgresCharacterSearchResult,
  NodePostgresMessageSearchResult,
  NodePostgresRestorePreview,
  NodePostgresRevision,
  NodePostgresRevisionDetails,
  NodePostgresRevisionDiff,
  NodePostgresTableData,
  NodePostgresTableInfo,
  NodePostgresTokenUsage,
} from "../../../shared/protocol/databaseApi.ts";
import type { AuthorNoteFields } from "../../../shared/protocol/domain/authorNote.ts";
import type { ChatFolder } from "../../../shared/protocol/domain/chat.ts";
import type {
  customscript,
  Message,
} from "../../../shared/protocol/domain/database.ts";
import type { Database } from "../../../shared/protocol/domain/legacy/database.ts";
import type { LorebookFields } from "../../../shared/protocol/domain/lorebook.ts";
import type { ModuleFields } from "../../../shared/protocol/domain/module.ts";
import type { PersonaFields } from "../../../shared/protocol/domain/persona.ts";
import type {
  PluginMetadata,
  PluginRecordWithScript,
  PluginScript,
} from "../../../shared/protocol/domain/pluginTypes.ts";
import type { PromptFields } from "../../../shared/protocol/domain/prompt.ts";
import type { SqlCommitResult } from "../../../shared/protocol/src/sqlCommit.ts";
import type { StorageRpcResult } from "../../../shared/protocol/src/storageRpc.ts";
import type {
  AssetCatalogPage,
  AssetCatalogState,
  AssetCatalogStats,
  RecentChat,
  RestoreApplyResult,
  RestoreStagingStatus,
  SqlCharacterListItem,
  SqlChatBranchGraphData,
  SqlChatBranchGraphPage,
  SqlChatBranchSummary,
  SqlChatListItem,
  SqlDatabaseSnapshotResult,
  SqlMessagePage,
  SqlStorageSyncSummary,
  State,
} from "../../../shared/storage/src/sqlStorageTypes.ts";
import {
  customScriptSchema,
  loreBookSchema,
  messageSchema,
  normalizedPersonaSchema,
  pluginMetadataSchema,

} from "../../../drivers/common/domainSchemas.ts";
import {

  projectRuntimeFields,

} from "../../../drivers/common/fieldProjection.ts";
import { triggerscriptSchema } from "../../ts/character/cards/importTriggerSchema.ts";
import { databaseBase } from "../../../drivers/common/legacyDatabaseBase.ts";
import { promptFieldsBase } from "../../../drivers/common/projectionBases.ts";
import {
  botChatStatsResponseSchema,
  characterSearchResponseSchema,
  messageSearchResponseSchema,
  restorePreviewResponseSchema,
  restoreRevisionResultSchema,
  revisionDetailsResponseSchema,
  revisionDiffResponseSchema,
  revisionsResponseSchema,
  tableDataResponseSchema,
  tablesResponseSchema,
  tokenUsageResponseSchema,
} from "../remote/src/storageAdminSchemas.ts";
import { asObject } from "./wireFields.ts";

/** Schema for an `{ id }` handle returned by create/active RPCs. */
export const handleIdSchema = z.strictObject({ id: z.string() });
/** Schema for a nullable `{ id }` handle returned by active pointer RPCs. */
export const nullableHandleIdSchema = handleIdSchema.nullable();
/** Schema for string arrays. */
export const stringArraySchema = z.array(z.string());
/** Schema for numeric RPC responses. */
export const numberSchema = z.number();
/** Schema for boolean RPC responses. */
export const booleanSchema = z.boolean();

/** Schema for storage root state. */
export const stateSchema: z.ZodType<State> = z.strictObject({
  revision: z.number(),
  initialized: z.boolean(),
});

/** Schema for storage sync summary. */
export const storageSyncSummarySchema: z.ZodType<SqlStorageSyncSummary | null> =
  z
    .strictObject({
      revision: z.number(),
      initialized: z.boolean(),
      records: z.strictObject({
        settings: z.number(),
        characters: z.number(),
        chats: z.number(),
        messages: z.number(),
        total: z.number(),
      }),
    })
    .nullable();

/** Schema for commit results carrying the new revision. */
export const sqlCommitResultSchema: z.ZodType<SqlCommitResult> = z.strictObject({
  revision: z.number(),
  authorNotes: z
    .array(
      z.strictObject({
        id: z.string(),
        contentHash: z.string(),
        updatedAt: z.number(),
      }),
    )
    .optional(),
});

/**
 * Schema for table listing RPC responses.
 * 테이블 목록 RPC 응답 스키마.
 */
export const tableInfoListSchema: z.ZodType<NodePostgresTableInfo[]> =
  tablesResponseSchema.shape.tables;

/** Schema for table data RPC responses. */
export const tableDataSchema: z.ZodType<NodePostgresTableData> =
  tableDataResponseSchema.shape.data;

/** Schema for token usage RPC responses. */
export const tokenUsageListSchema: z.ZodType<NodePostgresTokenUsage[]> =
  tokenUsageResponseSchema.shape.usage;

/** Schema for bot chat stats RPC responses. */
export const botChatStatsListSchema: z.ZodType<NodePostgresBotChatStats[]> =
  botChatStatsResponseSchema.shape.stats;

/** Schema for revision list RPC responses. */
export const revisionListSchema: z.ZodType<NodePostgresRevision[]> =
  revisionsResponseSchema.shape.revisions;

/** Schema for revision details RPC responses. */
export const revisionDetailsSchema: z.ZodType<NodePostgresRevisionDetails | null> =
  revisionDetailsResponseSchema.shape.details.nullable();

/** Schema for revision diff RPC responses. */
export const revisionDiffSchema: z.ZodType<NodePostgresRevisionDiff | null> =
  revisionDiffResponseSchema.shape.diff.nullable();

/** Schema for restore preview RPC responses. */
export const restorePreviewSchema: z.ZodType<NodePostgresRestorePreview | null> =
  restorePreviewResponseSchema.shape.preview.nullable();

/** Schema for revision restore RPC responses. */
export const restoreRevisionSchema: z.ZodType<{
  revision: number;
  revisionId: number;
}> = restoreRevisionResultSchema;

/** Schema for message search RPC responses. */
export const messageSearchListSchema: z.ZodType<
  NodePostgresMessageSearchResult[]
> = messageSearchResponseSchema.shape.results;

/** Schema for character search RPC responses. */
export const characterSearchListSchema: z.ZodType<
  NodePostgresCharacterSearchResult[]
> = characterSearchResponseSchema.shape.results;

/** Schema for character list rows. */
export const characterListSchema: z.ZodType<SqlCharacterListItem[]> = z.array(
  z.strictObject({
    chaId: z.string(),
    position: z.number(),
    name: z.string(),
    image: z.string().nullable(),
    type: z.enum(["character", "group"]),
    trashTime: z.number().nullable().optional(),
    lastInteraction: z.number().nullable().optional(),
  }),
);

/** Schema for chat list rows. */
export const chatListSchema: z.ZodType<SqlChatListItem[]> = z.array(
  z.strictObject({
    id: z.string(),
    position: z.number(),
    name: z.string(),
    folderId: z.string().optional(),
    lastDate: z.number().optional(),
  }),
);

/** Schema for recent chat list rows. */
export const recentChatListSchema: z.ZodType<RecentChat[]> = z.array(
  z.strictObject({
    characterId: z.string(),
    characterName: z.string(),
    characterImage: z.string().nullable(),
    characterType: z.enum(["character", "group"]),
    chatId: z.string(),
    chatPosition: z.number(),
    chatName: z.string(),
    folderId: z.string().nullable(),
    lastDate: z.number().nullable(),
    lastMessage: z.string(),
  }),
);

/** Schema for a single chat folder. */
export const chatFolderSchema: z.ZodType<ChatFolder> = z.strictObject({
  id: z.string(),
  name: z.string().optional(),
  color: z.string().optional(),
  folded: z.boolean(),
});

/** Schema for chat folder arrays. */
export const chatFolderListSchema: z.ZodType<ChatFolder[]> =
  z.array(chatFolderSchema);

/** Schema for author note fields. */
export const authorNoteFieldsSchema: z.ZodType<AuthorNoteFields> = z.strictObject({
  id: z.string(),
  name: z.string(),
  content: z.string(),
  updatedAt: z.number(),
});

/** Schema for persona fields. */
export const personaFieldsSchema: z.ZodType<PersonaFields> =
  normalizedPersonaSchema.extend({ position: z.number() });

const moduleRequestRuleSchema = z.strictObject({
  enabled: z.boolean(),
  phrases: z.array(z.string()),
  sourceModuleId: z.string().optional(),
  role: z.enum(["user", "assistant", "system"]).optional(),
  lastMessages: z.number().optional(),
  matchMode: z.enum(["any", "all", "all_request"]).optional(),
});

/** Schema for module fields. */
export const moduleFieldsSchema: z.ZodType<ModuleFields> = z.strictObject({
  id: z.string(),
  position: z.number(),
  name: z.string(),
  description: z.string(),
  lorebook: z.array(loreBookSchema).optional(),
  regex: z.array(customScriptSchema).optional(),
  cjs: z.string().optional(),
  trigger: z.array(triggerscriptSchema).optional(),
  lowLevelAccess: z.boolean().optional(),
  hideIcon: z.boolean().optional(),
  backgroundEmbedding: z.string().optional(),
  assets: z.array(z.tuple([z.string(), z.string(), z.string()])).optional(),
  namespace: z.string().optional(),
  customModuleToggle: z.string().optional(),
  mcp: z.strictObject({ url: z.string() }).optional(),
  icon: z.string().optional(),
  folderId: z.string().optional(),
  subModel: z.string().optional(),
  subModelRequestRules: z.array(moduleRequestRuleSchema).optional(),
});

/** Schema for module field arrays. */
export const moduleFieldsListSchema: z.ZodType<ModuleFields[]> =
  z.array(moduleFieldsSchema);

/** Schema for a single chat branch summary. */
export const branchSummarySchema: z.ZodType<SqlChatBranchSummary> = z.strictObject({
  id: z.string(),
  chatId: z.string(),
  parentBranchId: z.string().optional(),
  forkMessageId: z.string().optional(),
  headMessageId: z.string().optional(),
  reason: z.enum(["root", "manual", "reroll"]),
  createdAt: z.number(),
});

/** Schema for chat branch summary arrays. */
export const branchSummaryListSchema: z.ZodType<SqlChatBranchSummary[]> =
  z.array(branchSummarySchema);

const branchGraphLinkSchema = z.strictObject({
  messageId: z.string(),
  position: z.number().optional(),
  parentMessageId: z.string().optional(),
  originBranchId: z.string(),
});

/** Schema for message arrays. */
export const messageListSchema: z.ZodType<Message[]> = z.array(messageSchema);

/** Schema for `message.listMany` responses. */
export const messageListManySchema: z.ZodType<Record<string, Message[]>> =
  z.record(z.string(), messageListSchema);

/** Schema for `branch.graph` responses. */
export const branchGraphSchema: z.ZodType<SqlChatBranchGraphData> = z.strictObject({
  branches: branchSummaryListSchema,
  activeBranchId: z.string().optional(),
  messages: messageListSchema,
  links: z.array(branchGraphLinkSchema),
});

/** Schema for `branch.graphPage` responses. */
export const branchGraphPageSchema: z.ZodType<SqlChatBranchGraphPage> = z.strictObject(
  {
    branches: branchSummaryListSchema,
    activeBranchId: z.string().optional(),
    messages: messageListSchema,
    links: z.array(branchGraphLinkSchema),
    offset: z.number(),
    total: z.number(),
    hasMore: z.boolean(),
  },
);

/** Schema for `message.page` responses. */
export const messagePageSchema: z.ZodType<SqlMessagePage> = z.strictObject({
  messages: messageListSchema,
  offset: z.number(),
  total: z.number(),
  hasMore: z.boolean(),
});

/** Schema for plugin script records. */
export const pluginScriptSchema: z.ZodType<PluginScript | null> = z
  .strictObject({ pluginId: z.string(), script: z.string() })
  .nullable();

/** Schema for a single plugin metadata record. */
export const pluginMetadataNullableSchema: z.ZodType<PluginMetadata | null> =
  pluginMetadataSchema.nullable();

/** Schema for plugin metadata arrays. */
export const pluginMetadataListSchema: z.ZodType<PluginMetadata[]> =
  z.array(pluginMetadataSchema);

/** Schema for plugin metadata and script record pairs. */
export const pluginRecordWithScriptListSchema: z.ZodType<
  PluginRecordWithScript[]
> = z.array(
  z.strictObject({
    metadata: pluginMetadataSchema,
    script: z.string(),
  }),
);

/** Schema for global lorebook list rows. */
export const lorebookListSchema: z.ZodType<
  Array<Pick<LorebookFields, "position" | "name">>
> = z.array(z.strictObject({ position: z.number(), name: z.string() }));

/** Schema for a global lorebook record. */
export const lorebookFieldsSchema: z.ZodType<LorebookFields> = z.strictObject({
  position: z.number(),
  name: z.string(),
  data: z.array(loreBookSchema),
});

/** Schema for global regex script list rows. */
export const scriptListSchema: z.ZodType<
  Array<
    Pick<customscript, "comment" | "type" | "ableFlag"> & { position: number }
  >
> = z.array(
  z.strictObject({
    position: z.number(),
    comment: z.string(),
    type: z.string(),
    ableFlag: z.boolean().optional(),
  }),
);

/** Schema for a single global regex script. */
export const singleCustomScriptSchema: z.ZodType<customscript> =
  customScriptSchema;

/** Schema for restore apply results. */
export const restoreApplyResultSchema: z.ZodType<RestoreApplyResult> = z.strictObject(
  {
    revision: z.number(),
    applied: z.number(),
    total: z.number(),
  },
);

/** Schema for restore staging status. */
export const restoreStagingStatusSchema: z.ZodType<RestoreStagingStatus | null> =
  z
    .strictObject({
      staged: z.number(),
      applied: z.number(),
      total: z.number(),
      sourceRevision: z.number(),
    })
    .nullable();

/** Schema for asset catalog state. */
export const assetCatalogStateSchema: z.ZodType<AssetCatalogState> = z.strictObject({
  initialized: z.boolean(),
  sourceId: z.string().nullable(),
  syncedAt: z.number().nullable(),
});

/** Schema for asset catalog pages. */
export const assetCatalogPageSchema: z.ZodType<AssetCatalogPage> = z.strictObject({
  entries: z.array(
    z.strictObject({
      key: z.string(),
      size: z.number().nullable(),
      etag: z.string().nullable(),
      updatedAt: z.number().nullable(),
    }),
  ),
  offset: z.number(),
  total: z.number(),
  hasMore: z.boolean(),
});

/** Schema for asset catalog aggregate stats. */
export const assetCatalogStatsSchema: z.ZodType<AssetCatalogStats> = z.strictObject({
  totalObjects: z.number(),
  totalSizeBytes: z.number(),
});

/**
 * Reads an own string property from a shallow RPC row, throwing the given
 * message when the property is missing or not a string.
 *
 * 얕은 RPC 행에서 자체 문자열 속성을 읽으며, 속성이 없거나 문자열이
 * 아니면 주어진 메시지를 던짐.
 */
function readRowString(row: object, key: string, message: string): string {
  const value: unknown = Object.getOwnPropertyDescriptor(row, key)?.value;
  if (typeof value !== "string") throw new TypeError(message);
  return value;
}

/**
 * Reads an own number property from a shallow RPC row, throwing the given
 * message when the property is missing or not a number.
 *
 * 얕은 RPC 행에서 자체 숫자 속성을 읽으며, 속성이 없거나 숫자가 아니면
 * 주어진 메시지를 던짐.
 */
function readRowNumber(row: object, key: string, message: string): number {
  const value: unknown = Object.getOwnPropertyDescriptor(row, key)?.value;
  if (typeof value !== "number") throw new TypeError(message);
  return value;
}

/**
 * Projects a raw `readMany` RPC payload onto typed rows carrying `chaId`.
 * 원시 `readMany` RPC 응답을 `chaId`를 포함한 타입 지정 행 배열로 투영함.
 */
export function projectRowsWithChaId<T extends object, K extends keyof T>(
  rows: readonly object[],
  base: () => T,
  keys: readonly K[],
): Array<Pick<T, K> & { chaId: string }> {
  return rows.map((row) => {
    const chaId = readRowString(
      row,
      "chaId",
      "RPC readMany row is missing string chaId",
    );
    return { ...projectRuntimeFields(base(), row, keys), chaId };
  });
}

/**
 * Projects a raw `readMany` RPC payload onto typed rows carrying `id`.
 * 원시 `readMany` RPC 응답을 `id`를 포함한 타입 지정 행 배열로 투영함.
 */
export function projectRowsWithId<T extends object, K extends keyof T>(
  rows: readonly object[],
  base: () => T,
  keys: readonly K[],
): Array<Pick<T, K> & { id: string }> {
  return rows.map((row) => {
    const id = readRowString(
      row,
      "id",
      "RPC readMany row is missing string id",
    );
    return { ...projectRuntimeFields(base(), row, keys), id };
  });
}

/**
 * Projects a raw `list` RPC payload onto typed rows carrying `id` and `position`.
 * 원시 `list` RPC 응답을 `id`와 `position`을 포함한 타입 지정 행 배열로 투영함.
 */
export function projectRowsWithIdAndPosition<
  T extends object,
  K extends keyof T,
>(
  rows: readonly object[],
  base: () => T,
  keys: readonly K[],
): Array<Pick<T, K> & { id: string; position: number }> {
  return rows.map((row) => {
    const message = "RPC list row is missing id or position";
    const id = readRowString(row, "id", message);
    const position = readRowNumber(row, "position", message);
    return { ...projectRuntimeFields(base(), row, keys), id, position };
  });
}

/**
 * Projects a raw `prompt.read` response onto `PromptFields` without recursing
 * into nested prompt templates.
 * 중첩 프롬프트 템플릿을 재귀 검증하지 않고 원시 `prompt.read` 응답을
 * `PromptFields`에 투영함.
 */
export function decodePromptFields(raw: StorageRpcResult): PromptFields {
  const obj = asObject(raw);
  if (!obj) throw new TypeError("Invalid prompt.read RPC response");
  return { ...promptFieldsBase(), ...obj };
}

const snapshotEnvelopeSchema = z.strictObject({
  revision: z.number(),
  database: z.unknown(),
});

/**
 * Decodes an `exportSnapshot` RPC payload by validating the revision envelope
 * and copying only top-level database properties, avoiding deep traversal on
 * low-memory devices.
 * 저사양 장치에서 깊은 순회를 피하기 위해 리비전 외피만 검증하고 최상위
 * 데이터베이스 속성만 복사해 `exportSnapshot` RPC 응답을 디코딩함.
 */
export function decodeDatabaseSnapshotResult(
  raw: StorageRpcResult,
): SqlDatabaseSnapshotResult | null {
  if (raw === null) return null;
  const envelope = snapshotEnvelopeSchema.parse(raw);
  return {
    revision: envelope.revision,
    database: decodeShallowDatabase(envelope.database),
  };
}

function decodeShallowDatabase(value: StorageRpcResult): Database | null {
  if (value === null) return null;
  const obj = toShallowWireObject(value);
  return { ...databaseBase(), ...obj };
}

/**
 * Shallowly validates an array of plain objects from an RPC response without
 * recursively validating nested payloads.
 * 중첩 페이로드를 재귀 검증하지 않고 RPC 응답의 일반 객체 배열을
 * 얕게 검증함.
 */
export function parseShallowObjectList(raw: StorageRpcResult): object[] {
  if (Array.isArray(raw) === false) {
    throw new TypeError("Expected RPC response to be an array of objects");
  }
  return raw.map(toShallowWireObject);
}

/**
 * Shallowly validates an RPC row object for column projection without
 * recursively traversing nested blobs.
 * 중첩 블롭을 재귀 순회하지 않고 컬럼 투영을 위해 RPC 행 객체를 얕게
 * 검증함.
 */
export function toShallowWireObject(raw: StorageRpcResult): object {
  const obj = asObject(raw);
  if (!obj) {
    throw new TypeError("Expected RPC response to be an object");
  }
  return obj;
}
