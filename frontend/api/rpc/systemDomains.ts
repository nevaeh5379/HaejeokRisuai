import type {
  NodePostgresBotChatStats,
  NodePostgresMessageSearchResult,
  NodePostgresRevision,
  NodePostgresRevisionDetails,
  NodePostgresRevisionDiff,
  NodePostgresRestorePreview,
  NodePostgresTableData,
  NodePostgresTableInfo,
  NodePostgresTokenUsage,
} from "../../../shared/protocol/databaseApi.ts";
import type {
  customscript,
  Message,
} from "../../../shared/protocol/domain/database.ts";
import type {
  MessageFields,
  MessagePatch,
} from "../../../shared/protocol/domain/message.ts";
import {
  projectFields,
  withProperty,
} from "../../../drivers/common/fieldProjection.ts";
import type {
  LorebookFields,
  LorebookUpdate,
} from "../../../shared/protocol/domain/lorebook.ts";
import type {
  PluginMetadata,
  PluginRecordWithScript,
  PluginScript,
  PluginStorageValue,
} from "../../../shared/protocol/domain/pluginTypes.ts";
import type {
  IPluginStorage,
  PluginLoadOptions,
} from "../../../shared/protocol/domain/pluginStorage.ts";
import type {
  PromptFields,
  PromptUpdate,
} from "../../../shared/protocol/domain/prompt.ts";
import type {
  SqlMessagePage,
  RestoreApplyResult,
  RestoreRecord,
  RestoreStagingStatus,
  AssetCatalogInput,
  AssetCatalogPage,
  AssetCatalogState,
  AssetCatalogStats,
  SqlChatBranchGraphData,
  SqlChatBranchGraphPage,
  SqlChatBranchSummary,
  SqlCreateChatBranchInput,
} from "../../../shared/storage/src/sqlStorageTypes.ts";
import type { ISqlStorage } from "../../../shared/storage/src/sqlStorageContracts.ts";
import type { StorageRpcWireArg } from "../storageRpcWebSocket.ts";
import type { RpcDomainContext } from "./domainContext.ts";
import {
  assetCatalogPageSchema,
  assetCatalogStateSchema,
  assetCatalogStatsSchema,
  botChatStatsListSchema,
  branchGraphPageSchema,
  branchGraphSchema,
  branchSummaryListSchema,
  branchSummarySchema,
  decodePromptFields,
  lorebookFieldsSchema,
  lorebookListSchema,
  messageListSchema,
  messagePageSchema,
  messageSearchListSchema,
  numberSchema,
  pluginMetadataListSchema,
  pluginMetadataNullableSchema,
  pluginRecordWithScriptListSchema,
  pluginScriptSchema,
  restoreApplyResultSchema,
  restorePreviewSchema,
  restoreRevisionSchema,
  restoreStagingStatusSchema,
  revisionDetailsSchema,
  revisionDiffSchema,
  revisionListSchema,
  scriptListSchema,
  singleCustomScriptSchema,
  stringArraySchema,
  tableDataSchema,
  tableInfoListSchema,
  tokenUsageListSchema,
} from "./wireSchemas.ts";
import { messageSchema } from "../../../drivers/common/domainSchemas.ts";
import { z } from "zod";

const wireRecordSchema = z.looseObject({});

/**
 * Validates that a caller-supplied value can be serialized as a storage RPC
 * wire argument.
 * 호출자가 전달한 값이 저장소 RPC 와이어 인수로 직렬화될 수 있는지 검증함.
 */
function toWireArg(value: unknown): StorageRpcWireArg {
  if (
    value === undefined ||
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "object"
  ) {
    return value;
  }
  throw new TypeError(
    `Unsupported storage RPC wire argument type: ${typeof value}`,
  );
}

/**
 * Creates the `table` domain (raw table listing and paged data).
 * `table` 도메인(원시 테이블 목록과 페이지 단위 데이터)을 생성함.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트.
 * @returns The table domain. 테이블 도메인.
 */
export function createTableDomain(
  ctx: RpcDomainContext,
): ISqlStorage["table"] {
  return {
    list: (): Promise<NodePostgresTableInfo[]> =>
      ctx.rpc("table", "list", tableInfoListSchema),
    data: (
      table: string,
      options?: {
        offset?: number;
        limit?: number;
        sortColumn?: string;
        sortOrder?: "asc" | "desc";
        search?: string;
        columns?: string[];
      },
    ): Promise<NodePostgresTableData> =>
      ctx.rpc("table", "data", tableDataSchema, [table, options]),
  };
}

