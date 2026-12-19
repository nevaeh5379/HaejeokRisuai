import type {
  PluginMetadata,
  PluginScript,
} from "../../../shared/protocol/domain/pluginTypes.ts";
import type {
  IPluginStorage,
  PluginLoadOptions,
} from "../../../shared/storage/src/sqlStorage.ts";
import * as pluginUtils from "../utils/plugin.ts";
import { namespaceLogger, type PostgresDomainContext } from "./shared.ts";

const pluginLog = namespaceLogger("plugin");

/**
 * PostgreSQL `PluginStorage` implementation conforming to `IPluginStorage`.
 * `IPluginStorage` 계약을 구현하는 PostgreSQL `PluginStorage` 클래스입니다.
 */

export class PluginStorage implements IPluginStorage {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }


  readonly script = {
    /**
     * Load plugin script by ID
     */
    load: async (pluginId: string): Promise<PluginScript | null> => {
      const startedAt = Date.now();
      pluginLog.debug("plugin.script.load start", { pluginId });
      const script = await pluginUtils.loadPluginScript(this.ctx.db, pluginId);
      pluginLog.debug("plugin.script.load done", {
        pluginId,
        found: script !== null,
        scriptLength: script?.script?.length ?? null,
        ms: Date.now() - startedAt,
      });
      return script;
    },

    /**
     * Upsert plugin script
     */
    upsert: async (script: PluginScript): Promise<void> => {
      const startedAt = Date.now();
      pluginLog.debug("plugin.script.upsert start", {
        pluginId: script.pluginId,
        scriptLength: script.script?.length ?? 0,
      });
      await pluginUtils.upsertPluginScript(
        this.ctx.db,
        script,
        this.ctx.setCurrentRevision,
      );
      pluginLog.debug("plugin.script.upsert done", {
        pluginId: script.pluginId,
        ms: Date.now() - startedAt,
      });
    },

    /**
     * Batch upsert plugin scripts
     */
    upsertMany: async (scripts: readonly PluginScript[]): Promise<void> => {
      const startedAt = Date.now();
      pluginLog.debug("plugin.script.upsertMany start", {
        count: scripts.length,
      });
      await pluginUtils.upsertManyPluginScripts(
        this.ctx.db,
        scripts,
        this.ctx.setCurrentRevision,
      );
      pluginLog.debug("plugin.script.upsertMany done", {
        count: scripts.length,
        ms: Date.now() - startedAt,
      });
    },
  };

  /**
   * Load plugin metadata by ID
   */
  async load(pluginId: string): Promise<PluginMetadata | null> {
    const startedAt = Date.now();
    pluginLog.debug("plugin.load start", { pluginId });
    const plugin = await pluginUtils.loadPlugin(this.ctx.db, pluginId);
    pluginLog.debug("plugin.load done", {
      pluginId,
      found: plugin !== null,
      ms: Date.now() - startedAt,
    });
    return plugin;
  }

  /**
   * Load all plugins
   */
  async loadAll(options?: PluginLoadOptions): Promise<PluginMetadata[]> {
    const startedAt = Date.now();
    pluginLog.debug("plugin.loadAll start", {
      enabledOnly: options?.enabledOnly ?? null,
    });
    const plugins = await pluginUtils.loadAllPlugins(this.ctx.db, options);
    pluginLog.debug("plugin.loadAll done", {
      count: plugins.length,
      ms: Date.now() - startedAt,
    });
    return plugins;
  }

  /**
   * Upsert plugin metadata
   */
  async upsert(plugin: PluginMetadata): Promise<void> {
    const startedAt = Date.now();
    pluginLog.debug("plugin.upsert start", {
      id: plugin.id,
      position: plugin.position,
      enabled: plugin.enabled ?? null,
    });
    await pluginUtils.upsertPlugin(this.ctx.db, plugin, this.ctx.setCurrentRevision);
    pluginLog.debug("plugin.upsert done", {
      id: plugin.id,
      ms: Date.now() - startedAt,
    });
  }

  /**
   * Batch upsert plugin metadata
   */
  async upsertMany(plugins: readonly PluginMetadata[]): Promise<void> {
    const startedAt = Date.now();
    pluginLog.debug("plugin.upsertMany start", { count: plugins.length });
    await pluginUtils.upsertManyPlugins(
      this.ctx.db,
      plugins,
      this.ctx.setCurrentRevision,
    );
    pluginLog.debug("plugin.upsertMany done", {
      count: plugins.length,
      ms: Date.now() - startedAt,
    });
  }

  /**
   * Delete plugin by ID
   */
  async delete(pluginId: string): Promise<void> {
    const startedAt = Date.now();
    pluginLog.debug("plugin.delete start", { pluginId });
    await pluginUtils.deletePlugins(
      this.ctx.db,
      [pluginId],
      "plugin:delete",
      this.ctx.setCurrentRevision,
    );
    pluginLog.debug("plugin.delete done", {
      pluginId,
      ms: Date.now() - startedAt,
    });
  }

  /**
   * Batch delete plugins by ID
   */
  async deleteMany(pluginIds: readonly string[]): Promise<void> {
    const startedAt = Date.now();
    pluginLog.debug("plugin.deleteMany start", { count: pluginIds.length });
    await pluginUtils.deletePlugins(
      this.ctx.db,
      pluginIds,
      "plugin:deleteMany",
      this.ctx.setCurrentRevision,
    );
    pluginLog.debug("plugin.deleteMany done", {
      count: pluginIds.length,
      ms: Date.now() - startedAt,
    });
  }

  /**
   * Set plugin enabled state
   */
  async setEnabled(pluginId: string, enabled: boolean): Promise<void> {
    const startedAt = Date.now();
    pluginLog.debug("plugin.setEnabled start", { pluginId, enabled });
    await pluginUtils.setPluginEnabled(
      this.ctx.db,
      pluginId,
      enabled,
      this.ctx.setCurrentRevision,
    );
    pluginLog.debug("plugin.setEnabled done", {
      pluginId,
      enabled,
      ms: Date.now() - startedAt,
    });
  }

  /**
   * Reorder plugins by given ID sequence
   */
  async reorder(pluginIds: readonly string[]): Promise<void> {
    const startedAt = Date.now();
    pluginLog.debug("plugin.reorder start", { count: pluginIds.length });
    await pluginUtils.reorderPlugins(
      this.ctx.db,
      pluginIds,
      this.ctx.setCurrentRevision,
    );
    pluginLog.debug("plugin.reorder done", {
      count: pluginIds.length,
      ms: Date.now() - startedAt,
    });
  }

}
