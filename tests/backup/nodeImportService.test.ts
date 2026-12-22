import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createBackupContainerEntryHeader } from "../../shared/backup/src/containerStream.ts";
import type { LegacyBackupSqlRecord } from "../../shared/backup/src/legacyRecords.ts";
import {
  LocalBackupImportService,
  type LocalBackupImportAdapter,
  type LocalBackupImportPreparedState,
  type LocalBackupImportRestoreResult,
  type LocalBackupImportRestoreSession,
} from "../../shared/backup/src/node/importService.ts";
import { LocalBackupImportJobStore } from "../../shared/backup/src/node/importJobStore.ts";
import {
  BackupImportStagingStore,
  type BackupImportEntryWriter,
} from "../../shared/backup/src/node/importStagingStore.ts";
import { encodeLegacyBackupDatabase } from "../../shared/backup/src/node/legacyFormat.ts";
import { Fragment, Manifest } from "../../shared/backup/src/stream/databaseBackup.ts";

function buildArchive(
  entries: Array<{ name: string; data: Uint8Array }>,
): Uint8Array {
  const parts: Uint8Array[] = [];
  let total = 0;
  for (const entry of entries) {
    const header = createBackupContainerEntryHeader(
      entry.name,
      entry.data.byteLength,
    );
    parts.push(header, entry.data);
    total += header.byteLength + entry.data.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

async function* iterateBytes(
  bytes: Uint8Array,
  chunkSize = 17,
): AsyncGenerator<Uint8Array> {
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    yield bytes.subarray(offset, Math.min(offset + chunkSize, bytes.byteLength));
  }
}

class MemoryRestoreSession implements LocalBackupImportRestoreSession {
  readonly records: LegacyBackupSqlRecord[] = [];
  readonly coldStorage = new Map<string, unknown>();
  readonly assets = new Map<string, Uint8Array>();
  completed: LocalBackupImportPreparedState | null = null;
  aborted = false;

  stageDatabaseRecords(records: readonly LegacyBackupSqlRecord[]): Promise<void> {
    this.records.push(...records);
    return Promise.resolve();
  }

  stageColdStorage(key: string, value: unknown): Promise<void> {
    this.coldStorage.set(key, value);
    return Promise.resolve();
  }

  openAsset(key: string): Promise<BackupImportEntryWriter> {
    const chunks: Uint8Array[] = [];
    const assets = this.assets;
    return Promise.resolve({
      write(chunk: Uint8Array): Promise<void> {
        chunks.push(chunk.slice());
        return Promise.resolve();
      },
      close(): Promise<void> {
        const size = chunks.reduce((sum, c) => sum + c.byteLength, 0);
        const out = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
          out.set(chunk, offset);
          offset += chunk.byteLength;
        }
        assets.set(key, out);
        return Promise.resolve();
      },
      abort(): Promise<void> {
        chunks.length = 0;
        return Promise.resolve();
      },
    });
  }

  complete(
    prepared: LocalBackupImportPreparedState,
  ): Promise<LocalBackupImportRestoreResult> {
    this.completed = prepared;
    return Promise.resolve({
      revision: 1,
      recordCount: prepared.databaseRecordCount,
    });
  }

  abort(): Promise<void> {
    this.aborted = true;
    return Promise.resolve();
  }
}

class MemoryRestoreAdapter implements LocalBackupImportAdapter {
  readonly sessions: MemoryRestoreSession[] = [];

  beginRestore(): Promise<LocalBackupImportRestoreSession> {
    const session = new MemoryRestoreSession();
    this.sessions.push(session);
    return Promise.resolve(session);
  }
}

const tempRoots: string[] = [];

async function createServiceFixture() {
  const root = await mkdtemp(join(tmpdir(), "risu-backup-import-"));
  tempRoots.push(root);
  const staging = new BackupImportStagingStore(root);
  const jobs = new LocalBackupImportJobStore();
  const adapter = new MemoryRestoreAdapter();
  const service = new LocalBackupImportService(jobs, staging, adapter);
  return { root, service, adapter };
}

afterEach(async () => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

async function buildStreamingFixture() {
  const coldKey = "11111111-1111-1111-1111-111111111111";
  const records: LegacyBackupSqlRecord[] = [
    { type: "meta", formatVersion: 1, revision: 0 },
    { type: "setting", key: "theme", value: "dark" },
  ];
  const fragmentBytes = await encodeLegacyBackupDatabase(
    Fragment.create(1, records),
  );
  const manifestBytes = await encodeLegacyBackupDatabase(
    Manifest.create({
      revision: 0,
      totalFragments: 1,
      totalRecords: 2,
      counts: { meta: 1, setting: 1 },
    }),
  );
  const archive = buildArchive([
    { name: Fragment.name(1), data: fragmentBytes },
    { name: Manifest.name, data: manifestBytes },
    {
      name: `coldstorage_${coldKey}.json`,
      data: new TextEncoder().encode(JSON.stringify({ message: [] })),
    },
    { name: "assets/hero.png", data: new Uint8Array([1, 2, 3]) },
  ]);
  return { coldKey, archive };
}

describe("LocalBackupImportService", () => {
  it("imports a streaming backup container and cleans up staging", async () => {
    const { root, service, adapter } = await createServiceFixture();
    const { coldKey, archive } = await buildStreamingFixture();
    const job = service.createJob();
    const result = await service.importStream(job.id, iterateBytes(archive), {
      totalBytes: archive.byteLength,
    });
    expect(result.status).toBe("complete");
    expect(adapter.sessions).toHaveLength(1);
    const session = adapter.sessions[0];
    expect(session.records).toHaveLength(2);
    expect(session.coldStorage.has(coldKey)).toBe(true);
    expect(Array.from(session.assets.get("assets/hero.png") ?? [])).toEqual([1, 2, 3]);
    expect(await readdir(root)).toEqual([]);
  });

  it("defers a legacy database with _coldplugin until cold storage arrives", async () => {
    const { root, service, adapter } = await createServiceFixture();
    const pluginKey = "22222222-2222-2222-2222-222222222222";
    const dbBytes = await encodeLegacyBackupDatabase({
      pluginCustomStorage: { _coldpluginIndex: { k1: pluginKey }, _coldplugin: true },
    });
    const archive = buildArchive([
      { name: "database.risudat", data: dbBytes },
      { name: `coldstorage_${pluginKey}.json`, data: new TextEncoder().encode('{"hello":"world"}') },
    ]);
    const job = service.createJob();
    const result = await service.importStream(job.id, iterateBytes(archive), {
      totalBytes: archive.byteLength,
    });
    expect(result.status).toBe("complete");
    expect(adapter.sessions[0].completed).not.toBeNull();
    expect(await readdir(root)).toEqual([]);
  });

  it("aborts the restore session and removes staging files on duplicate entry", async () => {
    const { root, service, adapter } = await createServiceFixture();
    const archive = buildArchive([
      { name: "assets/dup.bin", data: new Uint8Array([1]) },
      { name: "assets/dup.bin", data: new Uint8Array([2]) },
    ]);
    const job = service.createJob();
    await expect(
      service.importStream(job.id, iterateBytes(archive), { totalBytes: archive.byteLength }),
    ).rejects.toThrow("duplicate entry");
    expect(adapter.sessions[0].aborted).toBe(true);
    expect(await readdir(root)).toEqual([]);
  });
});
