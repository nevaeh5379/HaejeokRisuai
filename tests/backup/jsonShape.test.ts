// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parseJsonShape } from "../../shared/backup/src/jsonShape.ts";
import { PortableDatabaseStreamCollector } from "../../shared/backup/src/stream/collector.ts";
import {
  Fragment,
  Manifest,
} from "../../shared/backup/src/stream/databaseBackup.ts";

describe("parseJsonShape", () => {
  it("preserves null values in nested objects and arrays", () => {
    const value = {
      name: "module",
      folderId: null,
      nested: { icon: null },
      values: [null, "value"],
    };

    expect(parseJsonShape(value)).toEqual(value);
  });

  it("still rejects undefined values", () => {
    expect(parseJsonShape({ name: "module", folderId: undefined })).toBeNull();
  });
});

describe("PortableDatabaseStreamCollector", () => {
  it("restores streamed module data containing null fields", () => {
    const moduleData = {
      name: "Module",
      folderId: null,
      nested: { icon: null },
      values: [null, "value"],
    };
    const collector = new PortableDatabaseStreamCollector();
    collector.addFragment(
      Fragment.create(1, [
        { type: "meta", formatVersion: 1, revision: 1 },
        {
          type: "module",
          position: 0,
          id: "module-1",
          data: moduleData,
        },
      ]),
    );
    collector.setManifest(
      Manifest.create({
        revision: 1,
        totalFragments: 1,
        totalRecords: 2,
        counts: { meta: 1, module: 1 },
      }),
    );

    expect(collector.finish().modules).toEqual([moduleData]);
  });
});