/**
 * Creates the `stats` domain (token usage and bot chat statistics).
 * `stats` 도메인(토큰 사용량과 봇 채팅 통계)을 생성함.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트.
 * @returns The stats domain. 통계 도메인.
 */
export function createStatsDomain(ctx: RpcDomainContext): ISqlStorage["stats"] {
  return {
    tokenUsage: (): Promise<NodePostgresTokenUsage[]> =>
      ctx.rpc("stats", "tokenUsage", tokenUsageListSchema),
    botChats: (): Promise<NodePostgresBotChatStats[]> =>
      ctx.rpc("stats", "botChats", botChatStatsListSchema),
  };
}

/**
 * Creates the `revision` domain (revision history, diffs, and restore
 * previews) and records revisions reported by successful restores.
 * `revision` 도메인(리비전 이력, 차이, 복원 미리보기)을 생성하며, 성공한
 * 복원이 보고한 리비전을 기록함.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트.
 * @returns The revision domain. 리비전 도메인.
 */
export function createRevisionDomain(
  ctx: RpcDomainContext,
): ISqlStorage["revision"] {
  return {
    list: (limit?: number): Promise<NodePostgresRevision[]> =>
      ctx.rpc("revision", "list", revisionListSchema, [limit]),
    details: (
      revisionId: number,
    ): Promise<NodePostgresRevisionDetails | null> =>
      ctx.rpc("revision", "details", revisionDetailsSchema, [revisionId]),
    diff: (
      baseId: number,
      targetId: number,
    ): Promise<NodePostgresRevisionDiff | null> =>
      ctx.rpc("revision", "diff", revisionDiffSchema, [baseId, targetId]),
    previewRestore: (
      revisionId: number,
    ): Promise<NodePostgresRestorePreview | null> =>
      ctx.rpc("revision", "previewRestore", restorePreviewSchema, [revisionId]),
    restore: async (
      revisionId: number,
    ): Promise<{ revision: number; revisionId: number }> => {
      const res = await ctx.rpc("revision", "restore", restoreRevisionSchema, [
        revisionId,
      ]);
      ctx.noteRevision(res.revision);
      return res;
    },
  };
}

/**
 * Creates the `branch` domain (chat branch listing, graphs, and activation).
 * `branch` 도메인(채팅 브랜치 목록, 그래프, 활성화)을 생성함.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트.
 * @returns The branch domain. 브랜치 도메인.
 */
export function createBranchDomain(
  ctx: RpcDomainContext,
): ISqlStorage["branch"] {
  return {
    list: (chatId: string): Promise<SqlChatBranchSummary[]> =>
      ctx.rpc("branch", "list", branchSummaryListSchema, [chatId]),
    graph: (chatId: string): Promise<SqlChatBranchGraphData> =>
      ctx.rpc("branch", "graph", branchGraphSchema, [chatId]),
    graphPage: (
      chatId: string,
      offset: number,
      limit: number,
    ): Promise<SqlChatBranchGraphPage> =>
      ctx.rpc("branch", "graphPage", branchGraphPageSchema, [
        chatId,
        offset,
        limit,
      ]),
    messages: (
      chatId: string,
      branchId: string,
      options?: {
        messageLimit?: number;
        mode?: "full" | "generation" | "graph";
      },
    ): Promise<Message[]> =>
      ctx.rpc("branch", "messages", messageListSchema, [
        chatId,
        branchId,
        options,
      ]),
    create: (input: SqlCreateChatBranchInput): Promise<SqlChatBranchSummary> =>
      ctx.rpc("branch", "create", branchSummarySchema, [input]),
    activate: (chatId: string, branchId: string): Promise<void> =>
      ctx.rpcVoid("branch", "activate", [chatId, branchId]),
  };
}

const messageFieldsBase = (): MessageFields => ({
  chatId: "",
  illustrations: [],
  role: "user",
  data: "",
  saying: "",
  time: 0,
  generationInfo: {},
  promptInfo: {},
  name: "",
  otherUser: false,
  disabled: false,
  isComment: false,
});

const wireRecordListSchema = z.array(wireRecordSchema);

function projectMessageFields<K extends keyof MessageFields>(
  raw: object,
  keys: readonly K[],
): Pick<MessageFields, K> {
  const allowed = new Set<string>(keys.map(String));
  let full = messageFieldsBase();
  for (const [name, value] of Object.entries(raw)) {
    if (allowed.has(name)) {
      full = withProperty(full, name, value);
    }
  }
  return projectFields(full, keys);
}

