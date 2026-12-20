"use strict";

import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import type { JsonObject, JsonValue } from "../../../../shared/protocol/json.ts";
import { parseJsonObject } from "../../../../shared/protocol/jsonValue.ts";
import { objectProperty } from "../../../../shared/protocol/objectProperty.ts";
import { writeJsonAtomic } from "./storageSyncPersistence.ts";
import { STORAGE_SYNC_MAX_CONCURRENCY } from "./storageSync.ts";
import type {
  AssetWriteStreamHandle,
  OpenedAssetBody,
} from "./storageSyncRecovery.ts";
import {
  hasErrorCode,
  requireChunkBuffer,
  requireChunkOffset,
  requireSessionId,
  statFileIfExists,
  writeFileChunk,
} from "./storageSyncShared.ts";

const MAX_SYNC_ASSETS = 100000;
const MAX_SYNC_ASSET_KEY_BYTES = 16 * 1024;
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const ASSET_ID_PATTERN = /^[0-9a-f]{64}$/;
const EMPTY_SHA256 = crypto.createHash("sha256").digest("hex");

/** Failure raised while validating or staging storage-sync assets.
 * 저장소 동기화 에셋을 검증하거나 스테이징하는 중 발생하는 실패입니다.
 */
class StorageSyncAssetError extends Error {
  readonly code: string;

  /** Creates an asset staging error with an optional error code.
   * 선택적 오류 코드를 가진 에셋 스테이징 오류를 만듭니다.
   */
  constructor(message?: string, code: string = "invalid_asset_manifest") {
    super(message);
    this.name = "StorageSyncAssetError";
    this.code = code;
  }
}

/** Builds a storage-sync asset error with the given code.
 * 지정된 코드로 저장소 동기화 에셋 오류를 만듭니다.
 */
function makeAssetError(
  message: string,
  code: string = "invalid_asset_manifest",
): StorageSyncAssetError {
  return new StorageSyncAssetError(message, code);
}

/** Converts an asset key into its hex representation.
 * 에셋 키를 16진수 표현으로 변환합니다.
 */
function keyToHex(key: string): string {
  return Buffer.from(key, "utf8").toString("hex");
}

/** Computes the SHA-256 asset id for an asset key.
 * 에셋 키에 대한 SHA-256 에셋 id를 계산합니다.
 */
function assetIdForKey(key: string): string {
  return crypto.createHash("sha256").update(key, "utf8").digest("hex");
}

/** Validates an asset id and returns it when it is well formed.
 * 에셋 id를 검증하고 형태가 올바르면 그대로 반환합니다.
 */
function validateAssetId(assetId: unknown): string {
  if (typeof assetId !== "string" || !ASSET_ID_PATTERN.test(assetId)) {
    throw new StorageSyncAssetError("Invalid storage sync asset id");
  }

  return assetId;
}

/** Hashes a buffer, byte array, or readable stream with SHA-256.
 * 버퍼, 바이트 배열, 또는 읽기 가능한 스트림을 SHA-256으로 해시합니다.
 */
