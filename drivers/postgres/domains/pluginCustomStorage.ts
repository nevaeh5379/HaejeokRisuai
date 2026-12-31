import { writePluginEntries, type WriteTables } from "../../common/writes/records.ts";
import type { StorageEntry } from "../../../shared/protocol/domain/storageWrites.ts";
import * as pluginUtils from "../utils/plugin.ts";
import { writeBatch, type ISqlStorageDomain, namespaceLogger, type PostgresDomainContext } from "./shared.ts";

const pluginStorageLog = namespaceLogger("pluginCustomStorage");

/**
 * PostgreSQL `ISqlStorage["pluginCustomStorage"]` implementation.
 * PostgreSQL `ISqlStorage["pluginCustomStorage"]` 구현체다.
 */

export class PluginCustomStorage implements ISqlStorageDomain<"pluginCustomStorage"> {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }


  /**
   * Returns the total number of plugin custom storage keys.
   * 전체 플러그인 커스텀 스토리지 키 수를 반환한다.
   */
  async count(): Promise<number> {
    const startedAt = Date.now();
    pluginStorageLog.debug("pluginCustomStorage.count start");
    const count = await pluginUtils.countPluginCustomStorage(this.ctx.db);
    pluginStorageLog.debug("pluginCustomStorage.count done", {
      count,
      ms: Date.now() - startedAt,
    });
    return count;
  }

  /**
   * Returns keys ordered lexically.
   * 사전순으로 정렬된 키를 반환한다.
   */
  async keys(options: {
      offset: number;
      limit: number;
    }): Promise<string[]> {
    const startedAt = Date.now();
    pluginStorageLog.debug("pluginCustomStorage.keys start", {
      offset: options.offset,
      limit: options.limit,
    });
    const keys = await pluginUtils.listPluginCustomStorageKeys(
      this.ctx.db,
      options,
    );
    pluginStorageLog.debug("pluginCustomStorage.keys done", {
      count: keys.length,
      ms: Date.now() - startedAt,
    });
    return keys;
  }

  /**
   * Reads a value; returns `undefined` when missing.
   * 값을 읽는다. 키가 없으면 `undefined`를 반환한다.
   */
  async get(key: string): Promise<string | undefined> {
    const startedAt = Date.now();
    pluginStorageLog.debug("pluginCustomStorage.get start", { key });
    const value = await pluginUtils.getPluginCustomStorageValue(this.ctx.db, key);
    pluginStorageLog.debug("pluginCustomStorage.get done", {
      key,
      found: value !== undefined,
      ms: Date.now() - startedAt,
    });
    return value;
  }

  /**
   * Sets a plugin custom storage value.
   * 플러그인 커스텀 스토리지 값을 저장한다.
   */
  async set(key: string, value: string): Promise<void> {
    return this.setMany([{ key, value }]);
  }

  /** Writes plugin values in one revision. 단일 리비전에서 플러그인 값을 저장한다. */
  async setMany(entries: readonly StorageEntry[]): Promise<void> {
    if (entries.length === 0) return;
    await writeBatch(this.ctx, "pluginCustomStorage:set", trx =>
      writePluginEntries(trx.$pickTables<keyof WriteTables>(), entries));
  }

  /**
   * Deletes a key; missing keys are a no-op.
   * 키를 삭제한다. 없는 키는 무시한다.
   */
  async delete(key: string): Promise<void> {
    const startedAt = Date.now();
    pluginStorageLog.debug("pluginCustomStorage.delete start", { key });
    await pluginUtils.deletePluginCustomStorageValue(
      this.ctx.db,
      key,
      this.ctx.setCurrentRevision,
    );
    pluginStorageLog.debug("pluginCustomStorage.delete done", {
      key,
      ms: Date.now() - startedAt,
    });
  }

  /**
   * Clears all plugin custom storage entries.
   * 모든 플러그인 커스텀 스토리지 항목을 비운다.
   */
  async clear(): Promise<void> {
    const startedAt = Date.now();
    pluginStorageLog.debug("pluginCustomStorage.clear start");
    await pluginUtils.clearPluginCustomStorage(
      this.ctx.db,
      this.ctx.setCurrentRevision,
    );
    pluginStorageLog.debug("pluginCustomStorage.clear done", {
      ms: Date.now() - startedAt,
    });
  }

}
