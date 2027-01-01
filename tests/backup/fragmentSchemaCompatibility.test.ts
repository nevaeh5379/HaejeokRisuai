// @vitest-environment node
import { describe, expect, it } from "vitest";
import { planRestoreBatch } from "../../drivers/common/restoreRecordPlan.ts";
import { StreamRestore } from "../../shared/backup/src/boundaries/streamRestore.ts";
import { PortableDatabaseStreamCollector } from "../../shared/backup/src/stream/collector.ts";
import {
  DB_STREAM_VERSION,
  Fragment,
  Manifest,
  fragmentEnvelopeSchema,
} from "../../shared/backup/src/stream/databaseBackup.ts";
import { restoreRecordSchema } from "../../shared/protocol/domain/restoreRecord.ts";
import {
  settingPatchSchema,
  settingValueSchema,
} from "../../shared/protocol/domain/settingSchema.ts";

const legacyModuleRecordFixture = {
  type: "module",
  position: 0,
  id: "mod-1",
  data: {
    name: "Third Party Module",
    description: "desc",
    displayOrder: 3,
    __mmAssetFolders__: { root: [] },
    lorebook: [
      {
        key: ["alpha", "beta"],
        secondkey: ["gamma"],
        insertorder: null,
        comment: "entry",
        content: "body",
        mode: "normal",
        alwaysActive: false,
        loreCache: null,
        extentions: { risu_loreCache: null },
        bookVersion: "3",
        _id: "third-party-id",
        source: "external",
      },
    ],
    regex: [{ comment: "r", in: "a", out: "b", type: "editdisplay", rtype: "extra" }],
    trigger: [{ comment: "t", type: "manual", conditions: [], effect: [], __name: "extra" }],
  },
};

const legacyPresetRecordFixture = {
  type: "preset",
  position: 0,
  id: "preset-1",
  data: {
    name: "Legacy Preset",
    ooba: {
      formating: {
        header: "",
        systemPrefix: "",
        userPrefix: "",
        assistantPrefix: "",
        seperator: "",
        useName: false,
        custom: true,
      },
    },
    promptTemplate: [
      { type: "authornote", innerFormat: null, role: "system", text: "stale" },
      { type: "chat", rangeStart: 0, rangeEnd: "end", type2: "normal", text: "stale" },
      { type: "chatML", text: "<|im_start|>user", role: "user" },
    ],
  },
};

describe("backup message & preset compatibility", () => {
  it("normalizes message promptToggles null values, parentMessageId null, and keeps position", () => {
    const parsed = fragmentEnvelopeSchema.parse({
      format: "haejeok-stream-fragment",
      index: 1,
      records: [
        {
          type: "message",
          chatId: "chat-1",
          id: "msg-1",
          position: 0,
          parentMessageId: null,
          originBranchId: "root",
          data: {
            role: "char",
            data: "hello",
            position: 0,
            promptInfo: {
              promptName: "default",
              promptToggles: [
                { key: "t1", value: null },
                { key: "t2", value: "on" },
              ],
            },
          },
        },
      ],
    });
    const record = parsed.records[0];
    expect(record?.type).toBe("message");
    if (record?.type === "message") {
      expect(record.parentMessageId).toBeUndefined();
      expect(record.data.position).toBe(0);
      expect(record.data.promptInfo?.promptToggles).toEqual([
        { key: "t1", value: "" },
        { key: "t2", value: "on" },
      ]);
    }
  });

  it("strips stale cross-variant promptTemplate keys, ooba.formating.custom, and normalizes authornote.innerFormat null", () => {
    const parsed = restoreRecordSchema.parse(legacyPresetRecordFixture);
    expect(parsed.type).toBe("preset");
    if (parsed.type === "preset") {
      expect(parsed.data.ooba?.formating).not.toHaveProperty("custom");
      expect(parsed.data.promptTemplate).toEqual([
        { type: "authornote", innerFormat: undefined },
        { type: "chat", rangeStart: 0, rangeEnd: "end" },
        { type: "chatML", text: "<|im_start|>user" },
      ]);
    }
  });
});

describe("backup character & module compatibility", () => {
  it("normalizes legacy character null/string/object fields", () => {
    const parsed = restoreRecordSchema.parse({
      type: "character",
      position: 0,
      id: "char-1",
      data: {
        name: "Legacy Char",
        vits: null,
        reloadKeys: null,
        prebuiltAssetCommand: "false",
        customModuleToggle: {},
      },
    });
    expect(parsed.type).toBe("character");
    if (parsed.type === "character" && parsed.data.type !== "group") {
      expect(parsed.data.vits).toBeUndefined();
      expect(parsed.data.reloadKeys).toBeUndefined();
      expect(parsed.data.prebuiltAssetCommand).toBe(false);
      expect(parsed.data.customModuleToggle).toBe("");
    }
  });

  it("accepts legacy module lorebook shapes and strips third-party plugin metadata keys", () => {
    const parsed = restoreRecordSchema.parse(legacyModuleRecordFixture);
    expect(parsed.type).toBe("module");
    if (parsed.type === "module") {
      expect(parsed.data).not.toHaveProperty("displayOrder");
      expect(parsed.data).not.toHaveProperty("__mmAssetFolders__");
      expect(parsed.data.lorebook?.[0]).toEqual({
        key: "alpha,beta",
        secondkey: "gamma",
        insertorder: 100,
        comment: "entry",
        content: "body",
        mode: "normal",
        alwaysActive: false,
        selective: false,
        loreCache: undefined,
        extentions: {
          risu_case_sensitive: false,
          risu_loreCache: undefined,
        },
        bookVersion: 3,
      });
      expect(parsed.data.regex?.[0]).not.toHaveProperty("rtype");
      expect(parsed.data.trigger?.[0]).not.toHaveProperty("__name");
    }
  });
});

