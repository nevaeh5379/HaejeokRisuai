import { describe, expect, it } from "vitest";
import {
  BackupArchiveRestorer,
  type AbortablePortableDatabaseStreamSink,
  type BackupArchiveDiagnostic,
  type BackupArchiveRestoreHost,
  type BackupArchiveRestoreObserver,
} from "../../shared/backup/src/restoreArchive.ts";
import {
  BackupEncryptionMetadataError,
  BackupEntryDecoder,
} from "../../shared/backup/src/restoreEntry.ts";
import { COLD_STORAGE_HEADER } from "../../shared/backup/src/coldStorage.ts";
import { createBackupContainerEntryHeader } from "../../shared/backup/src/containerStream.ts";
import type { LocalBackupSource } from "../../shared/backup/src/importSource.ts";
import type { InlayRestoreResult } from "../../shared/backup/src/inlayRestore.ts";
import type { Fragment } from "../../shared/backup/src/stream/databaseBackup.ts";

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

function sourceFromBytes(bytes: Uint8Array): LocalBackupSource {
  return {
    size: bytes.byteLength,
    stream(): ReadableStream<Uint8Array> {
      return new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      });
    },
    arrayBuffer(): Promise<ArrayBuffer> {
      return Promise.resolve(bytes.slice().buffer);
    },
  };
}

class MemoryStreamSink implements AbortablePortableDatabaseStreamSink {
  readonly fragments: Fragment[] = [];
  aborted = false;

  writeFragment(fragment: Fragment): Promise<void> {
    this.fragments.push(fragment);
    return Promise.resolve();
  }

  abort(): Promise<void> {
    this.aborted = true;
    return Promise.resolve();
  }
}

class MemoryArchiveHost
  implements
    BackupArchiveRestoreHost<MemoryStreamSink>,
    BackupArchiveRestoreObserver
{
  readonly sink = new MemoryStreamSink();
  readonly assets = new Map<string, Uint8Array>();
  readonly coldStorage = new Map<string, unknown>();
  readonly pluginColdStorage = new Map<string, unknown>();
  readonly diagnostics: BackupArchiveDiagnostic[] = [];
  flushed = false;
  resetCount = 0;
  enablePluginColdStorage = true;
  inlayResults = new Map<string, InlayRestoreResult>();
  rawDatabaseResult: unknown = null;
  progressCount = 0;

  createStreamSink(): Promise<MemoryStreamSink | null> {
    return Promise.resolve(this.sink);
  }

  decodeStreamValue(data: Uint8Array): Promise<unknown> {
    return Promise.resolve(JSON.parse(new TextDecoder().decode(data)));
  }

  decodeRawDatabase(): Promise<unknown> {
    return Promise.resolve(this.rawDatabaseResult);
  }

  restoreInlay(key: string): Promise<InlayRestoreResult> {
    return Promise.resolve(this.inlayResults.get(key) ?? { status: "stored" });
  }

  restoreColdStorage(key: string, value: unknown): Promise<boolean> {
    this.coldStorage.set(key, value);
    return Promise.resolve(true);
  }

  restorePluginColdStorage(key: string, value: unknown): Promise<boolean> {
    if (!this.enablePluginColdStorage) return Promise.resolve(false);
    this.pluginColdStorage.set(key, value);
    return Promise.resolve(true);
  }

  restoreAsset(path: string, data: Uint8Array): Promise<void> {
    this.assets.set(path, data);
    return Promise.resolve();
  }

  flushAssets(): Promise<void> {
    this.flushed = true;
    return Promise.resolve();
  }

  resetStreamStorage(): void {
    this.resetCount += 1;
  }

  onProgress(): void {
    this.progressCount += 1;
  }

  onDiagnostic(event: BackupArchiveDiagnostic): void {
    this.diagnostics.push(event);
  }
}

describe("BackupEntryDecoder", () => {
  it("decodes encryption, cold storage, stream, inlay, and asset entries", () => {
    const decoder = new BackupEntryDecoder();
    const enc = new TextEncoder();

    expect(
      decoder.decode("encryption.json", enc.encode('{"type":"account","time":123}'), {
        kind: "encryption",
        normalized: "encryption.json",
      }),
    ).toEqual({ kind: "encryption", metadata: { type: "account", time: 123 } });

    expect(() =>
      decoder.decode("encryption.json", enc.encode("{"), {
        kind: "encryption",
        normalized: "encryption.json",
      }),
    ).toThrow(BackupEncryptionMetadataError);

    expect(() =>
      decoder.decode("encryption.json", enc.encode('{"type":"account"}'), {
        kind: "encryption",
        normalized: "encryption.json",
      }),
    ).toThrow("encryption metadata is incomplete");

    const parsedErr = decoder.decode(
      "coldstorage_11111111-1111-1111-1111-111111111111.json",
      enc.encode("not-json"),
      {
        kind: "coldStorage",
        normalized: "coldstorage_11111111-1111-1111-1111-111111111111.json",
      },
    );
    expect(parsedErr.kind).toBe("coldStorageParseError");

    expect(
      decoder.decode("assets/x.png", new Uint8Array([1]), {
        kind: "asset",
        normalized: "assets/x.png",
      }),
    ).toEqual({ kind: "asset", path: "assets/x.png", data: new Uint8Array([1]) });
  });
});

