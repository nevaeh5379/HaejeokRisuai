import type {
  NodePostgresBotChatStats,
  NodePostgresRevision,
  NodePostgresRevisionDetails,
  NodePostgresRevisionDiff,
  NodePostgresRestorePreview,
  NodePostgresTableData,
  NodePostgresTableInfo,
  NodePostgresTokenUsage,
} from "../../../shared/protocol/databaseApi.ts";
import * as explorerUtils from "../utils/explorer.ts";
import * as revisionUtils from "../utils/revision.ts";
import { type ISqlStorageDomain, namespaceLogger, type PostgresDomainContext } from "./shared.ts";

const tableLog = namespaceLogger("table");
const statsLog = namespaceLogger("stats");
const revisionLog = namespaceLogger("revision");

/**
 * PostgreSQL `TableStorage` implementation conforming to `ISqlStorage["table"]`.
 * `ISqlStorage["table"]` 계약을 구현하는 PostgreSQL `TableStorage` 클래스입니다.
 */
export class TableStorage implements ISqlStorageDomain<"table"> {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }


  /**
   * List all database tables and column schemas
   */
  async list(): Promise<NodePostgresTableInfo[]> {
    const startedAt = Date.now();
    tableLog.debug("table.list start");
    const tables = await explorerUtils.listExplorerTables(this.ctx.db);
    tableLog.debug("table.list done", {
      count: tables.length,
      ms: Date.now() - startedAt,
    });
    return tables;
  }

  /**
   * Fetch paged table data with sorting and filtering
   */
  async data(
      table: string,
      options?: {
        offset?: number;
        limit?: number;
        sortColumn?: string;
        sortOrder?: "asc" | "desc";
        search?: string;
        columns?: string[];
      },
    ): Promise<NodePostgresTableData> {
    const startedAt = Date.now();
    const {
      offset = null,
      limit = null,
      sortColumn = null,
      sortOrder = null,
      search,
      columns = null,
    } = options ?? {};
    tableLog.debug("table.data start", {
      table,
      offset,
      limit,
      sortColumn,
      sortOrder,
      hasSearch: search !== undefined,
      columns,
    });
    const data = await explorerUtils.getExplorerTableData(
      this.ctx.db,
      table,
      options,
    );
    tableLog.debug("table.data done", {
      table,
      rows: data.rows.length,
      total: data.total,
      ms: Date.now() - startedAt,
    });
    return data;
  }

}

/**
 * PostgreSQL `StatsStorage` implementation conforming to `ISqlStorage["stats"]`.
 * `ISqlStorage["stats"]` 계약을 구현하는 PostgreSQL `StatsStorage` 클래스입니다.
 */
export class StatsStorage implements ISqlStorageDomain<"stats"> {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }


  /**
   * Aggregated token usage by model
   */
  async tokenUsage(): Promise<NodePostgresTokenUsage[]> {
    const startedAt = Date.now();
    statsLog.debug("stats.tokenUsage start");
    const usage = await explorerUtils.getTokenUsageStats(this.ctx.db);
    statsLog.debug("stats.tokenUsage done", {
      count: usage.length,
      ms: Date.now() - startedAt,
    });
    return usage;
  }

  /**
   * Chat statistics per bot
   */
  async botChats(): Promise<NodePostgresBotChatStats[]> {
    const startedAt = Date.now();
    statsLog.debug("stats.botChats start");
    const bots = await explorerUtils.getBotChatStats(this.ctx.db);
    statsLog.debug("stats.botChats done", {
      count: bots.length,
      ms: Date.now() - startedAt,
    });
    return bots;
  }

}

/**
 * PostgreSQL `RevisionStorage` implementation conforming to `ISqlStorage["revision"]`.
 * `ISqlStorage["revision"]` 계약을 구현하는 PostgreSQL `RevisionStorage` 클래스입니다.
 */
export class RevisionStorage implements ISqlStorageDomain<"revision"> {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }


  /**
   * List recent storage revisions
   */
  async list(limit?: number): Promise<NodePostgresRevision[]> {
    const startedAt = Date.now();
    revisionLog.debug("revision.list start", { limit: limit ?? null });
    const revisions = await revisionUtils.listRevisions(this.ctx.db, limit);
    revisionLog.debug("revision.list done", {
      count: revisions.length,
      ms: Date.now() - startedAt,
    });
    return revisions;
  }

  /**
   * Get revision details and changed entities
   */
  async details(
      revisionId: number,
    ): Promise<NodePostgresRevisionDetails | null> {
    const startedAt = Date.now();
    revisionLog.debug("revision.details start", { revisionId });
    const details = await revisionUtils.getRevisionDetails(
      this.ctx.db,
      revisionId,
    );
    revisionLog.debug("revision.details done", {
      revisionId,
      found: details !== null,
      ms: Date.now() - startedAt,
    });
    return details;
  }

  /**
   * Compute diff between two revisions
   */
  async diff(
      baseId: number,
      targetId: number,
    ): Promise<NodePostgresRevisionDiff | null> {
    const startedAt = Date.now();
    revisionLog.debug("revision.diff start", { baseId, targetId });
    const diff = await revisionUtils.getRevisionDiff(
      this.ctx.db,
      baseId,
      targetId,
    );
    revisionLog.debug("revision.diff done", {
      baseId,
      targetId,
      found: diff !== null,
      totalChanges: diff?.totalChanges ?? null,
      ms: Date.now() - startedAt,
    });
    return diff;
  }

  /**
   * Preview changes before restoring revision
   */
  async previewRestore(
      revisionId: number,
    ): Promise<NodePostgresRestorePreview | null> {
    const startedAt = Date.now();
    revisionLog.debug("revision.previewRestore start", { revisionId });
    const preview = await revisionUtils.previewRestoreRevision(
      this.ctx.db,
      revisionId,
    );
    revisionLog.debug("revision.previewRestore done", {
      revisionId,
      found: preview !== null,
      ms: Date.now() - startedAt,
    });
    return preview;
  }

  /**
   * Restore storage state to a specific revision
   */
  async restore(
      revisionId: number,
    ): Promise<{ revision: number; revisionId: number }> {
    const startedAt = Date.now();
    revisionLog.debug("revision.restore start", { revisionId });
    const result = await revisionUtils.restoreRevision(this.ctx.db, revisionId);
    this.ctx.setCurrentRevision(result.revision);
    revisionLog.debug("revision.restore done", {
      revisionId,
      revision: result.revision,
      ms: Date.now() - startedAt,
    });
    return result;
  }

}
