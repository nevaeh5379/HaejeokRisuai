import type { AssetCatalogEntry } from "../../../../shared/storage/src/sqlStorage.ts";
import type { AssetEntry, AssetStorage, LegacyObject } from "../serverTypes.ts";
import { parseJsonObject } from "../../../../shared/protocol/jsonValue.ts";
import { objectProperty } from "../../../../shared/protocol/objectProperty.ts";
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

/** Shared runtime dependencies of every catalog operation. 모든 카탈로그 작업이 공유하는 런타임 의존성입니다. */
interface AssetCatalogDeps {
  storageRuntime: StorageRuntime;
  assetStorageManager: AssetStorageManager;
}

/** Minimal typed view of one asset storage config object. 하나의 자산 저장소 설정 객체의 최소 타입 뷰입니다. */
interface AssetConfigView {
  endpoint?: string;
  bucket?: string;
}

/**
 * Reads the runtime `type` tag of one untyped storage handle.
 * 타입 없는 하나의 저장소 핸들의 런타임 `type` 태그를 읽습니다.
 */
function readManagedStorageType(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const type = objectProperty(value, "type");
  return typeof type === "string" ? type : "";
}

/**
 * Views one untyped asset config object as endpoint/bucket strings.
 * 타입 없는 하나의 자산 설정 객체를 endpoint/bucket 문자열 뷰로 봅니다.
 */
function viewAssetConfig(value: unknown): AssetConfigView {
  const parsed = parseJsonObject(value);
  if (!parsed) return {};
  const endpoint = objectProperty(parsed, "endpoint");
  const bucket = objectProperty(parsed, "bucket");
  return {
    ...(typeof endpoint === "string" ? { endpoint } : {}),
    ...(typeof bucket === "string" ? { bucket } : {}),
  };
}

/**
 * Resolves the legacy `s3Config || config || {}` selection chain.
 * 레거시 `s3Config || config || {}` 선택 체인을 해석합니다.
 */
function readManagedAssetConfig(
  manager: AssetStorageManager,
): AssetConfigView {
  return viewAssetConfig(manager.s3Config || manager.config || {});
}

/**
 * Views one untyped asset entry, keeping only its key and size.
 * 타입 없는 하나의 자산 엔트리를 보고 키와 크기만 유지합니다.
 */
function viewAssetEntry(value: unknown): AssetEntry | null {
  const parsed = parseJsonObject(value);
  if (!parsed) return null;
  const key = objectProperty(parsed, "key");
  if (typeof key !== "string") return null;
  const size = objectProperty(parsed, "size");
  return {
    key,
    ...(typeof size === "number" || size === null ? { size } : {}),
  };
}

/**
 * Calls `getAssetDetails` on one untyped handle and parses its asset list.
 * 타입 없는 하나의 핸들에서 `getAssetDetails`를 호출하고 자산 목록을 파싱합니다.
 */
async function readManagedAssetDetails(
  value: unknown,
): Promise<AssetEntry[]> {
  if (!value || typeof value !== "object") {
    throw new Error("Managed asset storage is unavailable");
  }
  const fn = objectProperty(value, "getAssetDetails");
  if (typeof fn !== "function") {
    throw new Error("Managed asset storage lacks getAssetDetails");
  }
  const result: unknown = await Promise.resolve(
    Reflect.apply(fn, value, []),
  );
  const assets = objectProperty(result ?? {}, "assets");
  if (!Array.isArray(assets)) return [];
  const entries: AssetEntry[] = [];
  for (const item of assets) {
    const entry = viewAssetEntry(item);
    if (entry !== null) entries.push(entry);
  }
  return entries;
}

/** Reports whether the SQL storage is usable. SQL 저장소를 사용할 수 있는지 보고합니다. */
function canUseStorage(deps: AssetCatalogDeps): boolean {
  return deps.storageRuntime.getStorage().isEnabled();
}

/**
 * Derives the catalog source identity of the active S3 asset storage.
 * 활성 S3 자산 저장소의 카탈로그 소스 식별자를 도출합니다.
 */
function getSourceId(deps: AssetCatalogDeps): string | null {
  const activeType = readManagedStorageType(
    deps.assetStorageManager.getStorage(),
  );
  if (activeType !== "s3") return null;
  const config = readManagedAssetConfig(deps.assetStorageManager);
  return JSON.stringify({
    type: "s3",
    endpoint: config.endpoint || "aws",
    bucket: config.bucket || "risuai-assets",
    scope: "full-bucket",
  });
}

async function listAllKeys(
  deps: AssetCatalogDeps,
  prefix: string,
): Promise<string[]> {
  const total = await deps.storageRuntime.getStorage().assetCatalog.count(prefix);
  const keys: string[] = [];
  const pageSize = 1000;
  for (let offset = 0; offset < total; offset += pageSize) {
    const page = await deps.storageRuntime
      .getStorage()
      .assetCatalog.page(prefix, {
        offset,
        limit: pageSize,
      });
    for (const entry of page.entries) keys.push(entry.key);
    if (!page.hasMore) break;
  }
  return keys;
}

async function listAllEntries(deps: AssetCatalogDeps): Promise<AssetCatalogEntry[]> {
  const total = await deps.storageRuntime.getStorage().assetCatalog.count();
  const entries: AssetCatalogEntry[] = [];
  const pageSize = 1000;
  for (let offset = 0; offset < total; offset += pageSize) {
    const page = await deps.storageRuntime
      .getStorage()
      .assetCatalog.page("", {
        offset,
        limit: pageSize,
      });
    entries.push(...page.entries);
    if (!page.hasMore) break;
  }
  return entries;
}

