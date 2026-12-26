import { expect, test } from "vitest";
import type { Message } from "@risuai/protocol/domain/database.ts";
import { saveChatMessage } from "src/ts/storage/sql/messagePersistence";
import { setSqlStorageForTesting } from "src/ts/storage/sql/sqlStorageFactory";
import { describeSqlStorage, withSqlStorage } from "./helpers/storageDrivers.ts";

describeSqlStorage("Chat send preparation", (driver) => {
  test("appends beyond the last page and keeps edits in place", async () => {
    await withSqlStorage(driver, async (storage) => {
      const char = await storage.character.create("Send Bot");
      const chat = await storage.chat.create(char.id, "Send", 0);
      setSqlStorageForTesting(storage);
      try {
        const first: Message = { role: "user", data: "First" };
        await saveChatMessage(chat.id, first);
        await saveChatMessage(chat.id, { role: "char", data: "Reply" });
        await saveChatMessage(chat.id, { role: "user", data: "Next" });
        await saveChatMessage(chat.id, { ...first, data: "Edited" });
        const rows = await storage.message.list(chat.id, { mode: "full" });
        expect(rows.map((row) => row.data)).toEqual(["Edited", "Reply", "Next"]);
      } finally {
        setSqlStorageForTesting(null);
      }
    });
  });
});
