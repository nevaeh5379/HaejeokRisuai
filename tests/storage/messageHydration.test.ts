// @vitest-environment node

import { expect, test } from "vitest";
import type { Message } from "../../shared/protocol/domain/database.ts";
import {
  describeSqlStorage,
  withSqlStorage,
} from "./helpers/storageDrivers.ts";

const HYDRATED_MESSAGE: Message & { position: number } = {
  id: "msg-hydrated-1",
  role: "char",
  data: "Hello from the hydrated message.",
  time: 1_700_000_000_000,
  disabled: false,
  otherUser: false,
  isComment: false,
  position: 0,
  generationInfo: {
    model: "gpt-4o",
    generationId: "gen-abc-123",
    inputTokens: 256,
    outputTokens: 64,
    maxContext: 8192,
    stageTiming: {
      stage1: 10.5,
      stage2: 20.25,
      stage3: 5.75,
      stage4: 15,
    },
  },
  promptInfo: {
    promptName: "Standard Preset",
    promptToggles: [
      { key: "thinking", value: "on" },
      { key: "style", value: "formal" },
    ],
    promptText: [
      { role: "system", content: "You are a helpful assistant." },
      { role: "user", content: "Hi!" },
    ],
  },
};

function expectFullMessageMetadata(message: Message | undefined): void {
  expect(message?.id).toBe(HYDRATED_MESSAGE.id);
  expect(message?.disabled).toBe(false);
  expect(message?.otherUser).toBe(false);
  expect(message?.isComment).toBe(false);
  expect(message?.generationInfo).toEqual(HYDRATED_MESSAGE.generationInfo);
  expect(message?.promptInfo).toEqual(HYDRATED_MESSAGE.promptInfo);
}

describeSqlStorage("ISqlStorage.message hydration", (driver) => {
  test("preserves generationInfo and promptInfo across message list, page, branch graph, and snapshot export", async () => {
    await withSqlStorage(driver, async (storage) => {
      const char = await storage.character.create("Hydration Bot");
      const chat = await storage.chat.create(char.id, "Hydration Chat", 0);
      await storage.message.save(chat.id, HYDRATED_MESSAGE);

      const listed = await storage.message.list(chat.id, { mode: "full" });
      expect(listed).toHaveLength(1);
      expectFullMessageMetadata(listed[0]);

      const paged = await storage.message.page(chat.id, undefined, 10);
      expect(paged.messages).toHaveLength(1);
      expectFullMessageMetadata(paged.messages[0]);

      const graph = await storage.branch.graph(chat.id);
      const graphMessage = graph.messages.find(
        (item) => item.id === HYDRATED_MESSAGE.id,
      );
      expect(graphMessage?.generationInfo).toEqual(
        HYDRATED_MESSAGE.generationInfo,
      );

      const snapshot = await storage.exportSnapshot();
      const snapshotChar = snapshot?.database?.characters.find(
        (item) => item.chaId === char.id,
      );
      const snapshotChat = snapshotChar?.chats.find(
        (item) => item.id === chat.id,
      );
      const snapshotMessage = snapshotChat?.message.find(
        (item) => item.chatId === HYDRATED_MESSAGE.id,
      );
      expect(snapshotMessage?.generationInfo).toEqual(
        HYDRATED_MESSAGE.generationInfo,
      );
      expect(snapshotMessage?.promptInfo).toEqual(HYDRATED_MESSAGE.promptInfo);
    }, "risuai-message-hydration-test-");
  });
});
