import { afterEach, describe, expect, test } from "vitest";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import {
  getPluginDatabaseView,
  setPluginDatabase,
} from "src/ts/plugins/apiV3/host/data.svelte";
import { setSqlStorageForTesting } from "src/ts/storage/sql/sqlStorageFactory";
import { openInMemorySqlStorage } from "../storage/helpers/sqliteStorage";

async function seedPersonas(storage: ISqlStorage): Promise<string[]> {
  const first = await storage.persona.create("First");
  await storage.persona.update(first.id, { personaPrompt: "First prompt" });
  const second = await storage.persona.create("Second");
  await storage.persona.update(second.id, {
    personaPrompt: "Second prompt",
    note: "Second note",
  });
  const third = await storage.persona.create("Third");
  await storage.persona.update(third.id, { personaPrompt: "Third prompt" });
  await storage.persona.active.set(second.id);
  return [first.id, second.id, third.id];
}

async function listPersonaRows(storage: ISqlStorage) {
  return await storage.persona.list(
    { offset: 0, limit: 10 },
    "name",
    "personaPrompt",
    "note",
  );
}

describe("Plugin V3 database personas", () => {
  afterEach(() => {
    setSqlStorageForTesting(null);
  });

  test("returns all personas and preserves them across a get/set round trip", async () => {
    const handle = await openInMemorySqlStorage();
    setSqlStorageForTesting(handle.storage);
    try {
      const [firstId] = await seedPersonas(handle.storage);

      const database = await getPluginDatabaseView();
      const loaded = database.personas ?? [];
      expect(loaded.map((persona) => persona.name)).toEqual([
        "First",
        "Second",
        "Third",
      ]);
      expect(loaded[1]?.personaPrompt).toBe("Second prompt");
      expect(loaded[1]?.note).toBe("Second note");
      expect(database.selectedPersona).toBe(1);

      const updated = loaded.map((persona) =>
        persona.id === firstId
          ? { ...persona, personaPrompt: "Updated first prompt" }
          : persona,
      );
      await setPluginDatabase({ personas: updated });

      const rows = await listPersonaRows(handle.storage);
      expect(rows.map((row) => row.name)).toEqual([
        "First",
        "Second",
        "Third",
      ]);
      expect(rows[0]?.personaPrompt).toBe("Updated first prompt");
      expect(rows[1]?.personaPrompt).toBe("Second prompt");
      expect(rows[1]?.note).toBe("Second note");
      expect(rows[2]?.personaPrompt).toBe("Third prompt");
      expect(await handle.storage.persona.count()).toBe(3);
    } finally {
      setSqlStorageForTesting(null);
      await handle.close();
    }
  });
});
