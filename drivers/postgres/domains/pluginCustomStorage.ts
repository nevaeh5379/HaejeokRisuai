import type { PluginStorageValue } from "../../../shared/protocol/domain/pluginTypes.ts";
import * as pluginUtils from "../utils/plugin.ts";
import { type ISqlStorageDomain, namespaceLogger, type PostgresDomainContext } from "./shared.ts";

const pluginStorageLog = namespaceLogger("pluginCustomStorage");

/**
 * PostgreSQL `PluginCustomStorage` implementation conforming to `ISqlStorage["pluginCustomStorage"]`.
 * `ISqlStorage["pluginCustomStorage"]` 계약을 구현하는 PostgreSQL `PluginCustomStorage` 클래스입니다.
 */

export class PluginCustomStorage implements ISqlStorageDomain<"pluginCustomStorage"> {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }


  /**
   * Total number of plugin custom storage keys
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
   * Keys only, ordered lexically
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
   * Missing keys return undefined
   */
  async get(key: string): Promise<PluginStorageValue> {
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
   * Set plugin custom storage value
   */
  async set(key: string, value: PluginStorageValue): Promise<void> {
    const startedAt = Date.now();
    pluginStorageLog.debug("pluginCustomStorage.set start", { key });
    await pluginUtils.setPluginCustomStorageValue(
      this.ctx.db,
      key,
      value,
      this.ctx.setCurrentRevision,
    );
    pluginStorageLog.debug("pluginCustomStorage.set done", {
      key,
      ms: Date.now() - startedAt,
    });
  }

  /**
   * Missing keys are a no-op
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
   * Clear all plugin custom storage entries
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
