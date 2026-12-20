"use strict";

import { parseJsonObject } from "../../../../shared/protocol/jsonValue.ts";
import { objectProperty } from "../../../../shared/protocol/objectProperty.ts";

/** Runtime view of a storage-sync session carried into finalize/recovery. */
export interface FinalizeSessionView {
  id?: unknown;
  role?: unknown;
  direction?: unknown;
  status?: unknown;
  serverRevision?: unknown;
  peerRevision?: unknown;
  summary?: unknown;
}

/** One staged asset entry as produced by the staging plan serializer. */
export interface AssetPlanEntry {
  id: string;
  key: string;
  state: string;
  size: number;
  sha256: string;
}

/** Validated view of the staged asset plan. */
export interface AssetPlan {
  remainingBytes: number;
  assets: AssetPlanEntry[];
}

function parsePlanEntry(value: unknown): AssetPlanEntry | null {
  if (!value || typeof value !== "object") return null;
  const id = objectProperty(value, "id");
  const key = objectProperty(value, "key");
  const state = objectProperty(value, "state");
  const size = objectProperty(value, "size");
  const sha256 = objectProperty(value, "sha256");
  if (
    typeof id !== "string" ||
    typeof key !== "string" ||
    typeof state !== "string" ||
    typeof size !== "number" ||
    typeof sha256 !== "string"
  ) {
    return null;
  }
  return { id, key, state, size, sha256 };
}

/** Validates an untyped staging plan into a concrete `AssetPlan`. */
export function parseAssetPlan(value: unknown): AssetPlan | null {
  const parsed = parseJsonObject(value);
  if (!parsed) return null;
  const remainingBytes = objectProperty(parsed, "remainingBytes");
  const assets = objectProperty(parsed, "assets");
  if (typeof remainingBytes !== "number" || !Array.isArray(assets)) {
    return null;
  }
  const entries: AssetPlanEntry[] = [];
  for (const item of assets) {
    const entry = parsePlanEntry(item);
    if (!entry) return null;
    entries.push(entry);
  }
  return { remainingBytes, assets: entries };
}