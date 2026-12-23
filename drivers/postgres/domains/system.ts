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
 * PostgreSQL `ISqlStorage["table"]` implementation.
 * PostgreSQL `ISqlStorage["table"]` 구현체다.
 */
export class TableStorage implements ISqlStorageDomain<"table"> {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }


  /**
   * Lists all database tables and column schemas.
   * 모든 데이터베이스 테이블과 컬럼 스키마를 조회한다.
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
   * Fetches paged table data with sorting and filtering.
   * 정렬·필터링을 적용해 테이블 데이터를 페이지 단위로 조회한다.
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
 * PostgreSQL `ISqlStorage["stats"]` implementation.
 * PostgreSQL `ISqlStorage["stats"]` 구현체다.
 */
export class StatsStorage implements ISqlStorageDomain<"stats"> {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }


  /**
   * Returns aggregated token usage by model.
   * 모델별 집계된 토큰 사용량을 반환한다.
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
   * Returns chat statistics per bot.
   * 봇별 채팅 통계를 반환한다.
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
 * PostgreSQL `ISqlStorage["revision"]` implementation.
 * PostgreSQL `ISqlStorage["revision"]` 구현체다.
 */
export class RevisionStorage implements ISqlStorageDomain<"revision"> {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }


  /**
   * Lists recent storage revisions.
   * 최근 저장소 리비전 목록을 조회한다.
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
   * Gets revision details and changed entities.
   * 리비전 상세 정보와 변경된 엔티티를 조회한다.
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
   * Computes the diff between two revisions.
   * 두 리비전 간의 차이를 계산한다.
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
   * Previews changes before restoring a revision.
   * 리비전 복원 전 변경 사항을 미리 본다.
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
   * Restores storage state to a specific revision.
   * 저장소 상태를 지정한 리비전으로 복원한다.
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
