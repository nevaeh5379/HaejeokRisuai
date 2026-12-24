import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createNodeSqliteExecutor } from "../../drivers/sqlite/adapters/nodeAdapter.ts";
import { SqliteStorage } from "../../drivers/sqlite/storage.ts";
import { setSqlStorageForTesting } from "src/ts/storage/sql/sqlStorageFactory";
import { clearActiveSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { readCharacterParseFields } from "src/ts/character/characterParseFields";
import { withParserContext } from "src/ts/parser/parserState.svelte";
import {
  processScriptFull,
  resetScriptCache,
} from "src/ts/process/scripts/scripts";

let activeTempDir: string | null = null;
let activeStorage: SqliteStorage | null = null;

afterEach(async () => {
  resetScriptCache();
  clearActiveSelection();
  setSqlStorageForTesting(null);
  if (activeStorage) {
    await activeStorage.close();
    activeStorage = null;
  }
  if (activeTempDir) {
    rmSync(activeTempDir, { recursive: true, force: true });
    activeTempDir = null;
  }
});

/**
 * Creates a real temporary SQLite storage seeded with one character carrying a
 * CBS-aware `editdisplay` regex script.
 * CBS를 사용하는 `editdisplay` 정규식 스크립트가 포함된 캐릭터 하나를 시드한
 * 실제 임시 SQLite 저장소를 생성함.
 *
 * @returns Seeded storage, character parse fields, and chat target. 시드된 저장소, 캐릭터 파싱 필드, 채팅 대상.
 */
async function createSeededScriptEnv() {
  activeTempDir = mkdtempSync(join(tmpdir(), "risu-script-ctx-"));
  const dbPath = join(activeTempDir, "test.sqlite");
  activeStorage = new SqliteStorage(
    createNodeSqliteExecutor(dbPath),
    "node-sqlite",
  );
  await activeStorage.init();
  setSqlStorageForTesting(activeStorage);

  const character = await activeStorage.character.create("Narrator");
  await character.update({
    customscript: [
      {
        comment: "greet user with persona",
        in: "GREET",
        out: "Hi {{user}} ({{persona}})",
        type: "editdisplay",
        ableFlag: false,
        flag: "g",
      },
    ],
  });
  const chat = await activeStorage.chat.create(character.id, "Chat 1", 0);
  const char = await readCharacterParseFields(character.id);
  if (!char) {
    throw new Error("Expected seeded character to be readable");
  }
  return {
    char,
    chatTarget: { characterId: character.id, chatId: chat.id },
  };
}

describe("explicit parserContext isolation in processScriptFull", () => {
  it("isolates concurrent-style script runs from module-level parser state and script cache collisions", async () => {
    const { char, chatTarget } = await createSeededScriptEnv();

    const [aliceResult, bobResult] = await withParserContext(
      { userName: "GlobalInterloper", personaPrompt: "Wrong Prompt" },
      () =>
        Promise.all([
          processScriptFull(
            char,
            "GREET :: {{user}}",
            "editdisplay",
            0,
            {},
            chatTarget,
            {
              preloadedModules: [],
              moduleRegexScripts: [],
              parserContext: {
                userName: "Alice",
                personaPrompt: "Brave",
                modules: [],
                moduleLorebooks: [],
              },
            },
          ),
          processScriptFull(
            char,
            "GREET :: {{user}}",
            "editdisplay",
            0,
            {},
            chatTarget,
            {
              preloadedModules: [],
              moduleRegexScripts: [],
              parserContext: {
                userName: "Bob",
                personaPrompt: "Quiet",
                modules: [],
                moduleLorebooks: [],
              },
            },
          ),
        ]),
    );

    expect(aliceResult.data).toBe("Hi Alice (Brave) :: Alice");
    expect(bobResult.data).toBe("Hi Bob (Quiet) :: Bob");
  });
});
