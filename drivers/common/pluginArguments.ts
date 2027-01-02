import type { Kysely, Transaction } from "kysely";
import { z } from "zod";
import type { PluginMetadata } from "../../shared/protocol/domain/pluginTypes.ts";
import type { PluginExtension } from "./domainSchemas.ts";

const argumentPatch = z.record(z.string(), z.union([z.number(), z.string()]));

interface PluginArgumentOperations<DB> {
  lockStorageRevision(trx: Transaction<DB>): Promise<number>;
  beginRevision(trx: Transaction<DB>, action: string): Promise<number>;
  loadPlugin(trx: Transaction<DB>, id: string): Promise<PluginMetadata | null>;
  pluginExtensionData(plugin: PluginMetadata): PluginExtension;
  replacePluginValueRows(
    trx: Transaction<DB>,
    id: string,
    data: PluginExtension,
  ): Promise<void>;
}

/**
 * Merges only arguments still declared by the plugin under the storage revision lock.
 * 저장소 리비전 잠금 안에서 플러그인이 여전히 선언하는 인자만 병합함.
 */
export function createPluginArgumentPatcher<DB>(operations: PluginArgumentOperations<DB>) {
  return async (
    ctx: { db: Kysely<DB>; setCurrentRevision: (revision: number) => void },
    id: string,
    patch: PluginMetadata["realArg"],
  ): Promise<void> => {
    const values = argumentPatch.parse(patch);
    const revision = await ctx.db.transaction().execute(async (trx) => {
      await operations.lockStorageRevision(trx);
      const plugin = await operations.loadPlugin(trx, id);
      if (!plugin) return;
      const changes = Object.entries(values).filter(([key]) => Object.hasOwn(plugin.arguments, key));
      if (!changes.length) return;
      plugin.realArg = { ...plugin.realArg, ...Object.fromEntries(changes) };
      const rev = await operations.beginRevision(trx, "plugin:arguments");
      await operations.replacePluginValueRows(trx, id, operations.pluginExtensionData(plugin));
      return rev;
    });
    if (revision !== undefined) ctx.setCurrentRevision(revision);
  };
}
