"use strict";

import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { pipeline } from "stream/promises";
import { Readable, Transform, type Writable } from "stream";
import type { JsonObject } from "../../../../shared/protocol/json.ts";
import { parseJsonObject, parseJsonValue } from "../../../../shared/protocol/jsonValue.ts";
import { objectProperty } from "../../../../shared/protocol/objectProperty.ts";
import { writeJsonAtomic } from "./storageSyncPersistence.ts";
import type {
  AssetPlan,
  AssetPlanEntry,
  FinalizeSessionView,
} from "./storageSyncShared.ts";

const RECOVERY_VERSION = 1;
const RECOVERY_ASSET_CONCURRENCY = 2;

class StorageSyncRecoveryError extends Error {
  readonly code: string;

  constructor(message?: string, code: string = "storage_sync_recovery_error") {
    super(message);
    this.name = "StorageSyncRecoveryError";
    this.code = code;
  }
}

/** Body returned by an asset storage `openReadStream` call. */
export interface OpenedAssetBody {
  exists?: boolean;
  stream?: Readable | null;
  buffer?: Uint8Array | null;
  contentLength?: unknown;
}

/** Handle returned by an asset storage `createWriteStream` call. */
export interface AssetWriteStreamHandle {
  stream: Writable;
  done: () => Promise<unknown>;
  abort?: () => Promise<unknown>;
}

/** Structural view of the asset storage surface recovery relies on. */
export interface RecoveryAssetStorage {
  createWriteStream?: (
    hexPath: string,
    options: { generateThumbnail: boolean },
  ) => AssetWriteStreamHandle;
  writeFromPath?: (hexPath: string, sourcePath: string) => Promise<unknown>;
  openReadStream?: (hexPath: string) => Promise<OpenedAssetBody | null>;
  remove?: (hexPath: string) => Promise<unknown>;
  getStats?: () => Promise<unknown>;
}

export interface RecoveryDatabasePoint {
  storageRevision: number;
  revisionId: number | null;
  initialized: boolean;
}

export interface RecoveryAssetRecord {
  id: string;
  key: string;
  existed: boolean;
  size?: number;
  sha256?: string;
}

export interface RecoverySnapshot {
  version: number;
  id: string;
  state: "preparing" | "prepared" | "current";
  sessionId: string;
  serverRevision: number;
  assetPlanSha256: string;
  createdAt: number;
  database: RecoveryDatabasePoint;
  assets: RecoveryAssetRecord[];
  promotedAt?: number;
}

export interface RecoveryPointInput {
  storageRevision?: unknown;
  revisionId?: unknown;
  initialized?: unknown;
}

function keyToHex(key: string): string {
  return Buffer.from(key, "utf8").toString("hex");
}

function snapshotId(value: unknown): string {
  const id = String(value || "");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
    throw new StorageSyncRecoveryError("Invalid recovery snapshot id");
  }

  return id;
}

function errorCode(error: unknown): string | null {
  if (typeof error === "object" && error !== null && "code" in error) {
    return typeof error.code === "string" ? error.code : null;
  }
  return null;
}

interface AssetCopyResult {
  size: number;
  sha256: string;
}

interface HashMeterState {
  size: number;
}

function createHashMeter(hash: crypto.Hash, state: HashMeterState): Transform {
  return new Transform({
    transform(
      chunk: Buffer | string,
      _encoding: BufferEncoding,
      callback: (error?: Error | null, data?: Buffer | string) => void,
    ): void {
      state.size += chunk.length;
      hash.update(chunk);
      callback(null, chunk);
    },
  });
}

function assertDeclaredSizeMatches(declared: number, actual: number): void {
  if (Number.isSafeInteger(declared) && declared >= 0 && declared !== actual) {
    throw new StorageSyncRecoveryError(
      `Recovery asset size changed while reading; expected ${declared}, got ${actual}`,
      "recovery_asset_changed",
    );
  }
}

