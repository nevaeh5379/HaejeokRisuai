import type { AssetCatalogEntry } from "../../../../shared/storage/src/sqlStorage.ts";
import type { AssetEntry, AssetStorage, LegacyObject } from "../serverTypes.ts";
import { toServerError } from "../http/serverError.ts";
import type { AssetStorageManager } from "./assetStorage.ts";
import type { StorageRuntime } from "./storageRuntime.ts";

/** SQL-backed asset catalog operations used by asset and backup routes. 자산·백업 라우트가 사용하는 SQL 기반 자산 카탈로그 작업입니다. */
export interface AssetCatalogService {
  canUse(): boolean;
  resolveKeys(
    storage: AssetStorage,
    prefix?: string,
    forceResync?: boolean,
  ): Promise<{ keys: string[]; source: string }>;
  resyncFull(): Promise<{ count: number; source: string }>;
  getCatalogedDetails(): Promise<LegacyObject | null>;
  deriveDeleteKeys(keys: readonly string[]): string[];
  upsertEntries(
    entries: AssetEntry[],
    options?: { throwOnError?: boolean },
  ): Promise<void>;
  upsertKey(key: string, size?: number | null): Promise<void>;
  removeKeys(keys: readonly string[]): Promise<void>;
}

/**
 * Creates the asset catalog service around the active SQL and asset storage.
 * 활성 SQL 저장소와 자산 저장소를 중심으로 자산 카탈로그 서비스를 만듭니다.
 *
 * @param storageRuntime - Primary storage runtime. 기본 저장소 런타임입니다.
 * @param assetStorageManager - Active asset storage manager. 활성 자산 저장소
 *   관리자입니다.
 * @returns Asset catalog facade. 자산 카탈로그 파사드입니다.
 */
