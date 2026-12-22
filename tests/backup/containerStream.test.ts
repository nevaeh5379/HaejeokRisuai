import { describe, expect, it } from "vitest";
import {
  BackupArchiveReader,
  BackupContainerParser,
  createBackupContainerEntryHeader,
  type BackupArchiveItem,
  type BackupContainerEvent,
} from "../../shared/backup/src/containerStream.ts";

function buildEntryBytes(name: string, payload: Uint8Array): Uint8Array {
  const header = createBackupContainerEntryHeader(name, payload.byteLength);
  const out = new Uint8Array(header.byteLength + payload.byteLength);
  out.set(header, 0);
  out.set(payload, header.byteLength);
  return out;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function chunkEvery(data: Uint8Array, size: number): Uint8Array[] {
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < data.byteLength; offset += size) {
    chunks.push(data.subarray(offset, Math.min(offset + size, data.byteLength)));
  }
  return chunks;
}

async function* iterateChunks(chunks: Uint8Array[]): AsyncGenerator<Uint8Array> {
  for (const chunk of chunks) {
    yield chunk;
  }
}

function reconstructEntries(events: BackupContainerEvent[]) {
  const reconstructed = new Map<string, Uint8Array>();
  let activeBuffer: Uint8Array | null = null;
  for (const event of events) {
    if (event.type === "entryStart") {
      activeBuffer = new Uint8Array(event.entry.size);
    } else if (event.type === "entryChunk") {
      activeBuffer?.set(event.chunk, event.offset);
    } else if (activeBuffer) {
      reconstructed.set(event.entry.name, activeBuffer);
      activeBuffer = null;
    }
  }
  return reconstructed;
}

describe("BackupContainerParser", () => {
  it("yields start, chunk, and end events across 1-byte chunks including zero-byte entries", () => {
    const encoder = new TextEncoder();
    const archive = concatBytes([
      buildEntryBytes("database.bin", encoder.encode("hello")),
      buildEntryBytes("assets/empty.png", new Uint8Array(0)),
      buildEntryBytes("assets/a.bin", new Uint8Array([1, 2, 3, 4])),
    ]);

    const parser = new BackupContainerParser();
    const events: BackupContainerEvent[] = [];
    for (const chunk of chunkEvery(archive, 1)) {
      events.push(...parser.push(chunk));
    }
    parser.finish();

    const reconstructed = reconstructEntries(events);
    expect(Array.from(reconstructed.keys())).toEqual([
      "database.bin",
      "assets/empty.png",
      "assets/a.bin",
    ]);
    expect(new TextDecoder().decode(reconstructed.get("database.bin"))).toBe(
      "hello",
    );
    expect(reconstructed.get("assets/empty.png")?.byteLength).toBe(0);
    expect(Array.from(reconstructed.get("assets/a.bin") ?? [])).toEqual([
      1, 2, 3, 4,
    ]);
  });

  it("rejects invalid name lengths, oversized entries, and truncated EOF", () => {
    const zeroNameHeader = new Uint8Array(4);
    expect(() => [...new BackupContainerParser().push(zeroNameHeader)]).toThrow(
      "Invalid backup entry name length",
    );

    const oversized = buildEntryBytes("database.bin", new Uint8Array(10));
    expect(() => [
      ...new BackupContainerParser({ maxEntryBytes: 4 }).push(oversized),
    ]).toThrow("Backup entry exceeds configured size limit");

    const truncated = buildEntryBytes("database.bin", new Uint8Array([1, 2, 3])).subarray(
      0,
      10,
    );
    const parser = new BackupContainerParser();
    expect(() => {
      expect(Array.isArray([...parser.push(truncated)])).toBe(true);
      parser.finish();
    }).toThrow("Backup file ended with an incomplete entry");
  });
});

describe("BackupArchiveReader", () => {
  it("streams classified entries, skips extension entries, and emits progress", async () => {
    const encoder = new TextEncoder();
    const archive = concatBytes([
      buildEntryBytes("database.bin", encoder.encode("db")),
      buildEntryBytes("ext/custom.meta", encoder.encode("ignored-payload")),
      buildEntryBytes("assets/img.png", new Uint8Array([9, 8, 7])),
    ]);
    const reader = new BackupArchiveReader({ maxNameBytes: 1024, maxEntryBytes: archive.byteLength });
    const items: BackupArchiveItem[] = [];
    for await (const item of reader.read(iterateChunks(chunkEvery(archive, 5)))) items.push(item);

    const entries = items.filter((item) => item.type === "entry");
    const extensions = items.filter((item) => item.type === "extension");
    expect(entries.map((e) => e.entry.name)).toEqual(["database.bin", "assets/img.png"]);
    expect(new TextDecoder().decode(entries[0].data)).toBe("db");
    expect(Array.from(entries[1].data)).toEqual([9, 8, 7]);
    expect(extensions.map((e) => e.entry.name)).toEqual(["ext/custom.meta"]);
    expect("data" in extensions[0]).toBe(false);
    expect(items.some((item) => item.type === "progress")).toBe(true);
    expect(reader.summary()).toEqual({ bytesRead: archive.byteLength, entriesHandled: 2, ignoredExtensionEntries: 1 });
  });

  it("closes the underlying async iterator when the consumer breaks early", async () => {
    const archive = concatBytes([
      buildEntryBytes("database.bin", new Uint8Array([1, 2])),
      buildEntryBytes("assets/next.bin", new Uint8Array([3, 4])),
    ]);
    let closed = false;
    async function* trackedSource(): AsyncGenerator<Uint8Array> {
      try {
        for (const chunk of chunkEvery(archive, 4)) yield chunk;
      } finally {
        closed = true;
      }
    }
    const reader = new BackupArchiveReader();
    for await (const item of reader.read(trackedSource())) {
      if (item.type === "entry") break;
    }
    expect(closed).toBe(true);
  });

  it("rejects invalid entry paths", async () => {
    const badHeader = new Uint8Array(14);
    new DataView(badHeader.buffer).setUint32(0, 6, true);
    badHeader.set(new TextEncoder().encode("../bad"), 4);
    new DataView(badHeader.buffer).setUint32(10, 0, true);
    const reader = new BackupArchiveReader();
    const items: BackupArchiveItem[] = [];
    await expect(async () => {
      for await (const item of reader.read(iterateChunks([badHeader]))) items.push(item);
    }).rejects.toThrow("Invalid backup entry path");
  });
});