/**
 * Creates the `message` domain (create, delete, list, read, readMany, update, page, and search).
 * `message` 도메인(생성, 삭제, 목록, 조회, 배치 조회, 수정, 페이지, 검색)을 생성함.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트.
 * @returns The message domain. 메시지 도메인.
 */
export function createMessageDomain(
  ctx: RpcDomainContext,
): ISqlStorage["message"] {
  return {
    create: (chatId: string, message: Message): Promise<Message> =>
      ctx.rpc("message", "create", messageSchema, [chatId, message]),
    delete: (id: string): Promise<void> =>
      ctx.rpcVoid("message", "delete", [id]),
    list: (chatId: string): Promise<string[]> =>
      ctx.rpc("message", "list", stringArraySchema, [chatId]),
    read: async <K extends keyof MessageFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<MessageFields, K>> =>
      projectMessageFields(
        await ctx.rpc("message", "read", wireRecordSchema, [id, ...keys]),
        keys,
      ),
    readMany: async <K extends keyof MessageFields>(
      ids: readonly string[],
      keys: readonly [K, ...K[]],
    ): Promise<Array<Pick<MessageFields, K>>> => {
      const rows = await ctx.rpc("message", "readMany", wireRecordListSchema, [
        ids,
        keys,
      ]);
      return rows.map((row) => projectMessageFields(row, keys));
    },
    update: (id: string, patch: MessagePatch): Promise<void> =>
      ctx.rpcVoid("message", "update", [id, patch]),
    page: (
      chatId: string,
      before: number | undefined,
      limit: number,
    ): Promise<SqlMessagePage> =>
      ctx.rpc("message", "page", messagePageSchema, [chatId, before, limit]),
    search: (
      query: string,
      scope?: "all" | "active" | "cold",
      limit?: number,
    ): Promise<NodePostgresMessageSearchResult[]> =>
      ctx.rpc("message", "search", messageSearchListSchema, [
        query,
        scope,
        limit,
      ]),
  };
}

/**
 * Creates the `plugin` metadata and script storage domain.
 * `plugin` 메타데이터 및 스크립트 저장 도메인을 생성함.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트.
 * @returns The plugin domain. 플러그인 도메인.
 */
export function createPluginDomain(ctx: RpcDomainContext): IPluginStorage {
  return {
    script: {
      load: (pluginId: string): Promise<PluginScript | null> =>
        ctx.rpc("plugin.script", "load", pluginScriptSchema, [pluginId]),
      upsert: (script: PluginScript): Promise<void> =>
        ctx.rpcVoid("plugin.script", "upsert", [script]),
      upsertMany: (scripts: readonly PluginScript[]): Promise<void> =>
        ctx.rpcVoid("plugin.script", "upsertMany", [scripts]),
    },
    load: (pluginId: string): Promise<PluginMetadata | null> =>
      ctx.rpc("plugin", "load", pluginMetadataNullableSchema, [pluginId]),
    loadAll: (options?: PluginLoadOptions): Promise<PluginMetadata[]> =>
      ctx.rpc("plugin", "loadAll", pluginMetadataListSchema, [options]),
    loadAllWithScripts: (
      options?: PluginLoadOptions,
    ): Promise<PluginRecordWithScript[]> =>
      ctx.rpc("plugin", "loadAllWithScripts", pluginRecordWithScriptListSchema, [
        options,
      ]),
    upsert: (plugin: PluginMetadata): Promise<void> =>
      ctx.rpcVoid("plugin", "upsert", [plugin]),
    upsertMany: (plugins: readonly PluginMetadata[]): Promise<void> =>
      ctx.rpcVoid("plugin", "upsertMany", [plugins]),
    delete: (pluginId: string): Promise<void> =>
      ctx.rpcVoid("plugin", "delete", [pluginId]),
    deleteMany: (pluginIds: readonly string[]): Promise<void> =>
      ctx.rpcVoid("plugin", "deleteMany", [pluginIds]),
    patchArguments: (id, patch) => ctx.rpcVoid("plugin", "patchArguments", [id, patch]),
    setEnabled: (pluginId: string, enabled: boolean): Promise<void> =>
      ctx.rpcVoid("plugin", "setEnabled", [pluginId, enabled]),
    reorder: (pluginIds: readonly string[]): Promise<void> =>
      ctx.rpcVoid("plugin", "reorder", [pluginIds]),
  };
}