async function hashReadable(
  source: Buffer | Uint8Array | Readable,
): Promise<string> {
  const hash = crypto.createHash("sha256");
  if (Buffer.isBuffer(source) || source instanceof Uint8Array) {
    hash.update(source);
    return hash.digest("hex");
  }
  const chunks: AsyncIterable<Uint8Array> = source;
  for await (const chunk of chunks) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

/** Reads an asset read function from an unknown active-storage value.
 * 알 수 없는 활성 저장소 값에서 에셋 읽기 함수를 읽습니다.
 */
function readActiveAssetFunction(
  storage: object,
  key: "read" | "openReadStream",
): ((key: string) => Promise<OpenedAssetBody | null | undefined>) | null {
  const fn = objectProperty(storage, key);
  if (typeof fn !== "function") return null;
  return (assetKey: string) =>
    Promise.resolve(Reflect.apply(fn, undefined, [assetKey]));
}

/** Reads the createWriteStream function from an unknown active-storage value.
 * 알 수 없는 활성 저장소 값에서 createWriteStream 함수를 읽습니다.
 */
function createWriteStreamFunction(
  storage: object,
): ((
  hexPath: string,
  options: { generateThumbnail: boolean },
) => Promise<AssetWriteStreamHandle>) | null {
  const fn = objectProperty(storage, "createWriteStream");
  if (typeof fn !== "function") return null;
  return (hexPath: string, options: { generateThumbnail: boolean }) =>
    Promise.resolve(Reflect.apply(fn, undefined, [hexPath, options]));
}

/** Raw manifest entry before staging state is attached.
 * 스테이징 상태가 붙기 이전의 원본 매니페스트 엔트리입니다.
 */
interface ManifestAsset {
  id: string;
  key: string;
  size: number;
  sha256: string;
}

/** Staged asset entry including its upload progress state.
 * 업로드 진행 상태를 포함한 스테이징된 에셋 엔트리입니다.
 */
interface StagedAsset extends ManifestAsset {
  offset: number;
  state: string;
  uploading?: boolean;
}

/** Serialized asset plan returned to API consumers.
 * API 소비자에게 반환되는 직렬화된 에셋 플랜입니다.
 */
interface SerializedAssetPlan {
  status: string;
  assets: StagedAsset[];
  skippedCount: number;
  missingCount: number;
  totalBytes: number;
  remainingBytes: number;
}

/** Mutable view of the storage-sync session mutated by asset staging.
 * 에셋 스테이징이 변경하는 저장소 동기화 세션의 가변 뷰입니다.
 */
interface AssetStagingSession {
  id?: unknown;
  role?: unknown;
  status?: unknown;
  assets?: unknown;
  activeUploads?: unknown;
}

/** Parses and validates one raw manifest entry.
 * 하나의 원본 매니페스트 엔트리를 구문 분석하고 검증합니다.
 */
function parseManifestAsset(value: unknown): ManifestAsset | null {
  const parsed = parseJsonObject(value);
  if (!parsed) return null;
  const id = objectProperty(parsed, "id");
  const key = objectProperty(parsed, "key");
  const size = Number(objectProperty(parsed, "size"));
  const sha256Value = objectProperty(parsed, "sha256");
  const sha256 =
    typeof sha256Value === "string" ? sha256Value.toLowerCase() : "";
  if (
    typeof id !== "string" ||
    typeof key !== "string" ||
    key.length === 0 ||
    Buffer.byteLength(key, "utf8") > MAX_SYNC_ASSET_KEY_BYTES ||
    !Number.isSafeInteger(size) ||
    size < 0 ||
    !ASSET_ID_PATTERN.test(sha256)
  ) {
    return null;
  }
  return { id: assetIdForKey(key), key, size, sha256 };
}

/** Validates a raw asset manifest and computes asset ids and total size.
 * 원본 에셋 매니페스트를 검증하고 에셋 id와 전체 크기를 계산합니다.
 */
function normalizeManifest(assets: unknown): ManifestAsset[] {
  if (!Array.isArray(assets) || assets.length > MAX_SYNC_ASSETS) {
    throw new StorageSyncAssetError(
      "Storage sync asset manifest is invalid or too large",
    );
  }

  const seenKeys = new Set<string>();
  const normalized: ManifestAsset[] = [];
  let totalSize = 0;
  for (const entry of assets) {
    const asset = parseManifestAsset(entry);
    if (!asset) {
      throw new StorageSyncAssetError(
        "Storage sync asset manifest contains an invalid entry",
      );
    }
    if (seenKeys.has(asset.key)) {
      throw new StorageSyncAssetError(
        `Duplicate storage sync asset key: ${asset.key}`,
      );
    }
    seenKeys.add(asset.key);
    normalized.push(asset);
    totalSize += asset.size;
  }
  if (!Number.isSafeInteger(totalSize)) {
    throw new StorageSyncAssetError(
      "Storage sync asset manifest total size is too large",
    );
  }

  return normalized;
}

/** Parses the staged progress fields of an asset entry.
 * 에셋 엔트리의 스테이징 진행 필드를 구문 분석합니다.
 */
function parseStagedProgress(
  parsed: JsonObject,
): { offset: number; state: string } | null {
  const offset = objectProperty(parsed, "offset");
  const state = objectProperty(parsed, "state");
  if (
    typeof offset !== "number" ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    typeof state !== "string"
  ) {
    return null;
  }
  return { offset, state };
}

/** Parses one staged asset entry with its upload state.
 * 업로드 상태와 함께 하나의 스테이징된 에셋 엔트리를 구문 분석합니다.
 */
function parseStagedAsset(value: unknown): StagedAsset | null {
  const parsed = parseJsonObject(value);
  if (!parsed) return null;
  const id = objectProperty(parsed, "id");
  const key = objectProperty(parsed, "key");
  const size = objectProperty(parsed, "size");
  const sha256 = objectProperty(parsed, "sha256");
  const uploading = objectProperty(parsed, "uploading");
  const progress = parseStagedProgress(parsed);
  if (
    typeof id !== "string" ||
    typeof key !== "string" ||
    typeof size !== "number" ||
    typeof sha256 !== "string" ||
    !progress
  ) {
    return null;
  }
  return {
    id,
    key,
    size,
    sha256,
    offset: progress.offset,
    state: progress.state,
    ...(typeof uploading === "boolean" ? { uploading } : {}),
  };
}

/** Parses the session asset map into staged asset entries.
 * 세션 에셋 맵을 스테이징된 에셋 엔트리로 구문 분석합니다.
 */
function parseAssetMap(value: unknown): Record<string, StagedAsset> | null {
  const parsed = parseJsonObject(value);
  if (!parsed) return null;
  const assets: Record<string, StagedAsset> = {};
  for (const [key, entry] of Object.entries(parsed)) {
    const asset = parseStagedAsset(entry);
    if (!asset) return null;
    assets[key] = asset;
  }
  return assets;
}

/** Looks up one staged asset entry by id.
 * id로 하나의 스테이징된 에셋 엔트리를 조회합니다.
 */
function findStagedAsset(
  assets: Record<string, StagedAsset>,
  id: string,
): StagedAsset | null {
  return Object.hasOwn(assets, id) ? assets[id] : null;
}

/** Serializes the session asset map into the API-facing plan shape.
 * 세션 에셋 맵을 API용 플랜 형태로 직렬화합니다.
 */
function serializeAssetPlan(
  session: AssetStagingSession,
): SerializedAssetPlan {
  const assets = parseAssetMap(session.assets);
  if (!assets) {
    throw new StorageSyncAssetError(
      "Storage sync asset manifest has not been planned",
    );
  }
  const entries = Object.values(assets);
  let skippedCount = 0;
  let missingCount = 0;
  let totalBytes = 0;
  let remainingBytes = 0;
  for (const asset of entries) {
    if (asset.state === "skipped") {
      skippedCount += 1;
    } else {
      missingCount += 1;
    }
    totalBytes += asset.size;
    remainingBytes += Math.max(0, asset.size - asset.offset);
  }

  return {
    status: entries.every(
      (asset) => asset.state === "skipped" || asset.state === "ready",
    )
      ? "assets-ready"
      : "receiving-assets",
    assets: entries,
    skippedCount,
    missingCount,
    totalBytes,
    remainingBytes,
  };
}

/** Updates the session asset status from the current asset map.
 * 현재 에셋 맵으로부터 세션 에셋 상태를 갱신합니다.
 */
function syncAssetsStatus(session: AssetStagingSession): void {
  const assets = parseAssetMap(session.assets) ?? {};
  session.status = Object.values(assets).every(
    (asset) => asset.state === "skipped" || asset.state === "ready",
  )
    ? "assets-ready"
    : "receiving-assets";
}

/** Validates the session role and resolves the asset being uploaded.
 * 세션 역할을 검증하고 업로드 중인 에셋을 확인합니다.
 */
function requireChunkTarget(
  session: AssetStagingSession,
  assetId: unknown,
): StagedAsset {
  const validatedAssetId = validateAssetId(assetId);
  const assets =
    session.role === "target" ? parseAssetMap(session.assets) : null;
  const asset = assets ? findStagedAsset(assets, validatedAssetId) : null;
  if (!asset) {
    throw new StorageSyncAssetError(
      "Storage sync asset is not part of this session",
    );
  }
  return asset;
}

/** Opens an active asset for hashing, preferring the streaming read path.
 * 해시를 위해 활성 에셋을 열며 스트리밍 읽기 경로를 우선합니다.
 */
async function openActiveAsset(
  storage: unknown,
  key: string,
): Promise<OpenedAssetBody | null> {
  if (storage && typeof storage === "object") {
    const openReadStream = readActiveAssetFunction(storage, "openReadStream");
    if (openReadStream) return (await openReadStream(key)) ?? null;
    const read = readActiveAssetFunction(storage, "read");
    if (read) return (await read(key)) ?? null;
  }
  throw new StorageSyncAssetError(
    "Active asset storage cannot read staged assets",
    "asset_read_unsupported",
  );
}

/** Reads the declared byte-length hint from an opened asset body.
 * 열린 에셋 본문에서 선언된 바이트 길이 힌트를 읽습니다.
 */
function readLengthHint(view: OpenedAssetBody): unknown {
  const contentLength = view.contentLength;
  if (contentLength !== undefined && contentLength !== null) {
    return contentLength;
  }
  return view.buffer instanceof Uint8Array ? view.buffer.length : undefined;
}

/** Hashes an active asset when its declared size matches the staged entry.
 * 선언된 크기가 스테이징된 엔트리와 일치할 때 활성 에셋을 해시합니다.
 */
async function hashActiveAsset(
  storage: unknown,
  asset: ManifestAsset,
): Promise<string | null> {
  const opened = await openActiveAsset(storage, keyToHex(asset.key));
  if (!opened || !opened.exists) return null;
  const contentLength = Number(readLengthHint(opened));
  if (Number.isSafeInteger(contentLength) && contentLength !== asset.size) {
    return null;
  }
  const source = opened.stream ?? opened.buffer;
  if (!source) return null;
  return await hashReadable(source);
}

/** Creates a worker that classifies manifest assets against active hashes.
 * 활성 해시와 대조하여 매니페스트 에셋을 분류하는 워커를 만듭니다.
 */
function createPlanWorker(
  manifest: readonly ManifestAsset[],
  planned: Map<string, StagedAsset>,
  activeStorage: unknown,
): () => Promise<void> {
  let cursor = 0;
  return async () => {
    while (cursor < manifest.length) {
      const asset = manifest[cursor];
      cursor += 1;
      const existingHash = await hashActiveAsset(activeStorage, asset);
      const skipped = existingHash === asset.sha256;
      planned.set(asset.id, {
        ...asset,
        offset: skipped ? asset.size : 0,
        state: skipped ? "skipped" : "pending",
      });
    }
  };
}

/** Indexes persisted raw entries by their asset id.
 * 영속화된 원본 엔트리를 에셋 id로 인덱싱합니다.
 */
function savedAssetsById(
  entries: readonly JsonValue[],
): Map<string, JsonObject> {
  const saved = new Map<string, JsonObject>();
  for (const entry of entries) {
    const parsed = parseJsonObject(entry);
    const id = parsed ? objectProperty(parsed, "id") : null;
    if (parsed && typeof id === "string") saved.set(id, parsed);
  }
  return saved;
}

/** On-disk staging store for storage-sync assets.
 * 저장소 동기화 에셋용 디스크 스테이징 저장소입니다.
 */
class StorageSyncStagingStore {
  private readonly rootPath: string;

  /** Creates a staging store rooted at the given directory.
   * 지정된 디렉터리를 루트로 하는 스테이징 저장소를 만듭니다.
   */
  constructor(rootPath: string) {
    this.rootPath = path.resolve(rootPath);
  }

  /** Resolves and validates the on-disk directory for a session.
   * 세션의 디스크 디렉터리를 해석하고 검증합니다.
   */
  sessionDirectory(sessionId: string): string {
    if (!SESSION_ID_PATTERN.test(sessionId)) {
      throw new StorageSyncAssetError("Invalid storage sync session id");
    }

    return path.join(this.rootPath, sessionId);
  }

  /** Resolves the partial-file path for one staged asset.
   * 하나의 스테이징된 에셋에 대한 부분 파일 경로를 해석합니다.
   */
  assetPath(sessionId: string, assetId: unknown): string {
    const validatedAssetId = validateAssetId(assetId);
    return path.join(
      this.sessionDirectory(sessionId),
      "assets",
      `${validatedAssetId}.part`,
    );
  }

  /** Resolves the asset plan file path for a session.
   * 세션의 에셋 플랜 파일 경로를 해석합니다.
   */
  planPath(sessionId: string): string {
    return path.join(this.sessionDirectory(sessionId), "assets-plan.json");
  }

  /** Persists the asset plan file for a session.
   * 세션의 에셋 플랜 파일을 영속화합니다.
   */
  persistPlan(session: AssetStagingSession): void {
    const assets = parseAssetMap(session.assets);
    if (!assets) {
      throw new StorageSyncAssetError(
        "Storage sync asset manifest has not been planned",
      );
    }
    const entries = Object.values(assets).map((asset) => ({
      id: asset.id,
      key: asset.key,
      size: asset.size,
      sha256: asset.sha256,
      offset: asset.offset,
      state: asset.state,
    }));
    writeJsonAtomic(this.planPath(requireSessionId(session)), {
      version: 1,
      assets: entries,
    });
  }

  /** Plans asset staging for a target session from a raw manifest.
   * 원본 매니페스트로부터 대상 세션의 에셋 스테이징을 계획합니다.
   */
  async planAssets(
    session: AssetStagingSession,
    assets: unknown,
    activeStorage?: unknown,
  ): Promise<SerializedAssetPlan> {
    if (session.role !== "target") {
      throw new StorageSyncAssetError(
        "Only target sync sessions accept asset manifests",
      );
    }

    if (session.assets) return serializeAssetPlan(session);
    const manifest = normalizeManifest(assets);
    const sessionId = requireSessionId(session);
    const planned = new Map<string, StagedAsset>();
    session.status = "planning-assets";
    try {
      await fs.promises.mkdir(
        path.join(this.sessionDirectory(sessionId), "assets"),
        { recursive: true },
      );
      const worker = createPlanWorker(manifest, planned, activeStorage);
      await Promise.all(
        Array.from(
          {
            length: Math.min(
              STORAGE_SYNC_MAX_CONCURRENCY,
              Math.max(1, manifest.length),
            ),
          },
          worker,
        ),
      );
      await this.finalizeEmptyAssets(sessionId, planned);
      session.assets = Object.fromEntries(planned);
      session.activeUploads = 0;
      syncAssetsStatus(session);
      this.persistPlan(session);
      return serializeAssetPlan(session);
    } catch (error) {
      session.status = "created";
      delete session.assets;
      delete session.activeUploads;
      await this.cleanupAssets(sessionId);
      throw error;
    }
  }

  /** Writes empty staged assets and marks their checksum-verified state ready.
   * 빈 스테이징 에셋을 쓰고 체크섬이 검증된 상태를 준비 완료로 표시합니다.
   */
  private async finalizeEmptyAssets(
    sessionId: string,
    planned: Map<string, StagedAsset>,
  ): Promise<void> {
    for (const asset of planned.values()) {
      if (asset.state !== "pending" || asset.size !== 0) continue;
      if (asset.sha256 !== EMPTY_SHA256) {
        throw new StorageSyncAssetError(
          `Empty asset checksum mismatch: ${asset.key}`,
          "asset_checksum_mismatch",
        );
      }
      await fs.promises.writeFile(
        this.assetPath(sessionId, asset.id),
        Buffer.alloc(0),
      );
      asset.state = "ready";
    }
  }

  /** Appends one asset chunk to the staged file and updates asset state.
   * 스테이징된 파일에 에셋 청크를 추가하고 에셋 상태를 갱신합니다.
   */
  async writeAssetChunk(
    session: AssetStagingSession,
    assetId: unknown,
    offset: unknown,
    data: unknown,
  ): Promise<StagedAsset> {
    const asset = requireChunkTarget(session, assetId);
    const buffer = requireChunkBuffer(data, "asset", makeAssetError);
    if (asset.state === "skipped" || asset.state === "ready") return asset;
    if (asset.uploading) {
      throw new StorageSyncAssetError(
        "Storage sync asset already has an upload in progress",
        "asset_upload_in_progress",
      );
    }
    const chunkOffset = requireChunkOffset(
      asset.offset,
      offset,
      "asset",
      makeAssetError,
    );
    if (chunkOffset + buffer.length > asset.size) {
      throw new StorageSyncAssetError(
        "Storage sync asset chunk exceeds declared size",
      );
    }
    const activeUploads =
      typeof session.activeUploads === "number" ? session.activeUploads : 0;
    if (activeUploads >= STORAGE_SYNC_MAX_CONCURRENCY) {
      throw new StorageSyncAssetError(
        "Storage sync upload concurrency limit exceeded",
        "too_many_uploads",
      );
    }

    session.activeUploads = activeUploads + 1;
    asset.uploading = true;
    try {
      const filePath = this.assetPath(requireSessionId(session), asset.id);
      await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
      await writeFileChunk(filePath, chunkOffset, buffer, () => {
        throw new StorageSyncAssetError(
          "Storage sync asset chunk write made no progress",
          "asset_write_failed",
        );
      });
      asset.offset += buffer.length;
      asset.state = "receiving";
      await completeAssetWrite(filePath, asset);
      syncAssetsStatus(session);
      return asset;
    } finally {
      asset.uploading = false;
      session.activeUploads = Math.max(0, activeUploads);
    }
  }

  /** Restores asset staging state from disk for a session.
   * 세션에 대해 디스크로부터 에셋 스테이징 상태를 복원합니다.
   */
  async hydrateSession(session: AssetStagingSession): Promise<boolean> {
    if (session.assets) return true;
    const sessionId = requireSessionId(session);
    const persisted = await this.loadPersistedManifest(sessionId);
    if (!persisted) return false;
    const hydrated = await this.hydrateManifest(
      sessionId,
      persisted.manifest,
      persisted.saved,
    );
    session.assets = hydrated;
    session.activeUploads = 0;
    syncAssetsStatus(session);
    return true;
  }

  /** Loads and validates the persisted asset plan file.
   * 영속화된 에셋 플랜 파일을 로드하고 검증합니다.
   */
  private async loadPersistedManifest(
    sessionId: string,
  ): Promise<{
    manifest: ManifestAsset[];
    saved: Map<string, JsonObject>;
  } | null> {
    let raw: unknown;
    try {
      raw = JSON.parse(
        await fs.promises.readFile(this.planPath(sessionId), "utf8"),
      );
    } catch (error) {
      if (hasErrorCode(error, "ENOENT")) return null;
      await this.cleanupAssets(sessionId);
      return null;
    }
    const parsed = parseJsonObject(raw);
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.assets)) {
      await this.cleanupAssets(sessionId);
      return null;
    }
    let manifest: ManifestAsset[];
    try {
      manifest = normalizeManifest(parsed.assets);
    } catch {
      await this.cleanupAssets(sessionId);
      return null;
    }
    return { manifest, saved: savedAssetsById(parsed.assets) };
  }

  /** Hydrates every manifest entry into a staged asset map.
   * 모든 매니페스트 엔트리를 스테이징된 에셋 맵으로 하이드레이션합니다.
   */
  private async hydrateManifest(
    sessionId: string,
    manifest: readonly ManifestAsset[],
    saved: Map<string, JsonObject>,
  ): Promise<Record<string, StagedAsset>> {
    const hydrated: Record<string, StagedAsset> = {};
    for (const asset of manifest) {
      hydrated[asset.id] = await this.hydrateAssetFromDisk(
        sessionId,
        asset,
        saved.get(asset.id),
      );
    }
    return hydrated;
  }

  /** Hydrates one staged asset entry from its on-disk partial file.
   * 디스크의 부분 파일로부터 하나의 스테이징된 에셋 엔트리를 하이드레이션합니다.
   */
  private async hydrateAssetFromDisk(
    sessionId: string,
    asset: ManifestAsset,
    saved: JsonObject | undefined,
  ): Promise<StagedAsset> {
    if (
      saved &&
      objectProperty(saved, "state") === "skipped" &&
      Number(objectProperty(saved, "offset")) === asset.size
    ) {
      return { ...asset, offset: asset.size, state: "skipped" };
    }
    const filePath = this.assetPath(sessionId, asset.id);
    const disk = await statFileIfExists(filePath);
    let actualSize = disk.size;
    let exists = disk.exists;
    if (actualSize > asset.size) {
      await fs.promises.rm(filePath, { force: true });
      actualSize = 0;
      exists = false;
    }
    const resolved = await this.resolveAssetState(
      filePath,
      asset,
      actualSize,
      exists,
    );
    return { ...asset, offset: resolved.offset, state: resolved.state };
  }

  /** Resolves the staged state and offset for one asset from its disk file.
   * 디스크 파일로부터 하나의 에셋에 대한 스테이징 상태와 오프셋을 해석합니다.
   */
  private async resolveAssetState(
    filePath: string,
    asset: ManifestAsset,
    actualSize: number,
    exists: boolean,
  ): Promise<{ state: string; offset: number }> {
    const fallback = {
      state: actualSize > 0 ? "receiving" : "pending",
      offset: actualSize,
    };
    if (asset.size === 0) {
      if (asset.sha256 !== EMPTY_SHA256) return fallback;
      if (!exists) {
        await fs.promises.mkdir(path.dirname(filePath), {
          recursive: true,
        });
        await fs.promises.writeFile(filePath, Buffer.alloc(0));
      }
      return { state: "ready", offset: 0 };
    }
    if (exists && actualSize === asset.size) {
      const digest = await hashReadable(fs.createReadStream(filePath));
      if (digest === asset.sha256) return { state: "ready", offset: actualSize };
      await fs.promises.rm(filePath, { force: true });
      return { state: "pending", offset: 0 };
    }
    return fallback;
  }

  /** Streams every ready staged asset into the active asset storage.
   * 준비 완료된 모든 스테이징 에셋을 활성 에셋 저장소로 스트림 전송합니다.
   */
  async applyReadyAssets(
    session: AssetStagingSession,
    activeStorage?: unknown,
  ): Promise<{ applied: number }> {
    const assets =
      session.role === "target" ? parseAssetMap(session.assets) : null;
    if (!assets) {
      throw new StorageSyncAssetError("Storage sync assets are not planned");
    }
    const readyAssets = Object.values(assets).filter(
      (asset) => asset.state === "ready",
    );
    if (readyAssets.length === 0) return { applied: 0 };
    const canStream =
      !!activeStorage &&
      typeof activeStorage === "object" &&
      createWriteStreamFunction(activeStorage) !== null;
    if (!canStream) {
      throw new StorageSyncAssetError(
        "Active asset storage cannot stream finalized assets",
        "asset_finalize_write_unsupported",
      );
    }

    const sessionId = requireSessionId(session);
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < readyAssets.length) {
        const asset = readyAssets[cursor];
        cursor += 1;
        await this.applyReadyAsset(sessionId, asset, activeStorage);
      }
    };
    await Promise.all(
      Array.from(
        {
          length: Math.min(STORAGE_SYNC_MAX_CONCURRENCY, readyAssets.length),
        },
        worker,
      ),
    );
    return { applied: readyAssets.length };
  }

  /** Streams one ready staged asset into the active asset storage.
   * 준비 완료된 하나의 스테이징 에셋을 활성 에셋 저장소로 스트림 전송합니다.
   */
  private async applyReadyAsset(
    sessionId: string,
    asset: StagedAsset,
    activeStorage: unknown,
  ): Promise<void> {
    const createWriteStream =
      activeStorage && typeof activeStorage === "object"
        ? createWriteStreamFunction(activeStorage)
        : null;
    if (!createWriteStream) {
      throw new StorageSyncAssetError(
        "Active asset storage cannot stream finalized assets",
        "asset_finalize_write_unsupported",
      );
    }
    const writer = await createWriteStream(keyToHex(asset.key), {
      generateThumbnail: false,
    });
    try {
      await pipeline(
        fs.createReadStream(this.assetPath(sessionId, asset.id)),
        writer.stream,
      );
      await writer.done();
    } catch (error) {
      await writer.abort?.().catch(() => {});
      throw error;
    }
  }

  /** Returns the serialized asset plan for the session.
   * 세션의 직렬화된 에셋 플랜을 반환합니다.
   */
  getPlan(session: AssetStagingSession): SerializedAssetPlan {
    if (!session.assets) {
      throw new StorageSyncAssetError(
        "Storage sync asset manifest has not been planned",
      );
    }

    return serializeAssetPlan(session);
  }

  /** Verifies that skipped assets still match their declared checksums.
   * 건너뛴 에셋들이 여전히 선언된 체크섬과 일치하는지 검증합니다.
   */
  async verifySkippedAssets(
    session: AssetStagingSession,
    activeStorage?: unknown,
  ): Promise<{ verifiedCount: number }> {
    const assets =
      session.role === "target" ? parseAssetMap(session.assets) : null;
    if (!assets) {
      throw new StorageSyncAssetError(
        "Storage sync asset manifest has not been planned",
      );
    }
    const skipped = Object.values(assets).filter(
      (asset) => asset.state === "skipped",
    );
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < skipped.length) {
        const asset = skipped[cursor];
        cursor += 1;
        const digest = await hashActiveAsset(activeStorage, asset);
        if (digest !== asset.sha256) {
          throw new StorageSyncAssetError(
            `Target asset changed while sync was staging: ${asset.key}`,
            "target_asset_changed",
          );
        }
      }
    };
    await Promise.all(
      Array.from(
        { length: Math.min(STORAGE_SYNC_MAX_CONCURRENCY, skipped.length) },
        worker,
      ),
    );
    return { verifiedCount: skipped.length };
  }

  /** Removes the staged asset files and plan for a session.
   * 세션의 스테이징된 에셋 파일과 플랜을 제거합니다.
   */
  async cleanupAssets(sessionId: string): Promise<void> {
    await Promise.all([
      fs.promises.rm(path.join(this.sessionDirectory(sessionId), "assets"), {
        recursive: true,
        force: true,
      }),
      fs.promises.rm(this.planPath(sessionId), { force: true }),
    ]);
  }

  /** Removes the whole staging directory for a session.
   * 세션의 전체 스테이징 디렉터리를 제거합니다.
   */
  async cleanup(sessionId: string): Promise<void> {
    await fs.promises.rm(this.sessionDirectory(sessionId), {
      recursive: true,
      force: true,
    });
  }
}

/** Finalizes an asset once its full size arrives, verifying the checksum.
 * 에셋 전체 크기가 도착하면 체크섬을 검증하며 에셋을 마무리합니다.
 */
async function completeAssetWrite(
  filePath: string,
  asset: StagedAsset,
): Promise<void> {
  if (asset.offset !== asset.size) return;
  const digest = await hashReadable(fs.createReadStream(filePath));
  if (digest === asset.sha256) {
    asset.state = "ready";
    return;
  }
  await fs.promises.rm(filePath, { force: true });
  asset.offset = 0;
  asset.state = "pending";
  throw new StorageSyncAssetError(
    `Storage sync asset checksum mismatch: ${asset.key}`,
    "asset_checksum_mismatch",
  );
}

export {
  MAX_SYNC_ASSETS,
  StorageSyncAssetError,
  StorageSyncStagingStore,
  hashReadable,
  normalizeManifest,
  serializeAssetPlan,
};