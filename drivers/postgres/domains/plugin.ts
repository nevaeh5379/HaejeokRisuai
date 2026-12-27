import type {
  PluginMetadata,
  PluginRecordWithScript,
  PluginScript,
} from "../../../shared/protocol/domain/pluginTypes.ts";
import type {
  IPluginStorage,
  PluginLoadOptions,
} from "../../../shared/storage/src/sqlStorage.ts";
import { patchPluginArguments } from "../../common/pluginArguments.ts";
import { beginRevision, lockStorageRevision } from "../utils/revision.ts";
import { pluginExtensionData } from "../../common/sqlStorageCommon.ts";
import * as pluginUtils from "../utils/plugin.ts";
import { namespaceLogger, type PostgresDomainContext } from "./shared.ts";

const pluginLog = namespaceLogger("plugin");

/**
 * PostgreSQL `IPluginStorage` implementation.
 * PostgreSQL `IPluginStorage` 구현체다.
 */

export class PluginStorage implements IPluginStorage {
  private readonly ctx: PostgresDomainContext;

  constructor(ctx: PostgresDomainContext) {
    this.ctx = ctx;
  }


  readonly script = {
    /**
     * Loads a plugin script by ID.
     * ID로 플러그인 스크립트를 로드한다.
     */
    load: async (pluginId: string): Promise<PluginScript | null> => {
      const startedAt = Date.now();
      pluginLog.debug("plugin.script.load start", { pluginId });
      const script = await pluginUtils.loadPluginScript(this.ctx.db, pluginId);
      pluginLog.debug("plugin.script.load done", {
        pluginId,
        found: script !== null,
        scriptLength: script?.script.length ?? null,
        ms: Date.now() - startedAt,
      });
      return script;
    },

    /**
     * Upserts a plugin script.
     * 플러그인 스크립트를 업서트한다.
     */
    upsert: async (script: PluginScript): Promise<void> => {
      const startedAt = Date.now();
      pluginLog.debug("plugin.script.upsert start", {
        pluginId: script.pluginId,
        scriptLength: script.script.length,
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
     * Batch-upserts plugin scripts.
     * 플러그인 스크립트를 일괄 업서트한다.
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
   * Loads plugin metadata by ID.
   * ID로 플러그인 메타데이터를 로드한다.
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
   * Loads all plugins.
   * 모든 플러그인을 로드한다.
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
   * Loads all plugins together with their scripts in a single repeatable-read transaction.
   * 단일 REPEATABLE READ 트랜잭션 안에서 모든 플러그인과 스크립트를 함께 로드한다.
   *
   * @param options - Optional filter options (`enabledOnly`). 선택적 필터 옵션(`enabledOnly`).
   * @returns Ordered plugin metadata and script pairs. 정렬된 플러그인 메타데이터·스크립트 쌍 목록.
   */
  async loadAllWithScripts(
    options?: PluginLoadOptions,
  ): Promise<PluginRecordWithScript[]> {
    const startedAt = Date.now();
    pluginLog.debug("plugin.loadAllWithScripts start", {
      enabledOnly: options?.enabledOnly ?? null,
    });
    const plugins = await pluginUtils.loadAllPluginsWithScripts(
      this.ctx.db,
      options,
    );
    pluginLog.debug("plugin.loadAllWithScripts done", {
      count: plugins.length,
      ms: Date.now() - startedAt,
    });
    return plugins;
  }

  /**
   * Upserts plugin metadata.
   * 플러그인 메타데이터를 업서트한다.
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
   * Batch-upserts plugin metadata.
   * 플러그인 메타데이터를 일괄 업서트한다.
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
   * Deletes a plugin by ID.
   * ID로 플러그인을 삭제한다.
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
   * Batch-deletes plugins by ID.
   * ID로 플러그인을 일괄 삭제한다.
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

  async patchArguments(id: string, patch: PluginMetadata["realArg"]): Promise<void> {
    await this.ctx.db.transaction().execute((trx) =>
      patchPluginArguments(trx, id, patch, {
        lock: lockStorageRevision,
        load: pluginUtils.loadPlugin,
        save: async (tx, plugin) => {
          const rev = await beginRevision(tx, "plugin:arguments");
          await pluginUtils.replacePluginValueRows(tx, id, pluginExtensionData(plugin));
          this.ctx.setCurrentRevision(rev);
        },
      }),
    );
  }

  /**
   * Sets plugin enabled state.
   * 플러그인 활성화 상태를 설정한다.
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
   * Reorders plugins by the given ID sequence.
   * 지정한 ID 순서대로 플러그인을 재정렬한다.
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
