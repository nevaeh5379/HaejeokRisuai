// @vitest-environment node
import { describe, expect, it } from "vitest";
import { LOCAL_BACKUP_DATABASE_RECORD_TYPES } from "../../shared/backup/src/node/databaseStreamStore.ts";
import {
  PortableDatabaseExportWriter,
  type BackupEntrySource,
} from "../../shared/backup/src/node/export/stream.ts";
import { DATABASE_RECORD_TYPES } from "../../shared/backup/src/node/import/recordValidation.ts";

describe("portable database record types", () => {
  it("matches DATABASE_RECORD_TYPES including author-note records", () => {
    const streamTypes = new Set<string>(LOCAL_BACKUP_DATABASE_RECORD_TYPES);
    const importTypes = new Set<string>(DATABASE_RECORD_TYPES);

    expect(streamTypes).toEqual(importTypes);
    expect(streamTypes.has("author-note")).toBe(true);
    expect(streamTypes.has("author-note-settings")).toBe(true);
  });

  it("exports meta, author-note-settings, and author-note records", async () => {
    const encoder = new TextEncoder();
    const writtenEntries: Array<{
      name: string;
      source: BackupEntrySource;
      size: number;
    }> = [];

    const writer = new PortableDatabaseExportWriter({
      revision: 1,
      expectedRecords: 3,
      encodeDatabase: async (value) => encoder.encode(JSON.stringify(value)),
      writeEntry: async (name, source, size) => {
        writtenEntries.push({ name, source, size });
      },
    });

    await writer.emit({
      type: "meta",
      formatVersion: 1,
      revision: 1,
    });
    await writer.emit({
      type: "author-note-settings",
      allowScriptWrite: false,
    });
    await writer.emit({
      type: "author-note",
      data: {
        id: "note-1",
        name: "Sample note",
        content: "Body text",
        contentHash: "sample-digest",
        updatedAt: 1700000000000,
      },
    });

    const manifest = await writer.finalize();

    expect(manifest.totalRecords).toBe(3);
    expect(manifest.counts["author-note-settings"]).toBe(1);
    expect(manifest.counts["author-note"]).toBe(1);
    expect(writtenEntries).toHaveLength(1);
  });
});
