// @vitest-environment node

import { expect, test } from "vitest";
import { createBackendApiRouter } from "../../backend/api/router.ts";
import { RpcSqlStorage } from "../../frontend/api/rpcSqlStorage.ts";
import { createEmptySqlCommit } from "../../frontend/ts/storage/sql/sqlCommit.ts";
import { StorageDriverRegistry } from "../../shared/storage/src/driverSpi.ts";
import {
  describeSqlStorage,
  withSqlStorage,
} from "./helpers/storageDrivers.ts";

describeSqlStorage("storage revision synchronization", (driver) => {
  test("domain mutations keep storage.getRevision() in sync for subsequent commits", async () => {
    await withSqlStorage(driver, async (storage) => {
      const initial = storage.getRevision();

      const character = await storage.character.create("Revision Bot");
      expect(storage.getRevision()).toBeGreaterThan(initial);
      const afterCharCreate = storage.getRevision();

      await storage.character.update(character.id, { desc: "updated desc" });
      expect(storage.getRevision()).toBeGreaterThan(afterCharCreate);
      const afterCharUpdate = storage.getRevision();

      const chat = await storage.chat.create(character.id, "Revision Chat", 0);
      expect(storage.getRevision()).toBeGreaterThan(afterCharUpdate);
      const afterChatCreate = storage.getRevision();

      await storage.chat.update(chat.id, { note: "updated note" });
      expect(storage.getRevision()).toBeGreaterThan(afterChatCreate);
      const afterChatUpdate = storage.getRevision();

      const preset = await storage.preset.create("Revision Preset");
      expect(storage.getRevision()).toBeGreaterThan(afterChatUpdate);
      const afterPresetCreate = storage.getRevision();

      await storage.preset.update(preset.id, { name: "Renamed Preset" });
      expect(storage.getRevision()).toBeGreaterThan(afterPresetCreate);
      const afterPresetUpdate = storage.getRevision();

      const note = await storage.authorNote.create("Revision Note", "hello");
      expect(storage.getRevision()).toBeGreaterThan(afterPresetUpdate);
      const afterNoteCreate = storage.getRevision();

      await storage.authorNote.update(note.id, { content: "world" });
      expect(storage.getRevision()).toBeGreaterThan(afterNoteCreate);

      const commit = createEmptySqlCommit(storage.getRevision(), "sync-check");
      commit.root.upserts.push({ key: "language", value: "en" });
      const committed = await storage.commit(commit);
      expect(committed.revision).toBeGreaterThan(afterNoteCreate);
      expect(storage.getRevision()).toBe(committed.revision);
    });
  });

  test("RpcSqlStorage keeps currentRevision synced across domain RPC mutations", async () => {
    await withSqlStorage(driver, async (backingStorage) => {
      const router = createBackendApiRouter({
        platform: "node",
        drivers: new StorageDriverRegistry(),
        getStorage: () => backingStorage,
        setStorage: () => {},
      });
      const rpc = new RpcSqlStorage(async (path, init) => {
        return router.fetch(new Request(`http://localhost${path}`, init));
      }, backingStorage.backendKind);
      await rpc.init();
      try {
        const character = await rpc.character.create("RPC Bot");
        expect(rpc.getRevision()).toBe(backingStorage.getRevision());

        const chat = await rpc.chat.create(character.id, "RPC Chat", 0);
        expect(rpc.getRevision()).toBe(backingStorage.getRevision());

        await rpc.chat.update(chat.id, { note: "rpc note" });
        expect(rpc.getRevision()).toBe(backingStorage.getRevision());

        await rpc.message.save(chat.id, {
          role: "user",
          data: "hello rpc",
          chatId: "rpc-msg-1",
          position: 0,
          time: 1_700_000_000_000,
        });
        expect(rpc.getRevision()).toBe(backingStorage.getRevision());

        await rpc.setting.set("language", "ko");
        expect(rpc.getRevision()).toBe(backingStorage.getRevision());

        const commit = createEmptySqlCommit(rpc.getRevision(), "rpc-sync-check");
        commit.messages.push({
          id: "rpc-msg-2",
          chatId: chat.id,
          position: 1,
          data: {
            role: "char",
            data: "hi rpc",
            chatId: "rpc-msg-2",
            position: 1,
            time: 1_700_000_001_000,
          },
        });
        const committed = await rpc.commit(commit);
        expect(committed.revision).toBe(backingStorage.getRevision());
        expect(rpc.getRevision()).toBe(committed.revision);
      } finally {
        await rpc.close();
      }
    });
  });
});