function createStreamingTestArchive(): {
  bytes: Uint8Array;
  coldKey: string;
  pluginKey: string;
  badInlayKey: string;
} {
  const enc = new TextEncoder();
  const coldKey = "22222222-2222-2222-2222-222222222222";
  const pluginKey = "33333333-3333-3333-3333-333333333333";
  const badColdKey = "44444444-4444-4444-4444-444444444444";
  const goodInlayKey = "55555555-5555-5555-5555-555555555555";
  const badInlayKey = "66666666-6666-6666-6666-666666666666";
  const fragment = {
    format: "haejeok-stream-fragment",
    index: 1,
    records: [
      { type: "meta", formatVersion: 1, revision: 1 },
      {
        type: "message",
        chatId: "chat1",
        id: "msg1",
        position: 0,
        originBranchId: "branch1",
        data: { role: "char", data: `${COLD_STORAGE_HEADER}${coldKey}` },
      },
    ],
  };
  const bytes = buildArchive([
    { name: "database.stream/000000000001.risudat", data: enc.encode(JSON.stringify(fragment)) },
    { name: `coldstorage_${coldKey}.json`, data: enc.encode(JSON.stringify({ message: [] })) },
    { name: `coldstorage_${pluginKey}.json`, data: enc.encode('{"custom":true}') },
    { name: `coldstorage_${badColdKey}.json`, data: enc.encode("{") },
    { name: `inlay_${goodInlayKey}.risuinlay`, data: new Uint8Array([1]) },
    { name: `inlay_${badInlayKey}.risuinlay`, data: new Uint8Array([2]) },
    { name: "assets/a.png", data: new Uint8Array([3, 4]) },
    { name: "ext/unknown.ext", data: new Uint8Array([5]) },
  ]);
  return { bytes, coldKey, pluginKey, badInlayKey };
}

describe("BackupArchiveRestorer", () => {
  it("streams database fragments, collects inventory, handles inlays, and flushes assets", async () => {
    const fixture = createStreamingTestArchive();
    const host = new MemoryArchiveHost();
    host.inlayResults.set(fixture.badInlayKey, { status: "invalid", error: new Error("bad") });
    const restorer = new BackupArchiveRestorer(host, host);
    const result = await restorer.restore(sourceFromBytes(fixture.bytes));

    expect(host.sink.fragments).toHaveLength(1);
    expect(result.streamingColdStorage.referencedColdStorageKeys.has(fixture.coldKey)).toBe(true);
    expect(result.restoredColdStorageKeys.has(fixture.coldKey)).toBe(true);
    expect(result.restoredColdStorageKeys.has(fixture.pluginKey)).toBe(true);
    expect(result.invalidInlayEntries).toEqual([fixture.badInlayKey]);
    expect(result.ignoredExtensionEntries).toBe(1);
    expect(host.flushed).toBe(true);
    expect(host.progressCount).toBeGreaterThan(0);
    expect(host.diagnostics.map((d) => d.kind)).toEqual([
      "coldStorageParseError",
      "invalidInlay",
      "extensionEntry",
    ]);
  });

  it("throws after flushing assets when an inlay storage write fails", async () => {
    const failKey = "77777777-7777-7777-7777-777777777777";
    const archive = buildArchive([
      { name: `inlay_${failKey}.risuinlay`, data: new Uint8Array([1]) },
    ]);
    const host = new MemoryArchiveHost();
    host.inlayResults.set(failKey, { status: "storage-error", error: new Error("disk full") });
    const restorer = new BackupArchiveRestorer(host, host);

    await expect(restorer.restore(sourceFromBytes(archive))).rejects.toThrow(
      "Failed to restore 1 inlay item(s)",
    );
    expect(host.flushed).toBe(true);
  });

  it("falls back to raw database decoding and resets sink storage on container error", async () => {
    const rawBytes = new TextEncoder().encode("raw-db-bytes");
    const host = new MemoryArchiveHost();
    host.rawDatabaseResult = { characters: [] };
    const restorer = new BackupArchiveRestorer(host, host);

    const result = await restorer.restore(sourceFromBytes(rawBytes));

    expect(host.resetCount).toBe(1);
    expect(result.decodedDatabase).toEqual({ characters: [] });
    expect(host.diagnostics[0]?.kind).toBe("containerFallback");
  });
});