export function createAssetCatalogService(
  storageRuntime: StorageRuntime,
  assetStorageManager: AssetStorageManager,
): AssetCatalogService {
  const storage = () => storageRuntime.getStorage();

  function canUse(): boolean {
    return storage().isEnabled();
  }

  function getSourceId(): string | null {
    const active = assetStorageManager.getStorage();
    if (active.type !== "s3") return null;
    const config =
      assetStorageManager.s3Config || assetStorageManager.config || {};
    return JSON.stringify({
      type: "s3",
      endpoint: config.endpoint || "aws",
      bucket: config.bucket || "risuai-assets",
      scope: "full-bucket",
    });
  }

  async function listAllKeys(prefix: string): Promise<string[]> {
    const total = await storage().assetCatalog.count(prefix);
    const keys: string[] = [];
    const pageSize = 1000;
    for (let offset = 0; offset < total; offset += pageSize) {
      const page = await storage().assetCatalog.page(prefix, {
        offset,
        limit: pageSize,
      });
      for (const entry of page.entries) keys.push(entry.key);
      if (!page.hasMore) break;
    }
    return keys;
  }

  async function listAllEntries(): Promise<AssetCatalogEntry[]> {
    const total = await storage().assetCatalog.count();
    const entries: AssetCatalogEntry[] = [];
    const pageSize = 1000;
    for (let offset = 0; offset < total; offset += pageSize) {
      const page = await storage().assetCatalog.page("", {
        offset,
        limit: pageSize,
      });
      entries.push(...page.entries);
      if (!page.hasMore) break;
    }
    return entries;
  }

  async function resolveKeys(
    assetStorage: AssetStorage,
    prefix = "assets/",
    forceResync = false,
  ): Promise<{ keys: string[]; source: string }> {
    const sourceId = getSourceId();
    if (!sourceId || !canUse()) {
      return { keys: await assetStorage.list(prefix), source: "storage" };
    }

    try {
      const state = await storage().assetCatalog.state();
      if (!forceResync && state.initialized && state.sourceId === sourceId) {
        return { keys: await listAllKeys(prefix), source: "catalog" };
      }

      const fresh = await assetStorage.getAssetDetails();
      await storage().assetCatalog.replaceAll(
        fresh.assets.map((asset: AssetEntry) => ({
          key: asset.key,
          size: asset.size,
        })),
        sourceId,
      );
      return {
        keys: fresh.assets
          .map((asset: AssetEntry) => asset.key)
          .filter((key: string) => !prefix || key.startsWith(prefix)),
        source: "storage-sync",
      };
    } catch (error) {
      console.warn(
        "[asset-catalog] SQL catalog unavailable; falling back to storage listing:",
        toServerError(error).message,
      );
      return {
        keys: await assetStorage.list(prefix),
        source: "storage-fallback",
      };
    }
  }

  async function resyncFull(): Promise<{ count: number; source: string }> {
    const active = assetStorageManager.getStorage();
    if (active.type !== "s3" || !assetStorageManager.s3Storage) {
      throw new Error("S3 storage is not active");
    }
    const sourceId = getSourceId();
    if (!sourceId || !canUse()) {
      throw new Error("SQL asset catalog is unavailable");
    }
    const fresh = await active.getAssetDetails();
    const count = await storage().assetCatalog.replaceAll(
      fresh.assets.map((asset: AssetEntry) => ({
        key: asset.key,
        size: asset.size,
      })),
      sourceId,
    );
    return { count, source: "storage-sync" };
  }

  async function getCatalogedDetails(): Promise<LegacyObject | null> {
    if (!assetStorageManager.s3Storage) return null;
    const sourceId = getSourceId();
    if (!sourceId) return null;
    const config =
      assetStorageManager.s3Config || assetStorageManager.config || {};
    const state = await storage().assetCatalog.state();
    let assets: AssetEntry[] = [];
    if (state.initialized && state.sourceId === sourceId) {
      assets = (await listAllEntries()).map((entry) => ({
        key: entry.key,
        size: entry.size ?? 0,
        mtime: entry.updatedAt ?? 0,
      }));
    }
    return {
      storageType: "s3",
      bucketName: config.bucket || "",
      endpoint: config.endpoint || "AWS Standard",
      totalObjects: assets.length,
      totalSizeBytes: assets.reduce(
        (sum: number, asset: AssetEntry) => sum + (asset.size || 0),
        0,
      ),
      assets,
      listSource: "catalog",
      catalogEmpty: assets.length === 0,
    };
  }

  function deriveDeleteKeys(keys: readonly string[]): string[] {
    const result: string[] = [];
    for (const key of keys) {
      if (typeof key !== "string" || key.length === 0) continue;
      result.push(key);
      if (!key.startsWith("thumbnails/")) {
        result.push(`thumbnails/${key}_128x128.webp`);
      }
    }
    return result;
  }

  async function upsertEntries(
    entries: AssetEntry[],
    options: { throwOnError?: boolean } = {},
  ): Promise<void> {
    const assetEntries = (Array.isArray(entries) ? entries : []).filter(
      (entry) => typeof entry?.key === "string" && entry.key.length > 0,
    );
    if (assetEntries.length === 0 || !canUse()) return;
    try {
      await storage().assetCatalog.upsert(assetEntries);
    } catch (error) {
      console.warn(
        "[asset-catalog] Failed to record uploaded assets:",
        toServerError(error).message,
      );
      if (options.throwOnError) throw error;
    }
  }

  async function removeKeys(keys: readonly string[]): Promise<void> {
    const assetKeys = (Array.isArray(keys) ? keys : []).filter(
      (key): key is string => typeof key === "string" && key.length > 0,
    );
    if (assetKeys.length === 0 || !canUse()) return;
    try {
      await storage().assetCatalog.remove(assetKeys);
    } catch (error) {
      console.warn(
        "[asset-catalog] Failed to remove keys:",
        toServerError(error).message,
      );
    }
  }

  return {
    canUse,
    resolveKeys,
    resyncFull,
    getCatalogedDetails,
    deriveDeleteKeys,
    upsertEntries,
    upsertKey: async (key, size = null) => upsertEntries([{ key, size }]),
    removeKeys,
  };
}
