// @vitest-environment node

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { createNodeSqliteExecutor } from "../../../drivers/sqlite/adapters/nodeAdapter.ts";
import { SqliteStorage } from "../../../drivers/sqlite/storage.ts";
import { iterateStorageSyncSqlRecords } from "../../../frontend/ts/storage/runtime/storageSyncSource.ts";

const CHAT_ID = "c85f434a-38fa-4049-82f4-7086288c8344";
const FIRST_MESSAGE_ID = "msg-1";
const SECOND_MESSAGE_ID = "msg-2";

/**
 * Seeds a character, chat, and two messages whose commit payloads omit `chatId`.
 * `chatId`가 빠진 커밋 페이로드로 캐릭터·채팅·메시지 2건을 시드한다.
 *
 * @param storage - Real SQLite storage instance. 실제 SQLite 저장소 인스턴스.
 */
async function seedChatWithoutPayloadChatId(
  storage: SqliteStorage,
): Promise<void> {
  await storage.commit({
    baseRevision: 0,
    root: { upserts: [], deletes: [] },
    characters: [
      {
        id: "char-1",
        position: 0,
        data: { type: "character", name: "Alice", firstMessage: "Hello" },
      },
    ],
    chats: [
      {
        id: CHAT_ID,
        characterId: "char-1",
        position: 0,
        data: { name: "Main Chat", note: "" },
      },
    ],
    chatManifests: [{ characterId: "char-1", ids: [CHAT_ID] }],
    messages: [
      {
        id: FIRST_MESSAGE_ID,
        chatId: CHAT_ID,
        position: 0,
        data: { role: "user", data: "Hi there", time: 1000 },
      },
      {
        id: SECOND_MESSAGE_ID,
        chatId: CHAT_ID,
        position: 1,
        data: { role: "char", data: "Hello back", time: 2000 },
      },
    ],
    messageManifests: [
      { chatId: CHAT_ID, ids: [FIRST_MESSAGE_ID, SECOND_MESSAGE_ID] },
    ],
  });
}

/**
 * Verifies every SQLite message read and sync path restores `chatId` from row `id`.
 * 모든 SQLite 메시지 조회 및 동기화 경로가 행 `id`에서 `chatId`를 복원하는지 검증한다.
 *
 * @param storage - Real SQLite storage instance. 실제 SQLite 저장소 인스턴스.
 */
async function assertMessageChatIdsRestored(
  storage: SqliteStorage,
): Promise<void> {
  const expectedIds = [FIRST_MESSAGE_ID, SECOND_MESSAGE_ID];

  const graphPage = await storage.branch.graphPage(CHAT_ID, 0, 100);
  expect(graphPage.messages.map((m) => m.id)).toEqual(expectedIds);

  const listed = await storage.message.list(CHAT_ID);
  expect(listed.map((m) => m.id)).toEqual(expectedIds);
  expect(listed.every((m) => m.disabled === false && m.otherUser === false && m.isComment === false)).toBe(true);

  const paged = await storage.message.page(CHAT_ID, undefined, 10);
  expect(paged.messages.map((m) => m.id)).toEqual(expectedIds);

  const snapshot = await storage.exportSnapshot();
  expect(snapshot).not.toBeNull();
  const snapshotChat = snapshot?.database.characters[0]?.chats[0];
  expect(snapshotChat?.message.map((m) => m.chatId)).toEqual(expectedIds);

  const syncedMessageIds: string[] = [];
  for await (const record of iterateStorageSyncSqlRecords(storage, {
    expectedRevision: storage.getRevision(),
    pageSize: 10,
  })) {
    if (record.type === "message") syncedMessageIds.push(record.id);
  }
  expect(syncedMessageIds).toEqual(expectedIds);
}

describe("SQLite message chatId hydration", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test("restores message chatId from row id across reads, snapshot export, and storage sync", async () => {
    const dir = mkdtempSync(join(tmpdir(), "risu-sqlite-msg-id-"));
    tempDirs.push(dir);
    const executor = createNodeSqliteExecutor(join(dir, "test.sqlite"));
    const storage = new SqliteStorage(executor);

    try {
      await storage.init();
      await seedChatWithoutPayloadChatId(storage);

      // Verify chat_id is authoritative on the normalized chat__messages row
      // and message chatId is hydrated across every read and sync path.
      const rows = await executor.query(
        "SELECT chat_id, id FROM chat__messages WHERE chat_id = ? AND id = ?",
        [CHAT_ID, FIRST_MESSAGE_ID],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]?.chat_id).toBe(CHAT_ID);
      expect(rows[0]?.id).toBe(FIRST_MESSAGE_ID);

      await assertMessageChatIdsRestored(storage);
    } finally {
      await storage.close();
    }
  });
});
