import { readActivePresetFields } from "src/ts/storage/sql/presetActions";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";

import { isLocalNetworkUrl } from "src/ts/network/localNetwork";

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
    (await readActivePresetFields([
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