/**
 * Resolves the asset keys of one prefix, preferring the SQL catalog.
 * 하나의 접두사 자산 키를 해석하며, SQL 카탈로그를 우선합니다.
 */
async function resolveKeys(
  deps: AssetCatalogDeps,
  assetStorage: AssetStorage,
  prefix = "assets/",
  forceResync = false,
): Promise<{ keys: string[]; source: string }> {
  const sourceId = getSourceId(deps);
  if (!sourceId || !canUseStorage(deps)) {
    return { keys: await assetStorage.list(prefix), source: "storage" };
  }

  try {
    const assetCatalog = deps.storageRuntime.getStorage().assetCatalog;
    const state = await assetCatalog.state();
    if (!forceResync && state.initialized && state.sourceId === sourceId) {
      return { keys: await listAllKeys(deps, prefix), source: "catalog" };
    }

    const fresh = await assetStorage.getAssetDetails();
    await assetCatalog.replaceAll(
      fresh.assets.map((asset) => ({
        key: asset.key,
        size: asset.size,
      })),
      sourceId,
    );
    return {
      keys: fresh.assets
        .map((asset) => asset.key)
        .filter((key) => !prefix || key.startsWith(prefix)),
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

/**
 * Replaces the whole catalog from the active S3 asset storage.
 * 활성 S3 자산 저장소에서 카탈로그 전체를 교체합니다.
 */
async function resyncFull(
  deps: AssetCatalogDeps,
): Promise<{ count: number; source: string }> {
  const active: unknown = deps.assetStorageManager.getStorage();
  if (
    readManagedStorageType(active) !== "s3" ||
    !deps.assetStorageManager.s3Storage
  ) {
    throw new Error("S3 storage is not active");
  }
  const sourceId = getSourceId(deps);
  if (!sourceId || !canUseStorage(deps)) {
    throw new Error("SQL asset catalog is unavailable");
  }
  const fresh = await readManagedAssetDetails(active);
  const count = await deps.storageRuntime
    .getStorage()
    .assetCatalog.replaceAll(
      fresh.map((asset) => ({
        key: asset.key,
        size: asset.size,
      })),
      sourceId,
    );
  return { count, source: "storage-sync" };
}

/**
 * Builds the catalog-backed asset details listing.
 * 카탈로그 기반 자산 상세 목록을 만듭니다.
 */
async function getCatalogedDetails(
  deps: AssetCatalogDeps,
): Promise<LegacyObject | null> {
  if (!deps.assetStorageManager.s3Storage) return null;
  const sourceId = getSourceId(deps);
  if (!sourceId) return null;
  const config = readManagedAssetConfig(deps.assetStorageManager);
  const assetCatalog = deps.storageRuntime.getStorage().assetCatalog;
  const state = await assetCatalog.state();
  let assets: AssetEntry[] = [];
  if (state.initialized && state.sourceId === sourceId) {
    assets = (await listAllEntries(deps)).map((entry) => ({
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

/**
 * Records uploaded assets in the catalog, warning instead of throwing by default.
 * 업로드된 자산을 카탈로그에 기록하며, 기본적으로는 던지지 않고 경고합니다.
 */
async function upsertEntries(
  deps: AssetCatalogDeps,
  entries: AssetEntry[],
  options: { throwOnError?: boolean } = {},
): Promise<void> {
  const assetEntries = (Array.isArray(entries) ? entries : []).filter(
    (entry) => typeof entry.key === "string" && entry.key.length > 0,
  );
  if (assetEntries.length === 0 || !canUseStorage(deps)) return;
  try {
    await deps.storageRuntime.getStorage().assetCatalog.upsert(assetEntries);
  } catch (error) {
    console.warn(
      "[asset-catalog] Failed to record uploaded assets:",
      toServerError(error).message,
    );
    if (options.throwOnError) throw error;
  }
}

async function removeKeys(
  deps: AssetCatalogDeps,
  keys: readonly string[],
): Promise<void> {
  const sourceKeys: readonly string[] = Array.isArray(keys) ? keys : [];
  const assetKeys = sourceKeys.filter((key) => key.length > 0);
  if (assetKeys.length === 0 || !canUseStorage(deps)) return;
  try {
    await deps.storageRuntime.getStorage().assetCatalog.remove(assetKeys);
  } catch (error) {
    console.warn(
      "[asset-catalog] Failed to remove keys:",
      toServerError(error).message,
    );
  }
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
  const deps: AssetCatalogDeps = { storageRuntime, assetStorageManager };
  return {
    canUse: () => canUseStorage(deps),
    resolveKeys: (assetStorage, prefix, forceResync) =>
      resolveKeys(deps, assetStorage, prefix, forceResync),
    resyncFull: () => resyncFull(deps),
    getCatalogedDetails: () => getCatalogedDetails(deps),
    deriveDeleteKeys,
    upsertEntries: (entries, options) => upsertEntries(deps, entries, options),
    upsertKey: async (key, size = null) =>
      upsertEntries(deps, [{ key, size }]),
    removeKeys: (keys) => removeKeys(deps, keys),
  };
}