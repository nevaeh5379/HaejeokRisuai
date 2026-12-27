import type { PluginMetadata } from "../../shared/protocol/domain/pluginTypes.ts";
import { z } from "zod";

const argumentPatch = z.record(z.string(), z.union([z.number(), z.string()]));

/**
 * Merges only arguments still declared by the plugin under the storage revision lock.
 * 저장소 리비전 잠금 안에서 플러그인이 여전히 선언하는 인자만 병합함.
 */
export async function patchPluginArguments<Trx>(
  trx: Trx,
  id: string,
  patch: PluginMetadata["realArg"],
  operations: {
    lock: (trx: Trx) => Promise<number>;
    load: (trx: Trx, id: string) => Promise<PluginMetadata | null>;
    save: (trx: Trx, plugin: PluginMetadata) => Promise<void>;
  },
) {
  const { lock, load, save } = operations;
  const values = argumentPatch.parse(patch);
  await lock(trx);
  const plugin = await load(trx, id);
  if (!plugin) return;
  const changes = Object.entries(values).filter(([key]) => Object.hasOwn(plugin.arguments, key));
  if (!changes.length) return;
  plugin.realArg = { ...plugin.realArg, ...Object.fromEntries(changes) };
  await save(trx, plugin);
}
