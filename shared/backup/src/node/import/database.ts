import { restoreUpstreamPluginStorage } from "../../format/upstreamPluginStorage.ts";
import { getColdStorageBackupKey } from "../../format/coldStorage.ts";
import { once } from "node:events";
import { createWriteStream, promises as fs } from "node:fs";
import { LOCAL_BACKUP_DATABASE_RECORD_TYPES } from "../databaseStreamStore.ts";

const LOCAL_BACKUP_DATABASE_RECORD_TYPE_STRINGS: readonly string[] =
  LOCAL_BACKUP_DATABASE_RECORD_TYPES;
import { decodeLegacyBackupDatabase } from "../legacy/format.ts";
import {
  LegacyBackupStreamingUnsupportedError,
  streamLegacyBackupDatabaseToSqlNdjson,
  type StreamLegacyBackupOptions,
} from "../legacy/stream.ts";
import {
  iterateLegacyBackupSqlRecords,
  type LegacyBackupSqlRecord,
} from "../../format/legacyRecords.ts";
import { LEGACY_DATABASE_ENTRY_NAME } from "../../container/entryPolicy.ts";
import { Fragment, Manifest } from "../../stream/databaseBackup.ts";
import type { BackupImportPlan } from "./plan.ts";
import type { StagedBackupEntry } from "./stagingStore.ts";
import type { JsonObject } from "../../../../protocol/json.ts";

export interface PreparedLocalBackupDatabase {
  sourceRevision: number;
  recordCount: number;
  filePath: string;
}

export interface LocalBackupDatabasePreparationProgress {
  current: number;
  total: number;
  detail?: string;
}

export interface LocalBackupDatabasePreparationOptions {
  encodeRecord: (record: LegacyBackupSqlRecord) => unknown;
  idFactory: () => string;
  onProgress?: (progress: LocalBackupDatabasePreparationProgress) => void;
}

function isJsonObject(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Decoded legacy database shape; only the cold-storage slot needs a record view. */
interface LegacyDatabaseWithColdStorage {
  pluginCustomStorage?: JsonObject;
}

function parseLegacyDatabase(
  value: unknown,
): LegacyDatabaseWithColdStorage | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value;
}

function requireObject(value: unknown, label: string): void {
  if (!isJsonObject(value)) {
    throw new Error(`${label} must be an object`);
  }
}

function decodeManifest(data: unknown): Manifest {
  requireObject(data, "Portable database stream manifest");
  const parsed: Manifest | null = Manifest.read(data);
  if (!parsed || Array.isArray(parsed.counts)) {
    throw new Error("Portable database stream manifest is invalid");
  }

  return parsed;
}

function decodeFragment(
  data: unknown,
  expectedIndex: number,
  name: string,
): Fragment {
  requireObject(data, `Portable database fragment ${name}`);
  const parsed: Fragment | null = Fragment.read(data, {
    expectedIndex,
  });
  if (!parsed) throw new Error(`Invalid portable database fragment: ${name}`);

  return parsed;
}

async function writeRecordLine(
  output: ReturnType<typeof createWriteStream>,
  encoded: unknown,
): Promise<void> {
  const line = `${JSON.stringify(encoded)}\n`;
  if (!output.write(line, "utf8")) await once(output, "drain");
}

interface NdjsonOutputStream {
  output: ReturnType<typeof createWriteStream>;
  outputDone: Promise<void>;
}

function createNdjsonOutputStream(outputPath: string): NdjsonOutputStream {
  const output = createWriteStream(outputPath, {
    flags: "wx",
    mode: 0o600,
  });
  const outputDone = new Promise<void>((resolve, reject) => {
    output.once("finish", resolve);
    output.once("close", resolve);
    output.once("error", reject);
  });
  return { output, outputDone };
}

async function discardNdjsonOutput(
  stream: NdjsonOutputStream,
  outputPath: string,
): Promise<void> {
  stream.output.destroy();
  await Promise.allSettled([stream.outputDone]);
  await fs.rm(outputPath, { force: true }).catch(() => {});
}

