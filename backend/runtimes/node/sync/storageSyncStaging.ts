"use strict";

import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { pipeline } from "stream/promises";
import { z } from "zod";
import { storageSyncAssetStateSchema } from "../../../../shared/protocol/domain/storageSyncSchemas.ts";
import { writeJsonAtomic } from "./storageSyncPersistence.ts";
import { safeParseJsonWithSchema } from "../boundaries/json.ts";
import { STORAGE_SYNC_MAX_CONCURRENCY } from "./storageSync.ts";
import type {
  OpenedAssetBody,
  RecoveryAssetStorage,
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

const assetStateSchema = storageSyncAssetStateSchema;
type AssetState = z.infer<typeof assetStateSchema>;

const manifestAssetInputSchema = z.strictObject({
  key: z.string().min(1),
  size: z.coerce.number(),
  sha256: z.string(),
});
type ManifestAssetInput = z.infer<typeof manifestAssetInputSchema>;

const manifestAssetSchema = manifestAssetInputSchema
  .transform((data) => ({
    id: assetIdForKey(data.key),
    key: data.key,
    size: data.size,
    sha256: data.sha256.toLowerCase(),
  }))
  .refine(
    (data) =>
      Buffer.byteLength(data.key, "utf8") <= MAX_SYNC_ASSET_KEY_BYTES &&
      Number.isSafeInteger(data.size) &&
      data.size >= 0 &&
      ASSET_ID_PATTERN.test(data.sha256),
    "invalid asset manifest entry",
  );
type ManifestAsset = z.infer<typeof manifestAssetSchema>;

export const stagedAssetSchema = z.strictObject({
  id: z.string(),
  key: z.string(),
  size: z.number(),
  sha256: z.string(),
  offset: z.number().refine((n) => Number.isSafeInteger(n) && n >= 0),
  state: assetStateSchema,
  uploading: z.boolean().optional(),
});
type StagedAsset = z.infer<typeof stagedAssetSchema>;

const savedAssetEntrySchema = z.strictObject({
  id: z.string(),
  key: z.string().min(1),
  size: z.coerce.number(),
  sha256: z.string(),
  offset: z.coerce.number().refine((n) => Number.isSafeInteger(n) && n >= 0),
  state: assetStateSchema,
});
type SavedAssetEntry = z.infer<typeof savedAssetEntrySchema>;

const persistedAssetPlanSchema = z.strictObject({
  version: z.literal(1),
  assets: z.array(savedAssetEntrySchema),
});

/** Failure raised while validating or staging storage-sync assets. 저장소 동기화 에셋 검증·스테이징 실패. */
class StorageSyncAssetError extends Error {
  readonly code: string;

  /** Creates an asset staging error with an optional error code. 선택적 오류 코드를 가진 에셋 스테이징 오류를 생성한다. */
  constructor(message?: string, code: string = "invalid_asset_manifest") {
    super(message);
    this.name = "StorageSyncAssetError";
    this.code = code;
  }
}

/** Builds a storage-sync asset error with the given code. 지정된 코드로 저장소 동기화 에셋 오류를 생성한다. */
function makeAssetError(
  message: string,
  code: string = "invalid_asset_manifest",
): StorageSyncAssetError {
  return new StorageSyncAssetError(message, code);
}

/** Converts an asset key into its hex representation. 에셋 키를 16진수 표현으로 변환한다. */
function keyToHex(key: string): string {
  return Buffer.from(key, "utf8").toString("hex");
}

/** Computes the SHA-256 asset id for an asset key. 에셋 키의 SHA-256 에셋 id를 계산한다. */
function assetIdForKey(key: string): string {
  return crypto.createHash("sha256").update(key, "utf8").digest("hex");
}

/** Validates an asset id and returns it when well formed. 에셋 id를 검증하고 유효하면 반환한다. */
function validateAssetId(assetId: string): string {
  if (!ASSET_ID_PATTERN.test(assetId)) {
    throw new StorageSyncAssetError("Invalid storage sync asset id");
  }

  return assetId;
}

/** Hashes a buffer, byte array, or readable stream with SHA-256. 버퍼, 바이트 배열, 또는 읽기 스트림을 SHA-256으로 해시한다. */
async function hashReadable(
  source: Buffer | Uint8Array | AsyncIterable<Uint8Array>,
): Promise<string> {
  const hash = crypto.createHash("sha256");
  if (Buffer.isBuffer(source) || source instanceof Uint8Array) {
    hash.update(source);
    return hash.digest("hex");
  }
  for await (const chunk of source) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

/** Serialized asset plan returned to API consumers. API 소비자에게 반환되는 직렬화된 에셋 플랜. */
interface SerializedAssetPlan {
  status: string;
  assets: StagedAsset[];
  skippedCount: number;
  missingCount: number;
  totalBytes: number;
  remainingBytes: number;
}

/** Mutable view of the storage-sync session mutated by asset staging. 에셋 스테이징이 변경하는 저장소 동기화 세션의 가변 뷰. */
interface AssetStagingSession {
  id?: string;
  role?: "target" | "source";
  status?: string;
  assets?: Record<string, StagedAsset>;
  activeUploads?: number;
}

/** Parses and validates a raw manifest entry. 원본 매니페스트 엔트리를 파싱하고 검증한다. */
function parseManifestAsset(value: ManifestAssetInput): ManifestAsset | null {
  const parsed = manifestAssetSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

const manifestAssetInputsSchema = z
  .array(manifestAssetInputSchema)
  .max(MAX_SYNC_ASSETS);

/** Validates a raw asset manifest and computes asset ids and total size. 원본 에셋 매니페스트를 검증하고 에셋 id와 전체 크기를 계산한다. */
function normalizeManifest(
  assets: readonly ManifestAssetInput[],
): ManifestAsset[] {
  const rawList = manifestAssetInputsSchema.safeParse(assets);
  if (!rawList.success) {
    throw new StorageSyncAssetError(
      "Storage sync asset manifest is invalid or too large",
    );
  }

  const seenKeys = new Set<string>();
  const normalized: ManifestAsset[] = [];
  let totalSize = 0;
  for (const entry of rawList.data) {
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

/** Looks up a staged asset entry by id. id로 스테이징 에셋 엔트리를 조회한다. */
function findStagedAsset(
  assets: Record<string, StagedAsset>,
  id: string,
): StagedAsset | null {
  return Object.hasOwn(assets, id) ? assets[id] : null;
}

/** Serializes the session asset map into the API-facing plan shape. 세션 에셋 맵을 API용 플랜 형태로 직렬화한다. */
function serializeAssetPlan(
  session: AssetStagingSession,
): SerializedAssetPlan {
  const assets = session.assets;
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

/** Updates the session asset status from the current asset map. 현재 에셋 맵에서 세션 에셋 상태를 갱신한다. */
function syncAssetsStatus(session: AssetStagingSession): void {
  const assets = session.assets ? Object.values(session.assets) : [];
  session.status = assets.every(
    (asset) => asset.state === "skipped" || asset.state === "ready",
  )
    ? "assets-ready"
    : "receiving-assets";
}

/** Validates the session role and resolves the asset being uploaded. 세션 역할을 검증하고 업로드 중인 에셋을 확인한다. */
function requireChunkTarget(
  session: AssetStagingSession,
  assetId: string,
): StagedAsset {
  const validatedAssetId = validateAssetId(assetId);
  const assets = session.role === "target" ? session.assets : undefined;
  const asset = assets ? findStagedAsset(assets, validatedAssetId) : null;
  if (!asset) {
    throw new StorageSyncAssetError(
      "Storage sync asset is not part of this session",
    );
  }
  return asset;
}

/** Opens an active asset for hashing, preferring the streaming read path. 해시를 위해 활성 에셋을 열며 스트리밍 읽기 경로를 우선한다. */
async function openActiveAsset(
  storage: RecoveryAssetStorage | undefined,
  key: string,
): Promise<OpenedAssetBody | null> {
  if (storage) {
    if (typeof storage.openReadStream === "function") {
      return (await storage.openReadStream(key)) ?? null;
    }
    if (typeof storage.read === "function") {
      return (await storage.read(key)) ?? null;
    }
  }
  throw new StorageSyncAssetError(
    "Active asset storage cannot read staged assets",
    "asset_read_unsupported",
  );
}

/** Reads the declared byte-length hint from an opened asset body. 열린 에셋 본문에서 선언된 바이트 길이 힌트를 읽는다. */
function readLengthHint(view: OpenedAssetBody): number | undefined {
  const contentLength = view.contentLength;
  if (contentLength !== undefined) {
    return contentLength;
  }
  return view.buffer instanceof Uint8Array ? view.buffer.length : undefined;
}

/** Hashes an active asset when its declared size matches the staged entry. 선언된 크기가 스테이징 엔트리와 일치할 때 활성 에셋을 해시한다. */
async function hashActiveAsset(
  storage: RecoveryAssetStorage | undefined,
  asset: ManifestAsset,
): Promise<string | null> {
  const opened = await openActiveAsset(storage, keyToHex(asset.key));
  if (!opened || !opened.exists) return null;
  const contentLength = readLengthHint(opened);
  if (
    contentLength !== undefined &&
    Number.isSafeInteger(contentLength) &&
    contentLength !== asset.size
  ) {
    return null;
  }
  const source = opened.stream ?? opened.buffer;
  if (!source) return null;
  return await hashReadable(source);
}

/** Creates a worker that classifies manifest assets against active hashes. 활성 해시와 대조해 매니페스트 에셋을 분류하는 워커를 생성한다. */
function createPlanWorker(
  manifest: readonly ManifestAsset[],
  planned: Map<string, StagedAsset>,
  activeStorage: RecoveryAssetStorage | undefined,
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

/** Indexes persisted raw entries by their asset id. 영속 원본 엔트리를 에셋 id로 인덱싱한다. */
function savedAssetsById(
  entries: readonly SavedAssetEntry[],
): Map<string, SavedAssetEntry> {
  const saved = new Map<string, SavedAssetEntry>();
  for (const entry of entries) {
    saved.set(entry.id, entry);
  }
  return saved;
}

/** On-disk staging store for storage-sync assets. 저장소 동기화 에셋용 디스크 스테이징 저장소. */
class StorageSyncStagingStore {
  private readonly rootPath: string;

  /** Creates a staging store rooted at the given directory. 지정된 디렉터리를 루트로 하는 스테이징 저장소를 생성한다. */
  constructor(rootPath: string) {
    this.rootPath = path.resolve(rootPath);
  }

  /** Resolves and validates the on-disk directory for a session. 세션의 디스크 디렉터리를 해석하고 검증한다. */
  sessionDirectory(sessionId: string): string {
    if (!SESSION_ID_PATTERN.test(sessionId)) {
      throw new StorageSyncAssetError("Invalid storage sync session id");
    }

    return path.join(this.rootPath, sessionId);
  }

  /** Resolves the partial-file path for a staged asset. 스테이징 에셋의 부분 파일 경로를 해석한다. */
  assetPath(sessionId: string, assetId: string): string {
    const validatedAssetId = validateAssetId(assetId);
    return path.join(
      this.sessionDirectory(sessionId),
      "assets",
      `${validatedAssetId}.part`,
    );
  }

  /** Resolves the asset plan file path for a session. 세션의 에셋 플랜 파일 경로를 해석한다. */
  planPath(sessionId: string): string {
    return path.join(this.sessionDirectory(sessionId), "assets-plan.json");
  }

  /** Persists the asset plan file for a session. 세션의 에셋 플랜 파일을 영속화한다. */
  persistPlan(session: AssetStagingSession): void {
    const assets = session.assets;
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
    const plan = {
      version: 1,
      assets: entries,
    };
    writeJsonAtomic(this.planPath(requireSessionId(session)), plan);
  }

  /** Plans asset staging for a target session from a raw manifest. 원본 매니페스트에서 대상 세션의 에셋 스테이징을 계획한다. */
  async planAssets(
    session: AssetStagingSession,
    assets: readonly ManifestAssetInput[],
    activeStorage?: RecoveryAssetStorage,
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

  /** Writes empty staged assets and marks checksum-verified entries ready. 빈 스테이징 에셋을 기록하고 체크섬 검증을 마친 항목을 준비 완료로 표시한다. */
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

  /** Appends an asset chunk to the staged file and updates asset state. 스테이징 파일에 에셋 청크를 추가하고 상태를 갱신한다. */
  async writeAssetChunk(
    session: AssetStagingSession,
    assetId: string,
    offset: number,
    data: Uint8Array,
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

  /** Restores asset staging state from disk for a session. 디스크에서 세션의 에셋 스테이징 상태를 복원한다. */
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

  /** Loads and validates the persisted asset plan file. 영속 에셋 플랜 파일을 로드하고 검증한다. */
  private async loadPersistedManifest(
    sessionId: string,
  ): Promise<{
    manifest: ManifestAsset[];
    saved: Map<string, SavedAssetEntry>;
  } | null> {
    let text: string;
    try {
      text = await fs.promises.readFile(this.planPath(sessionId), "utf8");
    } catch (error) {
      if (hasErrorCode(error, "ENOENT")) return null;
      await this.cleanupAssets(sessionId);
      return null;
    }
    const parsed = safeParseJsonWithSchema(text, persistedAssetPlanSchema);
    if (!parsed?.success) {
      await this.cleanupAssets(sessionId);
      return null;
    }
    let manifest: ManifestAsset[];
    try {
      manifest = normalizeManifest(parsed.data.assets);
    } catch {
      await this.cleanupAssets(sessionId);
      return null;
    }
    return { manifest, saved: savedAssetsById(parsed.data.assets) };
  }

  /** Hydrates every manifest entry into a staged asset map. 모든 매니페스트 엔트리를 스테이징 에셋 맵으로 하이드레이션한다. */
  private async hydrateManifest(
    sessionId: string,
    manifest: readonly ManifestAsset[],
    saved: Map<string, SavedAssetEntry>,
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

  /** Hydrates a staged asset entry from its on-disk partial file. 디스크 부분 파일에서 스테이징 에셋 엔트리를 하이드레이션한다. */
  private async hydrateAssetFromDisk(
    sessionId: string,
    asset: ManifestAsset,
    saved: SavedAssetEntry | undefined,
  ): Promise<StagedAsset> {
    if (
      saved &&
      saved.state === "skipped" &&
      saved.offset === asset.size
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

  /** Resolves the staged state and offset for an asset from its disk file. 디스크 파일에서 에셋의 스테이징 상태와 오프셋을 해석한다. */
  private async resolveAssetState(
    filePath: string,
    asset: ManifestAsset,
    actualSize: number,
    exists: boolean,
  ): Promise<{ state: AssetState; offset: number }> {
    const fallback: { state: AssetState; offset: number } = {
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

  /** Streams every ready staged asset into active asset storage. 준비 완료된 스테이징 에셋을 활성 에셋 저장소로 스트림 전송한다. */
  async applyReadyAssets(
    session: AssetStagingSession,
    activeStorage?: RecoveryAssetStorage,
  ): Promise<{ applied: number }> {
    const assets = session.role === "target" ? session.assets : undefined;
    if (!assets) {
      throw new StorageSyncAssetError("Storage sync assets are not planned");
    }
    const readyAssets = Object.values(assets).filter(
      (asset) => asset.state === "ready",
    );
    if (readyAssets.length === 0) return { applied: 0 };
    if (
      !activeStorage ||
      typeof activeStorage.createWriteStream !== "function"
    ) {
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

  /** Streams a ready staged asset into active asset storage. 준비 완료된 스테이징 에셋을 활성 에셋 저장소로 스트림 전송한다. */
  private async applyReadyAsset(
    sessionId: string,
    asset: StagedAsset,
    activeStorage: RecoveryAssetStorage | undefined,
  ): Promise<void> {
    if (
      !activeStorage ||
      typeof activeStorage.createWriteStream !== "function"
    ) {
      throw new StorageSyncAssetError(
        "Active asset storage cannot stream finalized assets",
        "asset_finalize_write_unsupported",
      );
    }
    const writer = activeStorage.createWriteStream(keyToHex(asset.key), {
      generateThumbnail: false,
    });
    try {
      await pipeline(
        fs.createReadStream(this.assetPath(sessionId, asset.id)),
        writer.stream,
      );
      await writer.done();
    } catch (error) {
      if (writer.abort) {
        try {
          await writer.abort();
        } catch {
          // Asset write abort is best effort after the primary failure.
        }
      }
      throw error;
    }
  }

  /** Returns the serialized asset plan for the session. 세션의 직렬화된 에셋 플랜을 반환한다. */
  getPlan(session: AssetStagingSession): SerializedAssetPlan {
    if (!session.assets) {
      throw new StorageSyncAssetError(
        "Storage sync asset manifest has not been planned",
      );
    }

    return serializeAssetPlan(session);
  }

  /** Verifies that skipped assets still match their declared checksums. 건너뛴 에셋이 선언된 체크섬과 일치하는지 검증한다. */
  async verifySkippedAssets(
    session: AssetStagingSession,
    activeStorage?: RecoveryAssetStorage,
  ): Promise<{ verifiedCount: number }> {
    const assets = session.role === "target" ? session.assets : undefined;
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

  /** Removes staged asset files and plan for a session. 세션의 스테이징 에셋 파일과 플랜을 제거한다. */
  async cleanupAssets(sessionId: string): Promise<void> {
    await Promise.all([
      fs.promises.rm(path.join(this.sessionDirectory(sessionId), "assets"), {
        recursive: true,
        force: true,
      }),
      fs.promises.rm(this.planPath(sessionId), { force: true }),
    ]);
  }

  /** Removes the whole staging directory for a session. 세션의 전체 스테이징 디렉터리를 제거한다. */
  async cleanup(sessionId: string): Promise<void> {
    await fs.promises.rm(this.sessionDirectory(sessionId), {
      recursive: true,
      force: true,
    });
  }
}

/** Finalizes an asset once its full size arrives, verifying the checksum. 전체 크기가 도착하면 체크섬을 검증하고 에셋을 마무리한다. */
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
  type AssetStagingSession,
  type ManifestAsset,
  type ManifestAssetInput,
  type SerializedAssetPlan,
  type StagedAsset,
};