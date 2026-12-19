import * as coldStorageUtils from "../utils/coldStorage.ts";
import { type ISqlStorageDomain, namespaceLogger, type PostgresDomainContext } from "./shared.ts";

const coldStorageLog = namespaceLogger("coldStorage");

/**
 * PostgreSQL `ColdStorage` implementation conforming to `ISqlStorage["coldStorage"]`.
 * `ISqlStorage["coldStorage"]` 계약을 구현하는 PostgreSQL `ColdStorage` 클래스입니다.
 */

export class ColdStorage implements ISqlStorageDomain<"coldStorage"> {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }


  /**
   * Total number of cold storage archives
   */
  async count(): Promise<number> {
    const startedAt = Date.now();
    coldStorageLog.debug("coldStorage.count start");
    const count = await coldStorageUtils.countColdStorage(this.ctx.db);
    coldStorageLog.debug("coldStorage.count done", {
      count,
      ms: Date.now() - startedAt,
    });
    return count;
  }

  /**
   * Keys only, ordered lexically
   */
  async keys(options: {
      offset: number;
      limit: number;
    }): Promise<string[]> {
    const startedAt = Date.now();
    coldStorageLog.debug("coldStorage.keys start", {
      offset: options.offset,
      limit: options.limit,
    });
    const keys = await coldStorageUtils.listColdStorageKeys(this.ctx.db, options);
    coldStorageLog.debug("coldStorage.keys done", {
      count: keys.length,
      ms: Date.now() - startedAt,
    });
    return keys;
  }

  /**
   * Missing archives return null
   */
  async get(key: string): Promise<unknown | null> {
    const startedAt = Date.now();
    coldStorageLog.debug("coldStorage.get start", { key });
    const item = await coldStorageUtils.getColdStorageItem(this.ctx.db, key);
    coldStorageLog.debug("coldStorage.get done", {
      key,
      found: item !== null,
      ms: Date.now() - startedAt,
    });
    return item;
  }

  /**
   * Set cold storage payload
   */
  async set(key: string, value: unknown): Promise<void> {
    const startedAt = Date.now();
    coldStorageLog.debug("coldStorage.set start", { key });
    await coldStorageUtils.setColdStorageItem(this.ctx.db, key, value);
    coldStorageLog.debug("coldStorage.set done", {
      key,
      ms: Date.now() - startedAt,
    });
  }

  /**
   * Deletes specified archives and returns the number removed; duplicate keys count once
   */
  async delete(keys: readonly string[]): Promise<number> {
    const startedAt = Date.now();
    coldStorageLog.debug("coldStorage.delete start", { count: keys.length });
    const removed = await coldStorageUtils.deleteColdStorageItems(
      this.ctx.db,
      keys,
    );
    coldStorageLog.debug("coldStorage.delete done", {
      removed,
      ms: Date.now() - startedAt,
    });
    return removed;
  }

  /**
   * Prune archives not in the retained list
   */
  async prune(retainedKeys: readonly string[]): Promise<number> {
    const startedAt = Date.now();
    coldStorageLog.debug("coldStorage.prune start", {
      retained: retainedKeys.length,
    });
    const removed = await coldStorageUtils.pruneColdStorageItems(
      this.ctx.db,
      retainedKeys,
    );
    coldStorageLog.debug("coldStorage.prune done", {
      removed,
      ms: Date.now() - startedAt,
    });
    return removed;
  }

}