async function tryStreamLegacyDatabase(
  plan: BackupImportPlan,
  options: LocalBackupDatabasePreparationOptions,
  databaseEntry: StagedBackupEntry,
): Promise<PreparedLocalBackupDatabase | null> {
  const outputPath = `${databaseEntry.filePath}.sql.ndjson`;
  options.onProgress?.({
    current: 0,
    total: 0,
    detail: "Streaming legacy database",
  });

  try {
    const streamed = await streamLegacyBackupDatabaseToSqlNdjson(
      databaseEntry.filePath,
      {
        outputPath,
        encodeRecord: options.encodeRecord,
        idFactory: options.idFactory,
        sourceRevision: 0,
        onProgress(progress) {
          options.onProgress?.({
            current: progress.records,
            total: 0,
            detail: `Streaming legacy database · ${progress.phase}`,
          });
        },
      } satisfies StreamLegacyBackupOptions,
    );
    return {
      sourceRevision: streamed.sourceRevision,
      recordCount: streamed.recordCount,
      filePath: streamed.outputPath,
    };
  } catch (error: unknown) {
    await fs.rm(outputPath, { force: true }).catch(() => {});
    if (error instanceof LegacyBackupStreamingUnsupportedError) return null;
    throw error;
  }
}

async function restoreColdPluginStorage(
  plan: BackupImportPlan,
  database: LegacyDatabaseWithColdStorage,
): Promise<void> {
  const pluginStorage = database.pluginCustomStorage;
  if (!pluginStorage || !(pluginStorage._coldpluginIndex || pluginStorage._coldplugin)) {
    return;
  }

  const paths = new Map(
    plan.coldStorage.map((entry) => [
      getColdStorageBackupKey(entry.name),
      entry.filePath,
    ]),
  );
  database.pluginCustomStorage = await restoreUpstreamPluginStorage(
    pluginStorage,
    async (key) => {
      const path = paths.get(key);
      if (!path) return undefined;
      const value: unknown = JSON.parse(await fs.readFile(path, "utf8"));
      return value;
    },
  );
}

async function writeLegacyRecords(
  database: LegacyDatabaseWithColdStorage,
  outputPath: string,
  options: LocalBackupDatabasePreparationOptions,
): Promise<number> {
  const stream = createNdjsonOutputStream(outputPath);
  let recordCount = 0;
  try {
    for (const record of iterateLegacyBackupSqlRecords(database, {
      sourceRevision: 0,
      idFactory: options.idFactory,
    })) {
      await writeRecordLine(stream.output, options.encodeRecord(record));
      recordCount++;
      if (recordCount % 64 === 0) {
        options.onProgress?.({
          current: recordCount,
          total: 0,
          detail: "Converting legacy compatibility database",
        });
      }
    }
    stream.output.end();
    await stream.outputDone;
  } catch (error: unknown) {
    await discardNdjsonOutput(stream, outputPath);
    throw error;
  }

  return recordCount;
}

async function prepareLegacyDatabase(
  plan: BackupImportPlan,
  options: LocalBackupDatabasePreparationOptions,
): Promise<PreparedLocalBackupDatabase> {
  const databaseEntry = plan.legacyDatabase;
  if (!databaseEntry) {
    throw new Error(
      `Legacy backup import plan is missing ${LEGACY_DATABASE_ENTRY_NAME}`,
    );
  }

  const streamed = await tryStreamLegacyDatabase(plan, options, databaseEntry);
  if (streamed) return streamed;

  options.onProgress?.({
    current: 0,
    total: 0,
    detail: "Decoding legacy compatibility format",
  });

  const database = parseLegacyDatabase(
    decodeLegacyBackupDatabase(
      new Uint8Array(await fs.readFile(databaseEntry.filePath)),
    ),
  );
  if (database === null) {
    throw new Error("Legacy backup database payload is invalid");
  }

  await restoreColdPluginStorage(plan, database);

  const outputPath = `${databaseEntry.filePath}.sql.ndjson`;
  const recordCount = await writeLegacyRecords(database, outputPath, options);

  return {
    sourceRevision: 0,
    recordCount,
    filePath: outputPath,
  };
}

interface StreamWriteState {
  counts: Record<string, number>;
  recordCount: number;
}

interface StreamPreparationContext {
  plan: BackupImportPlan;
  options: LocalBackupDatabasePreparationOptions;
  stream: NdjsonOutputStream;
  state: StreamWriteState;
  totalRecords: number;
}

