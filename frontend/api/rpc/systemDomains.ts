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
import type { customscript } from "../../../shared/protocol/domain/database.ts";
import type {
  LorebookFields,
  LorebookUpdate,
} from "../../../shared/protocol/domain/lorebook.ts";
import type {
  PluginMetadata,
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
import type { SqlCommitResult } from "../../../shared/protocol/src/sqlCommit.ts";
import type { Message } from "../../../shared/protocol/domain/database.ts";
import type { ISqlStorage } from "../../../shared/storage/src/sqlStorageContracts.ts";
import type { StorageRpcWireArg } from "../storageRpcWebSocket.ts";
import { projectWireValue } from "./wireProjection.ts";
import type { RpcDomainContext } from "./domainContext.ts";

/**
 * Creates the `table` domain (raw table listing and paged data).
 * `table` 도메인(원시 테이블 목록과 페이지 단위 데이터)을 생성합니다.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트입니다.
 * @returns The table domain. 테이블 도메인입니다.
 */
export function createTableDomain(
  ctx: RpcDomainContext,
): ISqlStorage["table"] {
  return {
    list: (): Promise<NodePostgresTableInfo[]> => ctx.rpc("table", "list"),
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
      ctx.rpc("table", "data", [table, options]),
  };
}

/**
 * Creates the `stats` domain (token usage and bot chat statistics).
 * `stats` 도메인(토큰 사용량과 봇 채팅 통계)을 생성합니다.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트입니다.
 * @returns The stats domain. 통계 도메인입니다.
 */
export function createStatsDomain(ctx: RpcDomainContext): ISqlStorage["stats"] {
  return {
    tokenUsage: (): Promise<NodePostgresTokenUsage[]> =>
      ctx.rpc("stats", "tokenUsage"),
    botChats: (): Promise<NodePostgresBotChatStats[]> =>
      ctx.rpc("stats", "botChats"),
  };
}

/**
 * Creates the `revision` domain (revision history, diffs, and restore
 * previews) and records revisions reported by successful restores.
 * `revision` 도메인(리비전 이력, 차이, 복원 미리보기)을 생성하며, 성공한
 * 복원이 보고한 리비전을 기록합니다.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트입니다.
 * @returns The revision domain. 리비전 도메인입니다.
 */
export function createRevisionDomain(
  ctx: RpcDomainContext,
): ISqlStorage["revision"] {
  return {
    list: (limit?: number): Promise<NodePostgresRevision[]> =>
      ctx.rpc("revision", "list", [limit]),
    details: (
      revisionId: number,
    ): Promise<NodePostgresRevisionDetails | null> =>
      ctx.rpc("revision", "details", [revisionId]),
    diff: (
      baseId: number,
      targetId: number,
    ): Promise<NodePostgresRevisionDiff | null> =>
      ctx.rpc("revision", "diff", [baseId, targetId]),
    previewRestore: (
      revisionId: number,
    ): Promise<NodePostgresRestorePreview | null> =>
      ctx.rpc("revision", "previewRestore", [revisionId]),
    restore: async (
      revisionId: number,
    ): Promise<{ revision: number; revisionId: number }> => {
      const res = await ctx.rpc<{ revision: number; revisionId: number }>(
        "revision",
        "restore",
        [revisionId],
      );
      ctx.noteRevision(res.revision);
      return res;
    },
  };
}

/**
 * Creates the `branch` domain (chat branch listing, graphs, and activation).
 * `branch` 도메인(채팅 브랜치 목록, 그래프, 활성화)을 생성합니다.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트입니다.
 * @returns The branch domain. 브랜치 도메인입니다.
 */
export function createBranchDomain(
  ctx: RpcDomainContext,
): ISqlStorage["branch"] {
  return {
    list: (chatId: string): Promise<SqlChatBranchSummary[]> =>
      ctx.rpc("branch", "list", [chatId]),
    graph: (chatId: string): Promise<SqlChatBranchGraphData> =>
      ctx.rpc("branch", "graph", [chatId]),
    graphPage: (
      chatId: string,
      offset: number,
      limit: number,
    ): Promise<SqlChatBranchGraphPage> =>
      ctx.rpc("branch", "graphPage", [chatId, offset, limit]),
    messages: (
      chatId: string,
      branchId: string,
      options?: {
        messageLimit?: number;
        mode?: "full" | "generation" | "graph";
      },
    ): Promise<Message[]> =>
      ctx.rpc("branch", "messages", [chatId, branchId, options]),
    create: (input: SqlCreateChatBranchInput): Promise<SqlChatBranchSummary> =>
      ctx.rpc("branch", "create", [input]),
    activate: (chatId: string, branchId: string): Promise<void> =>
      ctx.rpc("branch", "activate", [chatId, branchId]),
  };
}

/**
 * Creates the `message` domain (save, delete, list, page, and search) and
 * records revisions reported by commit-backed mutations.
 * `message` 도메인(저장, 삭제, 목록, 페이지, 검색)을 생성하며, 커밋 기반
 * 변이가 보고한 리비전을 기록합니다.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트입니다.
 * @returns The message domain. 메시지 도메인입니다.
 */
export function createMessageDomain(
  ctx: RpcDomainContext,
): ISqlStorage["message"] {
  return {
    save: async (
      chatId: string,
      message: Message & { position: number },
    ): Promise<SqlCommitResult> => {
      const res = await ctx.rpc<SqlCommitResult>("message", "save", [
        chatId,
        message,
      ]);
      ctx.noteRevision(res.revision);
      return res;
    },
    delete: async (
      chatId: string,
      messageId: string,
    ): Promise<SqlCommitResult> => {
      const res = await ctx.rpc<SqlCommitResult>("message", "delete", [
        chatId,
        messageId,
      ]);
      ctx.noteRevision(res.revision);
      return res;
    },
    list: (
      chatId: string,
      options?: { mode?: "full" | "generation" },
    ): Promise<Message[]> => ctx.rpc("message", "list", [chatId, options]),
    listMany: (
      chatIds: readonly string[],
      options?: { mode?: "full" | "generation" },
    ): Promise<Record<string, Message[]>> =>
      ctx.rpc("message", "listMany", [chatIds, options]),
    page: (
      chatId: string,
      before: number | undefined,
      limit: number,
    ): Promise<SqlMessagePage> =>
      ctx.rpc("message", "page", [chatId, before, limit]),
    search: (
      query: string,
      scope?: "all" | "active" | "cold",
      limit?: number,
    ): Promise<NodePostgresMessageSearchResult[]> =>
      ctx.rpc("message", "search", [query, scope, limit]),
  };
}

/**
 * Creates the `plugin` metadata and script storage domain.
 * `plugin` 메타데이터 및 스크립트 저장 도메인을 생성합니다.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트입니다.
 * @returns The plugin domain. 플러그인 도메인입니다.
 */
export function createPluginDomain(
  ctx: RpcDomainContext,
): IPluginStorage {
  return {
    script: {
      load: (pluginId: string): Promise<PluginScript | null> =>
        ctx.rpc("plugin.script", "load", [pluginId]),
      upsert: (script: PluginScript): Promise<void> =>
        ctx.rpc("plugin.script", "upsert", [script]),
      upsertMany: (scripts: readonly PluginScript[]): Promise<void> =>
        ctx.rpc("plugin.script", "upsertMany", [scripts]),
    },
    load: (pluginId: string): Promise<PluginMetadata | null> =>
      ctx.rpc("plugin", "load", [pluginId]),
    loadAll: (options?: PluginLoadOptions): Promise<PluginMetadata[]> =>
      ctx.rpc("plugin", "loadAll", [options]),
    upsert: (plugin: PluginMetadata): Promise<void> =>
      ctx.rpc("plugin", "upsert", [plugin]),
    upsertMany: (plugins: readonly PluginMetadata[]): Promise<void> =>
      ctx.rpc("plugin", "upsertMany", [plugins]),
    delete: (pluginId: string): Promise<void> =>
      ctx.rpc("plugin", "delete", [pluginId]),
    deleteMany: (pluginIds: readonly string[]): Promise<void> =>
      ctx.rpc("plugin", "deleteMany", [pluginIds]),
    setEnabled: (pluginId: string, enabled: boolean): Promise<void> =>
      ctx.rpc("plugin", "setEnabled", [pluginId, enabled]),
    reorder: (pluginIds: readonly string[]): Promise<void> =>
      ctx.rpc("plugin", "reorder", [pluginIds]),
  };
}

/**
 * Creates the `prompt` domain (root prompt settings view).
 * `prompt` 도메인(루트 프롬프트 설정 뷰)을 생성합니다.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트입니다.
 * @returns The prompt domain. 프롬프트 도메인입니다.
 */
export function createPromptDomain(
  ctx: RpcDomainContext,
): ISqlStorage["prompt"] {
  return {
    read: (): Promise<PromptFields> => ctx.rpc("prompt", "read"),
    update: (patch: PromptUpdate): Promise<void> =>
      ctx.rpc("prompt", "update", [patch]),
  };
}

/**
 * Creates the `lorebook` domain (positional global books).
 * `lorebook` 도메인(위치 기반 전역 북)을 생성합니다.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트입니다.
 * @returns The lorebook domain. 로북 도메인입니다.
 */
export function createLorebookDomain(
  ctx: RpcDomainContext,
): ISqlStorage["lorebook"] {
  return {
    count: (): Promise<number> => ctx.rpc("lorebook", "count"),
    list: (options: {
      offset: number;
      limit: number;
    }): Promise<Array<Pick<LorebookFields, "position" | "name">>> =>
      ctx.rpc("lorebook", "list", [options]),
    read: (position: number): Promise<LorebookFields> =>
      ctx.rpc("lorebook", "read", [position]),
    update: (position: number, patch: LorebookUpdate): Promise<void> =>
      ctx.rpc("lorebook", "update", [position, patch]),
    create: (name: string): Promise<number> =>
      ctx.rpc("lorebook", "create", [name]),
    delete: (position: number): Promise<void> =>
      ctx.rpc("lorebook", "delete", [position]),
    move: (position: number, to: number): Promise<void> =>
      ctx.rpc("lorebook", "move", [position, to]),
  };
}

/**
 * Creates the `script` domain (global regex rules).
 * `script` 도메인(전역 정규식 규칙)을 생성합니다.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트입니다.
 * @returns The script domain. 스크립트 도메인입니다.
 */
export function createScriptDomain(
  ctx: RpcDomainContext,
): ISqlStorage["script"] {
  return {
    count: (): Promise<number> => ctx.rpc("script", "count"),
    list: (options: {
      offset: number;
      limit: number;
    }): Promise<
      Array<
        Pick<customscript, "comment" | "type" | "ableFlag"> & {
          position: number;
        }
      >
    > => ctx.rpc("script", "list", [options]),
    read: (position: number): Promise<customscript> =>
      ctx.rpc("script", "read", [position]),
    update: (
      position: number,
      patch: Partial<customscript>,
    ): Promise<void> => ctx.rpc("script", "update", [position, patch]),
    create: (value: customscript, position?: number): Promise<number> =>
      ctx.rpc("script", "create", [value, position]),
    delete: (position: number): Promise<void> =>
      ctx.rpc("script", "delete", [position]),
    move: (position: number, to: number): Promise<void> =>
      ctx.rpc("script", "move", [position, to]),
  };
}

/**
 * Creates the `pluginCustomStorage` domain, projecting unknown plugin values
 * onto wire arguments.
 * 알 수 없는 플러그인 값을 와이어 인수로 투영하는 `pluginCustomStorage`
 * 도메인을 생성합니다.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트입니다.
 * @returns The plugin custom storage domain. 플러그인 사용자 지정 저장 도메인입니다.
 */
export function createPluginCustomStorageDomain(
  ctx: RpcDomainContext,
): ISqlStorage["pluginCustomStorage"] {
  return {
    count: (): Promise<number> => ctx.rpc("pluginCustomStorage", "count"),
    keys: (options: { offset: number; limit: number }): Promise<string[]> =>
      ctx.rpc("pluginCustomStorage", "keys", [options]),
    get: (key: string): Promise<PluginStorageValue> =>
      ctx.rpc("pluginCustomStorage", "get", [key]),
    set: (key: string, value: PluginStorageValue): Promise<void> =>
      ctx.rpc("pluginCustomStorage", "set", [
        key,
        projectWireValue<StorageRpcWireArg>(value),
      ]),
    delete: (key: string): Promise<void> =>
      ctx.rpc("pluginCustomStorage", "delete", [key]),
    clear: (): Promise<void> => ctx.rpc("pluginCustomStorage", "clear"),
  };
}

/**
 * Creates the `coldStorage` domain, projecting unknown archive values onto
 * wire arguments.
 * 알 수 없는 아카이브 값을 와이어 인수로 투영하는 `coldStorage` 도메인을
 * 생성합니다.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트입니다.
 * @returns The cold storage domain. 콜드 스토리지 도메인입니다.
 */
export function createColdStorageDomain(
  ctx: RpcDomainContext,
): ISqlStorage["coldStorage"] {
  return {
    count: (): Promise<number> => ctx.rpc("coldStorage", "count"),
    keys: (options: { offset: number; limit: number }): Promise<string[]> =>
      ctx.rpc("coldStorage", "keys", [options]),
    get: (key: string): Promise<unknown | null> =>
      ctx.rpc("coldStorage", "get", [key]),
    set: (key: string, value: unknown): Promise<void> =>
      ctx.rpc("coldStorage", "set", [
        key,
        projectWireValue<StorageRpcWireArg>(value),
      ]),
    delete: (keys: readonly string[]): Promise<number> =>
      ctx.rpc("coldStorage", "delete", [keys]),
    prune: (retainedKeys: readonly string[]): Promise<number> =>
      ctx.rpc("coldStorage", "prune", [retainedKeys]),
  };
}

/**
 * Creates the `restore` domain (staged portable-backup restore queue).
 * `restore` 도메인(스테이징된 이동식 백업 복원 큐)을 생성합니다.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트입니다.
 * @returns The restore domain. 복원 도메인입니다.
 */
export function createRestoreDomain(
  ctx: RpcDomainContext,
): ISqlStorage["restore"] {
  return {
    begin: (input: {
      sourceRevision: number;
      recordCount: number;
    }): Promise<void> => ctx.rpc("restore", "begin", [input]),
    append: (records: readonly RestoreRecord[]): Promise<void> =>
      ctx.rpc("restore", "append", [records]),
    // Progress is reported by the server through the realtime hub, so the RPC
    // call only resolves with the final result and the callback is ignored.
    // 진행률은 서버가 실시간 허브로 보고하므로, RPC 호출은 최종 결과만 반환하며
    // 콜백은 사용하지 않습니다.
    apply: (): Promise<RestoreApplyResult> =>
      ctx.rpc("restore", "apply", [{}]),
    abort: (): Promise<void> => ctx.rpc("restore", "abort"),
    status: (): Promise<RestoreStagingStatus | null> =>
      ctx.rpc("restore", "status"),
  };
}

/**
 * Creates the `assetCatalog` domain (SQL index of the external blob store).
 * `assetCatalog` 도메인(외부 블롭 저장소의 SQL 색인)을 생성합니다.
 *
 * @param ctx - Domain RPC context. 도메인 RPC 컨텍스트입니다.
 * @returns The asset catalog domain. 자산 카탈로그 도메인입니다.
 */
export function createAssetCatalogDomain(
  ctx: RpcDomainContext,
): ISqlStorage["assetCatalog"] {
  return {
    state: (): Promise<AssetCatalogState> =>
      ctx.rpc("assetCatalog", "state"),
    page: (
      prefix: string,
      options: { offset: number; limit: number },
    ): Promise<AssetCatalogPage> =>
      ctx.rpc("assetCatalog", "page", [prefix, options]),
    count: (prefix?: string): Promise<number> =>
      ctx.rpc("assetCatalog", "count", [prefix]),
    stats: (): Promise<AssetCatalogStats> =>
      ctx.rpc("assetCatalog", "stats"),
    upsert: (entries: readonly AssetCatalogInput[]): Promise<number> =>
      ctx.rpc("assetCatalog", "upsert", [entries]),
    remove: (keys: readonly string[]): Promise<number> =>
      ctx.rpc("assetCatalog", "remove", [keys]),
    replace: (
      prefix: string,
      entries: readonly AssetCatalogInput[],
    ): Promise<number> =>
      ctx.rpc("assetCatalog", "replace", [prefix, entries]),
    replaceAll: (
      entries: readonly AssetCatalogInput[],
      sourceId?: string | null,
    ): Promise<number> =>
      ctx.rpc("assetCatalog", "replaceAll", [entries, sourceId]),
  };
}
