//TODO Files requiring code review
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import type { ISqlStorage } from "../../shared/storage/src/sqlStorage.ts";

/**
 * Runs the official Risuai {@link ISqlStorage} conformance test suite against
 * a real database-backed storage instance.
 *
 * @param suiteName - Human-readable driver name displayed in test output.
 * @param createStorage - Factory that returns an initialized {@link ISqlStorage} connected to a real database.
 */
export function runStorageConformanceSuite(
  suiteName: string,
  createStorage: () => Promise<ISqlStorage>,
): void {
  describe(`Storage Conformance Suite: ${suiteName}`, () => {
    let storage: ISqlStorage;

    before(async () => {
      storage = await createStorage();
      assert.equal(storage.isEnabled(), true);
    });

    after(async () => {
      await storage.close();
    });

    it("lifecycle: getState, getRevision, getStorageSyncSummary", async () => {
      const state = await storage.getState();
      assert.equal(typeof state.revision, "number");
      assert.equal(storage.getRevision(), state.revision);

      const summary = await storage.getStorageSyncSummary();
      assert.ok(summary !== null);
      assert.equal(summary.revision, state.revision);
    });

    it("setting: set, get, getMany, keys, delete", async () => {
      await storage.setting.set("theme", "dark");
      await storage.setting.set("fontSize", 16);
      await storage.setting.set("nestedObj", { a: [1, 2], b: "ok" });

      assert.equal(await storage.setting.get("theme"), "dark");
      assert.equal(await storage.setting.get("fontSize"), 16);
      assert.deepEqual(await storage.setting.get("nestedObj"), {
        a: [1, 2],
        b: "ok",
      });
      assert.equal(await storage.setting.get("nonexistent"), undefined);

      const many = await storage.setting.getMany([
        "theme",
        "fontSize",
        "nonexistent",
      ]);
      assert.equal(many.size, 2);
      assert.equal(many.get("theme"), "dark");

      const keys = await storage.setting.keys();
      assert.ok(keys.includes("theme"));

      await storage.setting.delete("nestedObj");
      assert.equal(await storage.setting.get("nestedObj"), undefined);
    });

    it("prompt: read and update", async () => {
      await storage.prompt.update({
        mainPrompt: "Conformance main prompt",
        jailbreak: "Conformance jailbreak",
      });
      const prompt = await storage.prompt.read();
      assert.equal(prompt.mainPrompt, "Conformance main prompt");
      assert.equal(prompt.jailbreak, "Conformance jailbreak");
    });

    it("persona: CRUD, move, and active selection", async () => {
      const p1 = await storage.persona.create("Persona A");
      const p2 = await storage.persona.create("Persona B");
      assert.equal(await storage.persona.count(), 2);

      await storage.persona.update(p1.id, { personaPrompt: "Prompt A" });
      assert.equal((await storage.persona.read(p1.id)).personaPrompt, "Prompt A");

      await storage.persona.move(p2.id, 0);
      const list = await storage.persona.list({ offset: 0, limit: 10 }, "name");
      assert.equal(list[0].id, p2.id);

      await storage.persona.active.set(p1.id);
      assert.equal((await storage.persona.active.get())?.id, p1.id);

      await storage.persona.delete(p1.id);
      assert.equal(await storage.persona.count(), 1);
      assert.equal(await storage.persona.active.get(), null);
    });

    it("lorebook, module, script, plugin, and pluginCustomStorage", async () => {
      const lbPos = await storage.lorebook.create("World");
      await storage.lorebook.update(lbPos, { name: "World v2" });
      assert.equal((await storage.lorebook.read(lbPos)).name, "World v2");

      const mod = await storage.module.create("Mod A");
      await storage.module.update(mod.id, { description: "Desc" });
      assert.equal((await storage.module.read(mod.id)).description, "Desc");

      const sPos = await storage.script.create({
        comment: "Rule",
        in: "a",
        out: "b",
        type: "editoutput",
        ableFlag: true,
      });
      assert.equal((await storage.script.read(sPos)).comment, "Rule");

      await storage.plugin.upsert({
        id: "plug-conf",
        position: 0,
        name: "ConformancePlugin",
        arguments: {},
        realArg: {},
        version: "3.0",
        customLink: [],
        argMeta: {},
        enabled: true,
      });
      assert.equal((await storage.plugin.load("plug-conf"))?.name, "ConformancePlugin");

      await storage.pluginCustomStorage.set("k1", { ok: true });
      assert.deepEqual(await storage.pluginCustomStorage.get("k1"), { ok: true });
      await storage.pluginCustomStorage.clear();
      assert.equal(await storage.pluginCustomStorage.count(), 0);
    });

    it("character, chat, message, branch, and coldStorage", async () => {
      const char = await storage.character.create("Aria");
      const chat = await storage.chat.create(char.id, "Session 1");

      await storage.message.save(chat.id, {
        role: "user",
        data: "Hello conformance world",
        chatId: "m-1",
        time: 1000,
        position: 0,
      });

      const msgs = await storage.message.list(chat.id);
      assert.equal(msgs.length, 1);
      assert.equal(msgs[0].data, "Hello conformance world");

      const branches = await storage.branch.list(chat.id);
      assert.equal(branches.length, 1);

      const coldKey = randomUUID();
      await storage.coldStorage.set(coldKey, { archived: true });
      assert.deepEqual(await storage.coldStorage.get(coldKey), { archived: true });
      assert.equal(await storage.coldStorage.delete([coldKey]), 1);
    });

    it("assetCatalog: upsert, page, count, remove, replace, and replaceAll", async () => {
      // Start from a known state so the assertions do not depend on leftovers
      // from an earlier run against the same database.
      // 이전 실행의 잔여 데이터에 의존하지 않도록 알려진 상태에서 시작합니다.
      assert.equal(await storage.assetCatalog.replaceAll([], null), 0);
      const emptyState = await storage.assetCatalog.state();
      assert.equal(emptyState.initialized, true);
      assert.equal(emptyState.sourceId, null);
      assert.equal(typeof emptyState.syncedAt, "number");
      assert.equal(await storage.assetCatalog.count(), 0);

      assert.equal(
        await storage.assetCatalog.upsert([
          { key: "assets/a.webp", size: 10 },
          { key: "assets/b.webp", size: 20 },
          { key: "thumbs/a.webp", size: 5 },
          // A duplicate key keeps the last metadata written for it.
          // 중복 키는 마지막으로 기록된 메타데이터를 유지합니다.
          { key: "assets/a.webp", size: 11 },
        ]),
        3,
      );
      assert.equal(await storage.assetCatalog.count(), 3);
      assert.equal(await storage.assetCatalog.count("assets/"), 2);

      const page = await storage.assetCatalog.page("assets/", {
        offset: 0,
        limit: 1,
      });
      assert.equal(page.total, 2);
      assert.equal(page.hasMore, true);
      assert.equal(page.entries.length, 1);
      assert.equal(page.entries[0].key, "assets/a.webp");
      assert.equal(page.entries[0].size, 11);

      const rest = await storage.assetCatalog.page("assets/", {
        offset: 1,
        limit: 1,
      });
      assert.equal(rest.hasMore, false);
      assert.equal(rest.entries[0].key, "assets/b.webp");

      assert.deepEqual(await storage.assetCatalog.stats(), {
        totalObjects: 3,
        totalSizeBytes: 36,
      });

      // replace covers only its own prefix; the thumbs row must survive.
      // replace는 자기 접두사 구간만 교체하며, thumbs 행은 남아야 합니다.
      assert.equal(
        await storage.assetCatalog.replace("assets/", [
          { key: "assets/c.webp", size: 7 },
        ]),
        1,
      );
      assert.equal(await storage.assetCatalog.count("assets/"), 1);
      assert.equal(await storage.assetCatalog.count("thumbs/"), 1);

      // An empty prefix would leave the mirror state behind after wiping the
      // catalog, so the contract rejects it instead.
      // 빈 접두사는 카탈로그를 비운 뒤 미러 상태를 남기므로, 계약에서 거부합니다.
      await assert.rejects(
        () => storage.assetCatalog.replace("", []),
        RangeError,
      );

      assert.equal(
        await storage.assetCatalog.replaceAll(
          [{ key: "mirror/only.webp", size: 3 }],
          "s3:test-bucket",
        ),
        1,
      );
      assert.equal(await storage.assetCatalog.count(), 1);
      const mirrored = await storage.assetCatalog.state();
      assert.equal(mirrored.initialized, true);
      assert.equal(mirrored.sourceId, "s3:test-bucket");
      assert.equal(typeof mirrored.syncedAt, "number");

      assert.equal(await storage.assetCatalog.remove(["mirror/only.webp"]), 1);
      assert.equal(await storage.assetCatalog.remove(["mirror/only.webp"]), 0);
      assert.equal(await storage.assetCatalog.count(), 0);
    });
  });
}
