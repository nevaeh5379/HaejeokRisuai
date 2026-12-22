// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parseJsonShape } from "../../shared/backup/src/format/jsonShape.ts";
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

  it("omits undefined object keys", () => {
    expect(
      parseJsonShape({ name: "module", folderId: undefined }),
    ).toEqual({ name: "module" });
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

describe("PortableDatabaseStreamCollector branch restoration", () => {
  it("restores branch data with undefined optional fields", () => {
    const collector = new PortableDatabaseStreamCollector();
    collector.addFragment(
      Fragment.create(1, [
        { type: "meta", formatVersion: 1, revision: 1 },
        { type: "character", position: 0, id: "character-1", data: {} },
        {
          type: "chat",
          position: 0,
          characterId: "character-1",
          id: "chat-1",
          data: {},
        },
        {
          type: "branch",
          chatId: "chat-1",
          data: {
            id: "root",
            chatId: "chat-1",
            reason: "root",
            createdAt: 0,
            parentBranchId: undefined,
            forkMessageId: undefined,
            headMessageId: undefined,
          },
        },
      ]),
    );
    collector.setManifest(
      Manifest.create({
        revision: 1,
        totalFragments: 1,
        totalRecords: 4,
        counts: { meta: 1, character: 1, chat: 1, branch: 1 },
      }),
    );

    expect(collector.finish()).toMatchObject({
      haejeokBranchGraphs: {
        "chat-1": {
          branches: [
            {
              id: "root",
              chatId: "chat-1",
              reason: "root",
              createdAt: 0,
            },
          ],
        },
      },
    });
  });
});