async function copyOpenedAsset(
  opened: OpenedAssetBody | undefined,
  destination: string,
): Promise<AssetCopyResult> {
  const hash = crypto.createHash("sha256");
  const meterState: HashMeterState = { size: 0 };
  const meter = createHashMeter(hash, meterState);
  const source =
    opened?.stream ??
    (opened?.buffer ? Readable.from([Buffer.from(opened.buffer)]) : null);
  if (!source) {
    throw new StorageSyncRecoveryError(
      "Asset storage returned no readable body",
    );
  }

  await fs.promises.mkdir(path.dirname(destination), { recursive: true });
  const temporary = `${destination}.tmp-${process.pid}-${crypto.randomUUID()}`;
  try {
    await pipeline(
      source,
      meter,
      fs.createWriteStream(temporary, { mode: 0o600 }),
    );
    const declared = Number(opened?.contentLength);
    assertDeclaredSizeMatches(declared, meterState.size);

    await fs.promises.rename(temporary, destination);
    return { size: meterState.size, sha256: hash.digest("hex") };
  } catch (error) {
    await fs.promises.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

async function writeAssetFromFile(
  storage: RecoveryAssetStorage,
  hexPath: string,
  sourcePath: string,
): Promise<void> {
  if (typeof storage.createWriteStream === "function") {
    const writer = storage.createWriteStream(hexPath, {
      generateThumbnail: false,
    });
    try {
      await pipeline(fs.createReadStream(sourcePath), writer.stream);
      await writer.done();
      return;
    } catch (error) {
      await writer.abort?.().catch(() => {});
      throw error;
    }
  }
  if (typeof storage.writeFromPath === "function") {
    const temporary = `${sourcePath}.restore-${crypto.randomUUID()}`;
    await fs.promises.copyFile(sourcePath, temporary);
    await storage.writeFromPath(hexPath, temporary);
    return;
  }
  throw new StorageSyncRecoveryError(
    "Asset storage cannot restore a recovery file",
    "recovery_asset_write_unsupported",
  );
}

function snapshotString(source: object, key: string): string | null {
  const field = objectProperty(source, key);
  return typeof field === "string" ? field : null;
}

function snapshotNumber(source: object, key: string): number | null {
  const field = objectProperty(source, key);
  return typeof field === "number" ? field : null;
}

function parseDatabasePoint(value: unknown): RecoveryDatabasePoint | null {
  if (!value || typeof value !== "object") return null;
  const storageRevision = objectProperty(value, "storageRevision");
  const revisionId = objectProperty(value, "revisionId");
  const initialized = objectProperty(value, "initialized");
  if (typeof storageRevision !== "number" || typeof initialized !== "boolean") {
    return null;
  }
  if (
    revisionId !== null &&
    revisionId !== undefined &&
    typeof revisionId !== "number"
  ) {
    return null;
  }
  return {
    storageRevision,
    revisionId: revisionId ?? null,
    initialized,
  };
}

interface AssetRecordIdentity {
  id: string;
  key: string;
  existed: boolean;
}

interface AssetRecordHashes {
  size?: number;
  sha256?: string;
}

function parseAssetIdentity(value: object): AssetRecordIdentity | null {
  const id = objectProperty(value, "id");
  const key = objectProperty(value, "key");
  const existed = objectProperty(value, "existed");
  if (
    typeof id !== "string" ||
    typeof key !== "string" ||
    typeof existed !== "boolean"
  ) {
    return null;
  }
  return { id, key, existed };
}

function parseAssetHashes(value: object): AssetRecordHashes | null {
  const size = objectProperty(value, "size");
  const sha256 = objectProperty(value, "sha256");
  if (size !== undefined && typeof size !== "number") return null;
  if (sha256 !== undefined && typeof sha256 !== "string") return null;
  const hashes: AssetRecordHashes = {};
  if (typeof size === "number") hashes.size = size;
  if (typeof sha256 === "string") hashes.sha256 = sha256;
  return hashes;
}

function parseAssetRecord(value: unknown): RecoveryAssetRecord | null {
  if (!value || typeof value !== "object") return null;
  const identity = parseAssetIdentity(value);
  const hashes = parseAssetHashes(value);
  if (!identity || !hashes) return null;
  return { ...identity, ...hashes };
}

function parseSnapshotState(value: unknown): RecoverySnapshot["state"] | null {
  if (value === "preparing" || value === "prepared" || value === "current") {
    return value;
  }
  return null;
}

interface SnapshotScalars {
  id: string;
  state: RecoverySnapshot["state"];
  sessionId: string;
  serverRevision: number;
  assetPlanSha256: string;
  createdAt: number;
}

function parseSnapshotScalars(parsed: JsonObject): SnapshotScalars | null {
  const version = objectProperty(parsed, "version");
  if (version !== RECOVERY_VERSION) return null;
  const id = objectProperty(parsed, "id");
  const state = parseSnapshotState(objectProperty(parsed, "state"));
  const sessionId = snapshotString(parsed, "sessionId");
  const serverRevision = snapshotNumber(parsed, "serverRevision");
  const assetPlanSha256 = snapshotString(parsed, "assetPlanSha256");
  const createdAt = snapshotNumber(parsed, "createdAt");
  if (typeof id !== "string" || !state) return null;
  if (
    sessionId === null ||
    serverRevision === null ||
    assetPlanSha256 === null ||
    createdAt === null
  ) {
    return null;
  }
  return { id, state, sessionId, serverRevision, assetPlanSha256, createdAt };
}

function parseRecoverySnapshot(value: unknown): RecoverySnapshot | null {
  const parsed = parseJsonObject(value);
  if (!parsed) return null;
  const scalars = parseSnapshotScalars(parsed);
  const database = parseDatabasePoint(objectProperty(parsed, "database"));
  const assetsValue = objectProperty(parsed, "assets");
  if (!scalars || !database || !Array.isArray(assetsValue)) return null;
  const assets: RecoveryAssetRecord[] = [];
  for (const item of assetsValue) {
    const record = parseAssetRecord(item);
    if (!record) return null;
    assets.push(record);
  }
  const promotedAt = snapshotNumber(parsed, "promotedAt");
  const snapshot: RecoverySnapshot = {
    version: RECOVERY_VERSION,
    ...scalars,
    database,
    assets,
  };
  if (promotedAt !== null) snapshot.promotedAt = promotedAt;
  return snapshot;
}

function toAssetRecordJson(record: RecoveryAssetRecord): JsonObject {
  const json: JsonObject = {
    id: record.id,
    key: record.key,
    existed: record.existed,
  };
  if (record.size !== undefined) json.size = record.size;
  if (record.sha256 !== undefined) json.sha256 = record.sha256;
  return json;
}

function toSnapshotJson(snapshot: RecoverySnapshot): JsonObject {
  const json: JsonObject = {
    version: snapshot.version,
    id: snapshot.id,
    state: snapshot.state,
    sessionId: snapshot.sessionId,
    serverRevision: snapshot.serverRevision,
    assetPlanSha256: snapshot.assetPlanSha256,
    createdAt: snapshot.createdAt,
    database: {
      storageRevision: snapshot.database.storageRevision,
      revisionId: snapshot.database.revisionId,
      initialized: snapshot.database.initialized,
    },
    assets: snapshot.assets.map(toAssetRecordJson),
  };
  if (snapshot.promotedAt !== undefined) json.promotedAt = snapshot.promotedAt;
  return json;
}

class StorageSyncRecoveryStore {
  private readonly rootPath: string;

  constructor(rootPath: string) {
    this.rootPath = path.resolve(rootPath);
  }

  snapshotDirectory(id: unknown): string {
    return path.join(this.rootPath, snapshotId(id));
  }

  metadataPath(id: unknown): string {
    return path.join(this.snapshotDirectory(id), "metadata.json");
  }

  currentPath(): string {
    return path.join(this.rootPath, "current.json");
  }

  assetPath(id: unknown, assetId: string): string {
    if (!/^[0-9a-f]{64}$/.test(assetId)) {
      throw new StorageSyncRecoveryError("Invalid recovery asset id");
    }

    return path.join(this.snapshotDirectory(id), "assets", `${assetId}.bin`);
  }

  read(id: unknown): RecoverySnapshot {
    const raw = parseJsonValue(
      JSON.parse(fs.readFileSync(this.metadataPath(id), "utf8")),
    );
    const snapshot = parseRecoverySnapshot(raw);
    if (!snapshot || snapshot.id !== String(id)) {
      throw new StorageSyncRecoveryError(
        "Recovery snapshot metadata is invalid",
      );
    }

    return snapshot;
  }

  getCurrent(): RecoverySnapshot | null {
    try {
      const pointer = parseJsonValue(
        JSON.parse(fs.readFileSync(this.currentPath(), "utf8")),
      );
      if (!pointer || typeof pointer !== "object") return null;
      if (objectProperty(pointer, "version") !== RECOVERY_VERSION) return null;
      const pointerId = objectProperty(pointer, "id");
      if (typeof pointerId !== "string") return null;
      return this.read(snapshotId(pointerId));
    } catch (error) {
      if (errorCode(error) === "ENOENT") return null;
      throw error;
    }
  }

  planFingerprint(assetPlan: AssetPlan): string {
    const entries = assetPlan.assets
      .filter((asset) => asset.state === "ready")
      .map((asset) => ({
        id: asset.id,
        key: asset.key,
        size: asset.size,
        sha256: asset.sha256,
      }))
      .sort((left, right) => left.id.localeCompare(right.id));
    return crypto
      .createHash("sha256")
      .update(JSON.stringify(entries))
      .digest("hex");
  }

  private readExistingSnapshot(
    id: string,
    session: FinalizeSessionView,
    fingerprint: string,
  ): RecoverySnapshot | null {
    try {
      const existing = this.read(id);
      if (
        existing.state === "prepared" &&
        existing.serverRevision === Number(session.serverRevision) &&
        existing.assetPlanSha256 === fingerprint
      ) {
        return existing;
      }
      return null;
    } catch {
      // A missing or unreadable snapshot is rebuilt from scratch below.
      return null;
    }
  }

  private async resetSnapshotDirectory(id: string): Promise<void> {
    await fs.promises.rm(this.snapshotDirectory(id), {
      recursive: true,
      force: true,
    });
    await fs.promises.mkdir(this.snapshotDirectory(id), { recursive: true });
  }

  private async copySnapshotAssets(
    id: string,
    assets: AssetPlanEntry[],
    activeStorage: RecoveryAssetStorage,
  ): Promise<RecoveryAssetRecord[]> {
    const openReadStream = activeStorage.openReadStream;
    let cursor = 0;
    const recovered = new Array<RecoveryAssetRecord | undefined>(
      assets.length,
    );
    const workers = Array.from(
      {
        length: Math.min(
          RECOVERY_ASSET_CONCURRENCY,
          Math.max(1, assets.length),
        ),
      },
      async () => {
        while (cursor < assets.length) {
          const index = cursor++;
          const asset = assets[index];
          const opened = openReadStream
            ? await openReadStream(keyToHex(asset.key))
            : null;
          if (!opened?.exists) {
            recovered[index] = { id: asset.id, key: asset.key, existed: false };
            continue;
          }
          const result = await copyOpenedAsset(
            opened,
            this.assetPath(id, asset.id),
          );
          recovered[index] = {
            id: asset.id,
            key: asset.key,
            existed: true,
            size: result.size,
            sha256: result.sha256,
          };
        }
      },
    );
    await Promise.all(workers);
    const records: RecoveryAssetRecord[] = [];
    for (const record of recovered) {
      if (!record) {
        throw new StorageSyncRecoveryError(
          "Recovery asset copy did not complete",
        );
      }
      records.push(record);
    }
    return records;
  }

  async prepare(
    session: FinalizeSessionView,
    assetPlan: AssetPlan,
    activeStorage: RecoveryAssetStorage,
  ): Promise<RecoverySnapshot> {
    const id = snapshotId(session.id);
    const fingerprint = this.planFingerprint(assetPlan);
    const existing = this.readExistingSnapshot(id, session, fingerprint);
    if (existing) return existing;

    await this.resetSnapshotDirectory(id);
    const summary = parseJsonObject(session.summary) ?? {};
    const metadata: RecoverySnapshot = {
      version: RECOVERY_VERSION,
      id,
      state: "preparing",
      sessionId: id,
      serverRevision: Number(session.serverRevision),
      assetPlanSha256: fingerprint,
      createdAt: Date.now(),
      database: {
        storageRevision: Number(session.serverRevision),
        revisionId: null,
        initialized: Boolean(objectProperty(summary, "initialized")),
      },
      assets: [],
    };
    writeJsonAtomic(this.metadataPath(id), toSnapshotJson(metadata));

    const assets = assetPlan.assets.filter((asset) => asset.state === "ready");
    if (assets.length > 0 && !activeStorage.openReadStream) {
      throw new StorageSyncRecoveryError(
        "Active asset storage cannot stream recovery snapshots",
        "recovery_asset_read_unsupported",
      );
    }

    try {
      metadata.assets = await this.copySnapshotAssets(
        id,
        assets,
        activeStorage,
      );
      metadata.state = "prepared";
      writeJsonAtomic(this.metadataPath(id), toSnapshotJson(metadata));
      return metadata;
    } catch (error) {
      await this.resetSnapshotDirectory(id);
      throw error;
    }
  }

  attachDatabaseRecoveryPoint(
    id: unknown,
    recoveryPoint: RecoveryPointInput,
  ): RecoverySnapshot {
    const metadata = this.read(snapshotId(id));
    if (metadata.state !== "prepared") {
      throw new StorageSyncRecoveryError("Recovery snapshot is not prepared");
    }

    const revisionId = recoveryPoint.revisionId;
    metadata.database = {
      storageRevision: Number(recoveryPoint.storageRevision),
      revisionId:
        revisionId === null || revisionId === undefined
          ? null
          : Number(revisionId),
      initialized: Boolean(recoveryPoint.initialized),
    };
    writeJsonAtomic(this.metadataPath(metadata.id), toSnapshotJson(metadata));
    return metadata;
  }

  async promote(id: unknown): Promise<RecoverySnapshot> {
    const metadata = this.read(snapshotId(id));
    if (metadata.state !== "prepared") {
      throw new StorageSyncRecoveryError("Recovery snapshot is not prepared");
    }

    let previousId: string | null = null;
    try {
      const current = this.getCurrent();
      previousId = current?.id ?? null;
    } catch {
      // The previous pointer is best-effort; promotion continues without it.
    }
    metadata.state = "current";
    metadata.promotedAt = Date.now();
    writeJsonAtomic(this.metadataPath(metadata.id), toSnapshotJson(metadata));
    await fs.promises.mkdir(this.rootPath, { recursive: true });
    writeJsonAtomic(this.currentPath(), {
      version: RECOVERY_VERSION,
      id: metadata.id,
    });
    if (previousId && previousId !== metadata.id) {
      await fs.promises.rm(this.snapshotDirectory(previousId), {
        recursive: true,
        force: true,
      });
    }

    return metadata;
  }

  async discard(id: unknown): Promise<boolean> {
    const normalized = snapshotId(id);
    const current = this.getCurrent();
    if (current?.id === normalized) return false;
    await fs.promises.rm(this.snapshotDirectory(normalized), {
      recursive: true,
      force: true,
    });
    return true;
  }

  async restoreAssets(
    metadata: RecoverySnapshot | undefined,
    activeStorage: RecoveryAssetStorage,
  ): Promise<{ restored: number }> {
    if (!metadata || metadata.version !== RECOVERY_VERSION) {
      throw new StorageSyncRecoveryError(
        "Recovery snapshot metadata is invalid",
      );
    }
    const snapshot = metadata;

    const assets = snapshot.assets;
    let cursor = 0;
    const workers = Array.from(
      {
        length: Math.min(
          RECOVERY_ASSET_CONCURRENCY,
          Math.max(1, assets.length),
        ),
      },
      async () => {
        while (cursor < assets.length) {
          const asset = assets[cursor++];
          const hexPath = keyToHex(asset.key);
          if (!asset.existed) {
            await activeStorage.remove?.(hexPath);
            continue;
          }
          await writeAssetFromFile(
            activeStorage,
            hexPath,
            this.assetPath(snapshot.id, asset.id),
          );
        }
      },
    );
    await Promise.all(workers);
    return { restored: assets.length };
  }
}

export {
  RECOVERY_ASSET_CONCURRENCY,
  RECOVERY_VERSION,
  StorageSyncRecoveryError,
  StorageSyncRecoveryStore,
  copyOpenedAsset,
  writeAssetFromFile,
};