// @vitest-environment node

import { expect, test } from "vitest";
import { saveGenerationInfo } from "../../frontend/ts/process/chat/saveGenerationInfo.ts";
import type { Message } from "../../shared/protocol/domain/database.ts";
import {
  describeSqlStorage,
  withSqlStorage,
} from "./helpers/storageDrivers.ts";

const HYDRATED_MESSAGE: Message & { position: number } = {
  role: "char",
  data: "Hello from the hydrated message.",
  chatId: "msg-hydrated-1",
  time: 1_700_000_000_000,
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
  expect(message?.generationInfo).toEqual(HYDRATED_MESSAGE.generationInfo);
  expect(message?.promptInfo).toEqual(HYDRATED_MESSAGE.promptInfo);
}

describeSqlStorage("ISqlStorage.message hydration", (driver) => {
  test("finalizes the generated reply without overwriting edits or later messages", async () => {
    await withSqlStorage(driver, async (storage) => {
      const char = await storage.character.create("Generation Bot");
      const chat = await storage.chat.create(char.id, "Generation Chat", 0);
      const { generationInfo, ...reply } = HYDRATED_MESSAGE;
      if (!generationInfo || !reply.chatId)
        throw new Error("Missing fixture metadata");
      await storage.message.save(chat.id, { ...reply, data: "Edited reply" });
      for (const position of [1, 2]) {
        await storage.message.save(chat.id, {
          role: "char",
          data: "Trigger",
          position,
          chatId: `trigger-${position}`,
        });
      }
      await saveGenerationInfo(storage, chat.id, reply.chatId, generationInfo);
      const messages = await storage.message.list(chat.id, { mode: "full" });
      expect(messages).toHaveLength(3);
      expect(messages[0]?.data).toBe("Edited reply");
      expectFullMessageMetadata(messages[0]);
      expect(messages[1]?.generationInfo).toBeUndefined();
      expect(messages[2]?.generationInfo).toBeUndefined();
    });
  });

  test("preserves generationInfo and promptInfo across message list, page, branch graph, and snapshot export", async () => {
    await withSqlStorage(
      driver,
      async (storage) => {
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
          (item) => item.chatId === HYDRATED_MESSAGE.chatId,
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
          (item) => item.chatId === HYDRATED_MESSAGE.chatId,
        );
        expectFullMessageMetadata(snapshotMessage);
      },
      "risuai-message-hydration-test-",
    );
  });
});
