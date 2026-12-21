import type {
  AssetCatalogInput,
  AssetCatalogPage,
  AssetCatalogState,
  AssetCatalogStats,
} from "../../../shared/storage/src/sqlStorage.ts";
import * as assetCatalogUtils from "../utils/assetCatalog.ts";
import { type ISqlStorageDomain, namespaceLogger, type PostgresDomainContext } from "./shared.ts";

const assetCatalogLog = namespaceLogger("assetCatalog");

/**
 * PostgreSQL `ISqlStorage["assetCatalog"]` implementation.
 * PostgreSQL `ISqlStorage["assetCatalog"]` 구현체다.
 */

export class AssetCatalogStorage implements ISqlStorageDomain<"assetCatalog"> {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }


  /**
   * Reads the catalog mirror state without touching catalog rows.
   * 카탈로그 행을 건드리지 않고 미러 상태를 읽는다.
   */
  async state(): Promise<AssetCatalogState> {
    const startedAt = Date.now();
    assetCatalogLog.debug("assetCatalog.state start");
    const state = await assetCatalogUtils.readCatalogState(this.ctx.db);
    assetCatalogLog.debug("assetCatalog.state done", {
      initialized: state.initialized,
      sourceId: state.sourceId,
      syncedAt: state.syncedAt,
      ms: Date.now() - startedAt,
    });
    return state;
  }

  /**
   * Reads one ordered slice of the catalog under a prefix.
   * 접두사 아래 카탈로그의 정렬된 한 구간을 읽는다.
   */
  async page(
      prefix: string,
      options: { offset: number; limit: number },
    ): Promise<AssetCatalogPage> {
    const startedAt = Date.now();
    assetCatalogLog.debug("assetCatalog.page start", {
      prefix,
      offset: options.offset,
      limit: options.limit,
    });
    const page = await assetCatalogUtils.listCatalogPage(
      this.ctx.db,
      prefix,
      options,
    );
    assetCatalogLog.debug("assetCatalog.page done", {
      prefix,
      count: page.entries.length,
      total: page.total,
      hasMore: page.hasMore,
      ms: Date.now() - startedAt,
    });
    return page;
  }

  /**
   * Counts catalog rows under a prefix without reading them.
   * 행을 읽지 않고 접두사 아래 카탈로그 행 수를 센다.
   */
  async count(prefix = ""): Promise<number> {
    const startedAt = Date.now();
    assetCatalogLog.debug("assetCatalog.count start", { prefix });
    const count = await assetCatalogUtils.countCatalogRows(this.ctx.db, prefix);
    assetCatalogLog.debug("assetCatalog.count done", {
      prefix,
      count,
      ms: Date.now() - startedAt,
    });
    return count;
  }

  /**
   * Reports catalog object count and total byte size.
   * 카탈로그 객체 수와 전체 바이트 크기를 반환한다.
   */
  async stats(): Promise<AssetCatalogStats> {
    const startedAt = Date.now();
    assetCatalogLog.debug("assetCatalog.stats start");
    const stats = await assetCatalogUtils.readCatalogStats(this.ctx.db);
    assetCatalogLog.debug("assetCatalog.stats done", {
      totalObjects: stats.totalObjects,
      totalSizeBytes: stats.totalSizeBytes,
      ms: Date.now() - startedAt,
    });
    return stats;
  }

  /**
   * Writes entries, overwriting rows with the same key.
   * 항목을 기록하며, 같은 키의 행은 덮어쓴다.
   */
  async upsert(entries: readonly AssetCatalogInput[]): Promise<number> {
    const startedAt = Date.now();
    assetCatalogLog.debug("assetCatalog.upsert start", {
      count: entries.length,
    });
    const written = await assetCatalogUtils.upsertCatalogEntries(
      this.ctx.db,
      entries,
    );
    assetCatalogLog.debug("assetCatalog.upsert done", {
      written,
      ms: Date.now() - startedAt,
    });
    return written;
  }

  /**
   * Deletes the given keys and returns the number removed.
   * 지정한 키를 삭제하고 삭제된 행 수를 반환한다.
   */
  async remove(keys: readonly string[]): Promise<number> {
    const startedAt = Date.now();
    assetCatalogLog.debug("assetCatalog.remove start", {
      count: keys.length,
    });
    const removed = await assetCatalogUtils.removeCatalogKeys(this.ctx.db, keys);
    assetCatalogLog.debug("assetCatalog.remove done", {
      removed,
      ms: Date.now() - startedAt,
    });
    return removed;
  }

  /**
   * Replaces every catalog row inside a non-empty prefix.
   * 비어 있지 않은 접두사 안의 모든 카탈로그 행을 교체한다.
   */
  async replace(
      prefix: string,
      entries: readonly AssetCatalogInput[],
    ): Promise<number> {
    const startedAt = Date.now();
    assetCatalogLog.debug("assetCatalog.replace start", {
      prefix,
      count: entries.length,
    });
    const written = await assetCatalogUtils.replaceCatalogPrefix(
      this.ctx.db,
      prefix,
      entries,
    );
    assetCatalogLog.debug("assetCatalog.replace done", {
      prefix,
      written,
      ms: Date.now() - startedAt,
    });
    return written;
  }

  /**
   * Replaces the whole catalog and records the mirror state.
   * 전체 카탈로그를 교체하고 미러 상태를 기록한다.
   */
  async replaceAll(
      entries: readonly AssetCatalogInput[],
      sourceId: string | null = null,
    ): Promise<number> {
    const startedAt = Date.now();
    assetCatalogLog.debug("assetCatalog.replaceAll start", {
      count: entries.length,
      sourceId,
    });
    const written = await assetCatalogUtils.replaceAllCatalogEntries(
      this.ctx.db,
      entries,
      sourceId,
    );
    assetCatalogLog.debug("assetCatalog.replaceAll done", {
      written,
      ms: Date.now() - startedAt,
    });
    return written;
  }

}