describe("backup setting & plugin-storage compatibility", () => {
  it("strips third-party keys from statics without hijacking other setting objects", () => {
    const staticsRecord = fragmentEnvelopeSchema.parse({
      format: "haejeok-stream-fragment",
      index: 1,
      records: [
        {
          type: "setting",
          key: "statics",
          value: { messages: 42, imports: 3, daily: { "2026-01-01": 5 }, botUsage: { c1: 2 } },
        },
      ],
    });
    const settingRec = staticsRecord.records[0];
    expect(settingRec?.type).toBe("setting");
    if (settingRec?.type === "setting") {
      expect(settingRec.value).toEqual({ messages: 42, imports: 3 });
    }
    const promptSettings = {
      assistantPrefill: "hi",
      postEndInnerFormat: "",
      sendChatAsSystem: false,
      sendName: false,
      utilOverride: false,
      customChainOfThought: false,
      maxThoughtTagDepth: -1,
    };
    expect(settingValueSchema.parse(promptSettings)).toEqual(promptSettings);
  });

  it("normalizes unstringified legacy main plugin-storage values to JSON strings", () => {
    const parsed = fragmentEnvelopeSchema.parse({
      format: "haejeok-stream-fragment",
      index: 1,
      records: [
        { type: "plugin-storage", key: "k1", value: "already-string" },
        { type: "plugin-storage", key: "k2", value: { nested: [1, true] } },
        { type: "plugin-storage", key: "k3", value: 123 },
      ],
    });
    expect(parsed.records).toEqual([
      { type: "plugin-storage", key: "k1", value: "already-string" },
      { type: "plugin-storage", key: "k2", value: '{"nested":[1,true]}' },
      { type: "plugin-storage", key: "k3", value: "123" },
    ]);
  });
});

describe("setting patch restore compatibility", () => {
  it("normalizes nullable legacy setting values, strips extra moduleFolder keys, and never synthesizes omitted defaults", () => {
    expect(settingPatchSchema.parse({})).toEqual({});
    const parsed = settingPatchSchema.parse({
      dynamicOutput: null,
      textScreenColor: null,
      textScreenBorder: null,
      moduleFolders: [
        { id: "f1", name: "Folder 1", color: "#fff", data: ["mod-1"] },
      ],
    });
    expect(parsed).toEqual({
      dynamicOutput: undefined,
      textScreenColor: undefined,
      textScreenBorder: undefined,
      moduleFolders: [{ id: "f1", name: "Folder 1", color: "#fff" }],
    });
    const batchWithoutSettings = planRestoreBatch(
      [{ type: "meta", formatVersion: 1, revision: 1 }],
      1,
    );
    expect(batchWithoutSettings.settings).toEqual({});
  });
});

describe("StreamRestore fragment error diagnostics", () => {

  it("surfaces inner field path without leaking values on invalid StreamRestore fragments", async () => {
    const fragments: Fragment[] = [];
    const restore = new StreamRestore({
      createStreamSink: () =>
        Promise.resolve({
          writeFragment(fragment: Fragment): Promise<void> {
            fragments.push(fragment);
            return Promise.resolve();
          },
        }),
    });
    let capturedMessage = "";
    try {
      await restore.acceptEntry(Fragment.name(1), {
        format: "haejeok-stream-fragment",
        index: 1,
        records: [{ type: "meta", formatVersion: 1, revision: "SENSITIVE_SECRET_VALUE" }],
      });
    } catch (error) {
      capturedMessage = error instanceof Error ? error.message : String(error);
    }
    expect(capturedMessage).toMatch(/records\.0\.revision: invalid_type/);
    expect(capturedMessage).not.toContain("SENSITIVE_SECRET_VALUE");
    await expect(
      restore.acceptEntry("database.stream/manifest.risudat", {
        format: "haejeok-stream-manifest",
        version: DB_STREAM_VERSION,
        revision: 1,
        totalFragments: 1,
        totalRecords: 1,
        counts: { meta: 1 },
      }),
    ).resolves.toBeNull();
  });
});

describe("PortableDatabaseStreamCollector branch restoration", () => {
  it("restores branch data with undefined optional fields via PortableDatabaseStreamCollector", () => {
    const collector = new PortableDatabaseStreamCollector();
    collector.addFragment(
      Fragment.create(1, [
        { type: "meta", formatVersion: 1, revision: 1 },
        { type: "character", position: 0, id: "character-1", data: {} },
        { type: "chat", position: 0, characterId: "character-1", id: "chat-1", data: {} },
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
        "chat-1": { branches: [{ id: "root", chatId: "chat-1", reason: "root", createdAt: 0 }] },
      },
    });
  });
});
