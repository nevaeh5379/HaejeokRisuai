import type { StorageEntry } from "../../../shared/protocol/domain/storageWrites.ts";
import * as coldStorageUtils from "../utils/coldStorage.ts";
import { type ISqlStorageDomain, namespaceLogger, type PostgresDomainContext } from "./shared.ts";

const coldStorageLog = namespaceLogger("coldStorage");

/**
 * PostgreSQL `ISqlStorage["coldStorage"]` implementation.
 * PostgreSQL `ISqlStorage["coldStorage"]` 구현체다.
 */

export class ColdStorage implements ISqlStorageDomain<"coldStorage"> {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }


  /**
   * Returns the total number of cold storage archives.
   * 전체 콜드 스토리지 아카이브 수를 반환한다.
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
   * Returns archive keys ordered lexically.
   * 사전순으로 정렬된 아카이브 키를 반환한다.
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
   * Reads a cold storage payload; returns `null` when missing.
   * 콜드 스토리지 페이로드를 읽는다. 없으면 `null`을 반환한다.
   */
  async get(key: string): Promise<string | null> {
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
   * Sets a cold storage payload.
   * 콜드 스토리지 페이로드를 저장한다.
   */
  async set(key: string, value: string): Promise<void> {
    return this.setMany([{ key, value }]);
  }

  /** Writes archives in a single transaction. 단일 트랜잭션으로 아카이브를 저장한다. */
  async setMany(entries: readonly StorageEntry[]): Promise<void> {
    if (entries.length === 0) return;
    await coldStorageUtils.setColdStorageItems(this.ctx.db, entries);
  }

  /**
   * Deletes specified archives and returns the number removed; duplicate keys count once.
   * 지정한 아카이브를 삭제하고 삭제된 수를 반환한다. 중복 키는 한 번만 센다.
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
   * Prunes archives not in the retained list.
   * 보존 목록에 없는 아카이브를 정리한다.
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