/**
 * Creates the `prompt` domain (root prompt settings view).
 * `prompt` 도메인(루트 프롬프트 설정 뷰)을 생성함.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트.
 * @returns The prompt domain. 프롬프트 도메인.
 */
export function createPromptDomain(
  ctx: RpcDomainContext,
): ISqlStorage["prompt"] {
  return {
    read: async (): Promise<PromptFields> =>
      decodePromptFields(await ctx.rpcRaw("prompt", "read")),
    update: (patch: PromptUpdate): Promise<void> =>
      ctx.rpcVoid("prompt", "update", [patch]),
  };
}

/**
 * Creates the `lorebook` domain (positional global books).
 * `lorebook` 도메인(위치 기반 전역 북)을 생성함.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트.
 * @returns The lorebook domain. 로북 도메인.
 */
export function createLorebookDomain(
  ctx: RpcDomainContext,
): ISqlStorage["lorebook"] {
  return {
    count: (): Promise<number> => ctx.rpc("lorebook", "count", numberSchema),
    list: (options: {
      offset: number;
      limit: number;
    }): Promise<Array<Pick<LorebookFields, "position" | "name">>> =>
      ctx.rpc("lorebook", "list", lorebookListSchema, [options]),
    read: (position: number): Promise<LorebookFields> =>
      ctx.rpc("lorebook", "read", lorebookFieldsSchema, [position]),
    update: (position: number, patch: LorebookUpdate): Promise<void> =>
      ctx.rpcVoid("lorebook", "update", [position, patch]),
    create: (name: string): Promise<number> =>
      ctx.rpc("lorebook", "create", numberSchema, [name]),
    delete: (position: number): Promise<void> =>
      ctx.rpcVoid("lorebook", "delete", [position]),
    move: (position: number, to: number): Promise<void> =>
      ctx.rpcVoid("lorebook", "move", [position, to]),
  };
}

/**
 * Creates the `script` domain (global regex rules).
 * `script` 도메인(전역 정규식 규칙)을 생성함.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트.
 * @returns The script domain. 스크립트 도메인.
 */
export function createScriptDomain(
  ctx: RpcDomainContext,
): ISqlStorage["script"] {
  return {
    count: (): Promise<number> => ctx.rpc("script", "count", numberSchema),
    list: (options: {
      offset: number;
      limit: number;
    }): Promise<
      Array<
        Pick<customscript, "comment" | "type" | "ableFlag"> & {
          position: number;
        }
      >
    > => ctx.rpc("script", "list", scriptListSchema, [options]),
    read: (position: number): Promise<customscript> =>
      ctx.rpc("script", "read", singleCustomScriptSchema, [position]),
    update: (position: number, patch: Partial<customscript>): Promise<void> =>
      ctx.rpcVoid("script", "update", [position, patch]),
    create: (value: customscript, position?: number): Promise<number> =>
      ctx.rpc("script", "create", numberSchema, [value, position]),
    delete: (position: number): Promise<void> =>
      ctx.rpcVoid("script", "delete", [position]),
    move: (position: number, to: number): Promise<void> =>
      ctx.rpcVoid("script", "move", [position, to]),
  };
}

/**
 * Creates the `pluginCustomStorage` domain, validating unknown plugin values
 * as wire arguments.
 * 알 수 없는 플러그인 값을 와이어 인수로 검증하는 `pluginCustomStorage`
 * 도메인을 생성함.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트.
 * @returns The plugin custom storage domain. 플러그인 사용자 지정 저장 도메인.
 */
export function createPluginCustomStorageDomain(
  ctx: RpcDomainContext,
): ISqlStorage["pluginCustomStorage"] {
  return {
    count: (): Promise<number> =>
      ctx.rpc("pluginCustomStorage", "count", numberSchema),
    keys: (options: { offset: number; limit: number }): Promise<string[]> =>
      ctx.rpc("pluginCustomStorage", "keys", stringArraySchema, [options]),
    get: (key: string): Promise<PluginStorageValue> =>
      ctx.rpcRaw("pluginCustomStorage", "get", [key]),
    set: (key: string, value: PluginStorageValue): Promise<void> =>
      ctx.rpcVoid("pluginCustomStorage", "set", [key, toWireArg(value)]),
    delete: (key: string): Promise<void> =>
      ctx.rpcVoid("pluginCustomStorage", "delete", [key]),
    clear: (): Promise<void> => ctx.rpcVoid("pluginCustomStorage", "clear"),
  };
}

