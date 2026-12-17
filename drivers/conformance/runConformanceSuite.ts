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
      await storage.setting.set("useChatIllustrations", true);
      await storage.setting.set("loadoutApplyOptions", {
        modules: true,
        globalVariables: false,
        preset: true,
        persona: false,
      });

      assert.equal(await storage.setting.get("theme"), "dark");
      assert.equal(await storage.setting.get("useChatIllustrations"), true);
      assert.deepEqual(await storage.setting.get("loadoutApplyOptions"), {
        modules: true,
        globalVariables: false,
        preset: true,
        persona: false,
      });
      assert.equal(await storage.setting.get("openAIKey"), undefined);

      const many = await storage.setting.getMany([
        "theme",
        "useChatIllustrations",
        "openAIKey",
      ]);
      assert.equal(many.size, 2);
      assert.equal(many.get("theme"), "dark");

      const keys = await storage.setting.keys();
      assert.ok(keys.includes("theme"));

      await storage.setting.delete("loadoutApplyOptions");
      assert.equal(await storage.setting.get("loadoutApplyOptions"), undefined);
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

    it("restore: staging queue, apply, and replace semantics", async () => {
      // A restore replaces the database, so seed a row that must disappear.
      // 복원은 데이터베이스를 교체하므로, 사라져야 하는 행을 하나 심어 둡니다.
      const stale = await storage.character.create("Stale before restore");
      await storage.setting.set("additionalPrompt", "must disappear");

      await storage.restore.begin({ sourceRevision: 7, recordCount: 5 });
      assert.deepEqual(await storage.restore.status(), {
        staged: 0,
        applied: 0,
        total: 5,
        sourceRevision: 7,
      });

      await storage.restore.append([
        { type: "meta", formatVersion: 1, revision: 7 },
        { type: "setting", key: "openAIKey", value: "restored" },
        {
          type: "character",
          position: 0,
          id: "restore-char",
          data: { name: "Restored Aria" },
        },
        {
          type: "chat",
          characterId: "restore-char",
          position: 0,
          id: "restore-chat",
          data: { name: "Restored session" },
        },
        {
          type: "message",
          chatId: "restore-chat",
          id: "restore-message",
          position: 0,
          originBranchId: "restore-chat:root",
          data: {
            role: "user",
            data: "Restored hello",
            chatId: "restore-message",
            time: 1,
          },
        },
      ]);

      const beforeApply = await storage.restore.status();
      assert.equal(beforeApply?.staged, 5);

      const result = await storage.restore.apply();
      assert.equal(result.applied, 5);
      assert.equal(result.total, 5);
      assert.ok(result.revision > 0);

      // The queue drains, so applying again is a no-op.
      // 큐가 비므로 다시 적용해도 아무 일도 일어나지 않습니다.
      const drained = await storage.restore.status();
      assert.equal(drained?.staged, 0);
      assert.equal((await storage.restore.apply()).applied, 0);

      assert.equal(await storage.setting.get("openAIKey"), "restored");
      assert.equal(await storage.setting.get("additionalPrompt"), undefined);
      assert.equal(await storage.character.count(), 1);
      assert.equal((await storage.character.load("restore-char")).id, "restore-char");

      const chats = await storage.chat.list("restore-char", {
        offset: 0,
        limit: 10,
      });
      assert.equal(chats.length, 1);
      assert.equal(chats[0].id, "restore-chat");

      const messages = await storage.message.list("restore-chat");
      assert.equal(messages.length, 1);
      assert.equal(messages[0].data, "Restored hello");

      // The stale character was replaced, not merged.
      // 이전 캐릭터는 병합되지 않고 교체되었습니다.
      await assert.rejects(() => storage.character.load(stale.id));

      await storage.restore.abort();
      assert.equal(await storage.restore.status(), null);
    });

    it("restore: preserves root/child branches, message links, author notes, and plugin enabled state", async () => {
      // Seed a stale author note to verify restore replaces author notes cleanly.
      // 복원이 저자 노트를 깔끔히 교체하는지 확인하기 위해 이전 저자 노트를 심어 둡니다.
      const staleNote = await storage.authorNote.create(
        "Stale Note",
        "must disappear",
      );
      await storage.authorNote.scriptWrite.set(false);

      const records = [
        { type: "meta" as const, formatVersion: 1 as const, revision: 12 },
        { type: "author-note-settings" as const, allowScriptWrite: true },
        {
          type: "author-note" as const,
          data: {
            id: "restored-note-1",
            name: "Restored Note",
            content: "Restored author note body",
            contentHash: "",
            updatedAt: 1700000000000,
          },
        },
        {
          type: "plugin" as const,
          position: 0,
          id: "restored-disabled-plugin",
          data: {
            id: "restored-disabled-plugin",
            name: "DisabledPlugin",
            displayName: "Disabled Plugin",
            version: "3.0",
            enabled: false,
            arguments: {},
            realArg: {},
            customLink: [],
          },
          script: "// disabled plugin script",
        },
        {
          type: "character" as const,
          position: 0,
          id: "branch-char",
          data: { name: "Branch Aria" },
        },
        {
          type: "chat" as const,
          characterId: "branch-char",
          position: 0,
          id: "branch-chat",
          data: { name: "Branched Session", globalAuthorNoteId: "restored-note-1" },
        },
        // Emit branches and active-branch BEFORE messages (matching existing backups).
        // 기존 백업 형식과 동일하게 메시지보다 분기·활성 분기 레코드를 먼저 배치합니다.
        {
          type: "branch" as const,
          chatId: "branch-chat",
          data: {
            id: "branch-chat:root",
            chatId: "branch-chat",
            reason: "root",
            headMessageId: "msg-2",
            createdAt: 0,
          },
        },
        {
          type: "branch" as const,
          chatId: "branch-chat",
          data: {
            id: "branch-manual-1",
            chatId: "branch-chat",
            parentBranchId: "branch-chat:root",
            forkMessageId: "msg-1",
            headMessageId: "msg-3",
            reason: "manual",
            createdAt: 12345,
          },
        },
        {
          type: "active-branch" as const,
          chatId: "branch-chat",
          branchId: "branch-manual-1",
        },
        {
          type: "message" as const,
          chatId: "branch-chat",
          id: "msg-1",
          position: 0,
          originBranchId: "branch-chat:root",
          data: { role: "user", data: "Hello", chatId: "msg-1", time: 1 },
        },
        {
          type: "message" as const,
          chatId: "branch-chat",
          id: "msg-2",
          position: 1,
          parentMessageId: "msg-1",
          originBranchId: "branch-chat:root",
          data: { role: "char", data: "Root reply", chatId: "msg-2", time: 2 },
        },
        {
          type: "message" as const,
          chatId: "branch-chat",
          id: "msg-3",
          position: 2,
          parentMessageId: "msg-1",
          originBranchId: "branch-manual-1",
          data: { role: "char", data: "Branched reply", chatId: "msg-3", time: 3 },
        },
      ];

      await storage.restore.begin({
        sourceRevision: 12,
        recordCount: records.length,
      });
      await storage.restore.append(records);
      const result = await storage.restore.apply();
      assert.equal(result.applied, records.length);

      const graph = await storage.branch.graph("branch-chat");
      assert.equal(graph.activeBranchId, "branch-manual-1");
      assert.equal(graph.branches.length, 2);
      const rootBranch = graph.branches.find((b) => b.id === "branch-chat:root");
      const childBranch = graph.branches.find((b) => b.id === "branch-manual-1");
      assert.equal(rootBranch?.reason, "root");
      assert.equal(rootBranch?.headMessageId, "msg-2");
      assert.equal(childBranch?.reason, "manual");
      assert.equal(childBranch?.parentBranchId, "branch-chat:root");
      assert.equal(childBranch?.forkMessageId, "msg-1");
      assert.equal(childBranch?.headMessageId, "msg-3");

      const linkMap = new Map(graph.links.map((l) => [l.messageId, l]));
      assert.equal(linkMap.get("msg-1")?.originBranchId, "branch-chat:root");
      assert.equal(linkMap.get("msg-2")?.parentMessageId, "msg-1");
      assert.equal(linkMap.get("msg-2")?.originBranchId, "branch-chat:root");
      assert.equal(linkMap.get("msg-3")?.parentMessageId, "msg-1");
      assert.equal(linkMap.get("msg-3")?.originBranchId, "branch-manual-1");

      const restoredNote = await storage.authorNote.read("restored-note-1");
      assert.equal(restoredNote.name, "Restored Note");
      assert.equal(restoredNote.content, "Restored author note body");
      assert.equal(await storage.authorNote.scriptWrite.get(), true);
      await assert.rejects(() => storage.authorNote.load(staleNote.id));

      const plugins = await storage.plugin.loadAll();
      const restoredPlugin = plugins.find(
        (p) => p.id === "restored-disabled-plugin",
      );
      assert.equal(restoredPlugin?.enabled, false);

      await storage.restore.abort();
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
