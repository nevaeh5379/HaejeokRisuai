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
 * PostgreSQL `AssetCatalogStorage` implementation conforming to `ISqlStorage["assetCatalog"]`.
 * `ISqlStorage["assetCatalog"]` 계약을 구현하는 PostgreSQL `AssetCatalogStorage` 클래스입니다.
 */

export class AssetCatalogStorage implements ISqlStorageDomain<"assetCatalog"> {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }


  /**
   * Reads the catalog mirror state without touching catalog rows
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
   * Reads one ordered slice of the catalog under a prefix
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
   * Counts catalog rows under a prefix without reading them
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
   * Reports catalog object count and total byte size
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
   * Writes entries, overwriting rows with the same key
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
   * Deletes the given keys and returns the number removed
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
   * Replaces every catalog row inside a non-empty prefix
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
   * Replaces the whole catalog and records the mirror state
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