/**
 * Creates the `coldStorage` domain, validating unknown archive values as wire
 * arguments.
 * 알 수 없는 아카이브 값을 와이어 인수로 검증하는 `coldStorage` 도메인을
 * 생성함.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트.
 * @returns The cold storage domain. 콜드 스토리지 도메인.
 */
export function createColdStorageDomain(
  ctx: RpcDomainContext,
): ISqlStorage["coldStorage"] {
  return {
    count: (): Promise<number> => ctx.rpc("coldStorage", "count", numberSchema),
    keys: (options: { offset: number; limit: number }): Promise<string[]> =>
      ctx.rpc("coldStorage", "keys", stringArraySchema, [options]),
    get: (key: string): Promise<unknown | null> =>
      ctx.rpcRaw("coldStorage", "get", [key]),
    set: (key: string, value: unknown): Promise<void> =>
      ctx.rpcVoid("coldStorage", "set", [key, toWireArg(value)]),
    delete: (keys: readonly string[]): Promise<number> =>
      ctx.rpc("coldStorage", "delete", numberSchema, [keys]),
    prune: (retainedKeys: readonly string[]): Promise<number> =>
      ctx.rpc("coldStorage", "prune", numberSchema, [retainedKeys]),
  };
}

/**
 * Creates the `restore` domain (staged portable-backup restore queue).
 * `restore` 도메인(스테이징된 이동식 백업 복원 큐)을 생성함.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트.
 * @returns The restore domain. 복원 도메인.
 */
export function createRestoreDomain(
  ctx: RpcDomainContext,
): ISqlStorage["restore"] {
  return {
    begin: (input: {
      sourceRevision: number;
      recordCount: number;
    }): Promise<void> => ctx.rpcVoid("restore", "begin", [input]),
    append: (records: readonly RestoreRecord[]): Promise<void> =>
      ctx.rpcVoid("restore", "append", [records]),
    // Progress is reported by the server through the realtime hub, so the RPC
    // call only resolves with the final result and the callback is ignored.
    // 진행률은 서버가 실시간 허브로 보고하므로, RPC 호출은 최종 결과만 반환하며
    // 콜백은 사용하지 않음.
    apply: (): Promise<RestoreApplyResult> =>
      ctx.rpc("restore", "apply", restoreApplyResultSchema, [{}]),
    abort: (): Promise<void> => ctx.rpcVoid("restore", "abort"),
    status: (): Promise<RestoreStagingStatus | null> =>
      ctx.rpc("restore", "status", restoreStagingStatusSchema),
  };
}

/**
 * Creates the `assetCatalog` domain (SQL index of the external blob store).
 * `assetCatalog` 도메인(외부 블롭 저장소의 SQL 색인)을 생성함.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트.
 * @returns The asset catalog domain. 자산 카탈로그 도메인.
 */
export function createAssetCatalogDomain(
  ctx: RpcDomainContext,
): ISqlStorage["assetCatalog"] {
  return {
    state: (): Promise<AssetCatalogState> =>
      ctx.rpc("assetCatalog", "state", assetCatalogStateSchema),
    page: (
      prefix: string,
      options: { offset: number; limit: number },
    ): Promise<AssetCatalogPage> =>
      ctx.rpc("assetCatalog", "page", assetCatalogPageSchema, [
        prefix,
        options,
      ]),
    count: (prefix?: string): Promise<number> =>
      ctx.rpc("assetCatalog", "count", numberSchema, [prefix]),
    stats: (): Promise<AssetCatalogStats> =>
      ctx.rpc("assetCatalog", "stats", assetCatalogStatsSchema),
    upsert: (entries: readonly AssetCatalogInput[]): Promise<number> =>
      ctx.rpc("assetCatalog", "upsert", numberSchema, [entries]),
    remove: (keys: readonly string[]): Promise<number> =>
      ctx.rpc("assetCatalog", "remove", numberSchema, [keys]),
    replace: (
      prefix: string,
      entries: readonly AssetCatalogInput[],
    ): Promise<number> =>
      ctx.rpc("assetCatalog", "replace", numberSchema, [prefix, entries]),
    replaceAll: (
      entries: readonly AssetCatalogInput[],
      sourceId?: string | null,
    ): Promise<number> =>
      ctx.rpc("assetCatalog", "replaceAll", numberSchema, [entries, sourceId]),
  };
}