function requireSupportedFragmentRecord(record: unknown, name: string): void {
  if (
    !record ||
    typeof record !== "object" ||
    !("type" in record) ||
    typeof record.type !== "string" ||
    !LOCAL_BACKUP_DATABASE_RECORD_TYPE_STRINGS.includes(record.type)
  ) {
    throw new Error(
      `Portable database fragment ${name} contains an unsupported record`,
    );
  }
}

async function writeFragmentRecords(
  context: StreamPreparationContext,
  fragment: Fragment,
  entryName: string,
): Promise<void> {
  for (const record of fragment.records) {
    requireSupportedFragmentRecord(record, entryName);
    await writeRecordLine(
      context.stream.output,
      context.options.encodeRecord(record),
    );
    context.state.counts[record.type] =
      (context.state.counts[record.type] ?? 0) + 1;
    context.state.recordCount++;
  }
}

function requireManifestCountsMatch(
  manifest: Manifest,
  counts: Record<string, number>,
): void {
  for (const type of LOCAL_BACKUP_DATABASE_RECORD_TYPES) {
    if ((manifest.counts[type] ?? 0) !== (counts[type] ?? 0)) {
      throw new Error(
        `Portable database stream ${type} count does not match`,
      );
    }
  }

  for (const [type, count] of Object.entries(manifest.counts)) {
    if (
      !LOCAL_BACKUP_DATABASE_RECORD_TYPE_STRINGS.includes(type) &&
      Number(count) !== 0
    ) {
      throw new Error(
        `Portable database stream contains unsupported record type '${type}'`,
      );
    }
  }
}

async function writeStreamFragment(
  context: StreamPreparationContext,
  fragmentPosition: number,
): Promise<void> {
  const entry = context.plan.streamFragments[fragmentPosition];
  const fragment = decodeFragment(
    decodeLegacyBackupDatabase(
      new Uint8Array(await fs.readFile(entry.filePath)),
    ),
    fragmentPosition + 1,
    entry.name,
  );

  await writeFragmentRecords(context, fragment, entry.name);

  context.options.onProgress?.({
    current: context.state.recordCount,
    total: context.totalRecords,
    detail: entry.name,
  });
}

async function prepareStreamDatabase(
  plan: BackupImportPlan,
  options: LocalBackupDatabasePreparationOptions,
): Promise<PreparedLocalBackupDatabase> {
  if (!plan.streamManifest) {
    throw new Error("Portable database stream manifest is missing");
  }

  const manifest = decodeManifest(
    decodeLegacyBackupDatabase(
      new Uint8Array(await fs.readFile(plan.streamManifest.filePath)),
    ),
  );
  if (manifest.totalFragments !== plan.streamFragments.length) {
    throw new Error(
      `Portable database stream fragment count mismatch; expected ${manifest.totalFragments}, got ${plan.streamFragments.length}`,
    );
  }

  const outputPath = `${plan.streamManifest.filePath}.sql.ndjson`;
  await fs.rm(outputPath, { force: true });
  const stream = createNdjsonOutputStream(outputPath);
  const context: StreamPreparationContext = {
    plan,
    options,
    stream,
    state: { counts: {}, recordCount: 0 },
    totalRecords: manifest.totalRecords,
  };

  try {
    options.onProgress?.({
      current: 0,
      total: manifest.totalRecords,
      detail: "Preparing portable database stream",
    });

    for (
      let fragmentPosition = 0;
      fragmentPosition < plan.streamFragments.length;
      fragmentPosition++
    ) {
      await writeStreamFragment(context, fragmentPosition);
    }

    if (context.state.recordCount !== manifest.totalRecords) {
      throw new Error(
        `Portable database stream record count mismatch; expected ${manifest.totalRecords}, got ${context.state.recordCount}`,
      );
    }

    requireManifestCountsMatch(manifest, context.state.counts);

    stream.output.end();
    await stream.outputDone;
  } catch (error: unknown) {
    await discardNdjsonOutput(stream, outputPath);
    throw error;
  }

  return {
    sourceRevision: manifest.revision,
    recordCount: context.state.recordCount,
    filePath: outputPath,
  };
}

export async function prepareLocalBackupDatabaseImport(
  plan: BackupImportPlan,
  options: LocalBackupDatabasePreparationOptions,
): Promise<PreparedLocalBackupDatabase> {
  return plan.databaseMode === "stream"
    ? await prepareStreamDatabase(plan, options)
    : await prepareLegacyDatabase(plan, options);
}
