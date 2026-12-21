import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";

import { isLocalNetworkUrl } from "src/ts/network/localNetwork";

export async function readPresetFields<K extends keyof PresetFields>(
  keys: readonly [K, ...K[]],
  sqlOverride?: ISqlStorage,
): Promise<(Pick<PresetFields, K> & { id: string }) | null> {
  const sql = sqlOverride ?? (await getSqlStorage());
  const active = await sql.preset.active.get();
  if (active) {
    const fields = await active.get(...keys);
    return { ...fields, id: active.id };
  }
  const first = await sql.preset.list({ offset: 0, limit: 1 });
  if (first.length === 0) return null;
  const fields = await sql.preset.read(first[0].id, ...keys);
  return { ...fields, id: first[0].id };
}

export interface LocalNetworkRequestOptions {
  networkRoute?: "auto" | "local_network";
  requestTimeoutMs?: number;
}

export async function getLocalNetworkRequestOptions(
  url: string,
  db?: Pick<PresetFields, "localNetworkMode" | "localNetworkTimeoutSec">,
  useStreaming = false,
): Promise<LocalNetworkRequestOptions> {
  const config =
    db ??
    (await readPresetFields([
      "localNetworkMode",
      "localNetworkTimeoutSec",
    ]));
  if (!config?.localNetworkMode || !isLocalNetworkUrl(url)) return {};

  const timeoutSec =
    Number.isFinite(config.localNetworkTimeoutSec) &&
    config.localNetworkTimeoutSec > 0
      ? config.localNetworkTimeoutSec
      : 600;

  return {
    networkRoute: "local_network",
    requestTimeoutMs: useStreaming
      ? Math.max(1, Math.floor(timeoutSec * 1000))
      : undefined,
  };
}
