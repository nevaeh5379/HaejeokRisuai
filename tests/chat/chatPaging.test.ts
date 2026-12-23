import { describe, expect, it, vi } from "vitest";
import { LastMessageIdCbsFunction } from "../../frontend/ts/cbs/functions/chat/lastMessageId";
import { CbsContext } from "../../frontend/ts/cbs/context";
import { defaultCBSRegisterArg, type matcherArg } from "../../frontend/ts/cbs/types";
import {
  getAbsoluteChatMessageIndex,
  getInitialChatLoadPages,
} from "../../frontend/ts/chat/chatLoadPages";
import { resolveLoadWindow } from "../../frontend/ts/chatRender/renderSignature";
import {
  compactChatMessages,
  registerChatCompactionHandler,
} from "../../frontend/ts/storage/sql/chatMemoryControl";
import {
  activeSelection,
  selectChat,
} from "../../frontend/ts/storage/sql/activeSelection.svelte";
import {
  messagesQueryCache,
  messagesSqlCache,
} from "../../frontend/ts/storage/sql/chatScreenQueryCaches";
import { notifyStorageChanged } from "../../frontend/ts/storage/sql/storageEvents.svelte";

describe("chat message paging window and compaction", () => {
  it("computes absolute indexes and paged load windows accurately", () => {
    expect(getAbsoluteChatMessageIndex(0, 40)).toBe(40);
    expect(getAbsoluteChatMessageIndex(11, 40)).toBe(51);
    expect(getAbsoluteChatMessageIndex(-1, 40)).toBe(-1);

    expect(
      resolveLoadWindow(12, {
        loadPages: 12,
        renderFromBeginning: false,
        hideButtons: false,
        foldedIndex: -1,
      }),
    ).toEqual({ loadStart: 11, loadEnd: 0 });

    expect(
      resolveLoadWindow(20, {
        loadPages: 12,
        renderFromBeginning: false,
        hideButtons: false,
        foldedIndex: 15,
      }),
    ).toEqual({ loadStart: 15, loadEnd: 3 });

    expect(getInitialChatLoadPages({ lowSpecMode: true })).toBe(4);
    expect(getInitialChatLoadPages({ chatLoadInitialPages: 7 })).toBe(7);
  });

  it("invokes registered compaction handlers only for the active chat", () => {
    const previousChatId = activeSelection.chatId;
    const handler = vi.fn<(chatId: string) => void>();
    const unregister = registerChatCompactionHandler(handler);
    try {
      selectChat("chat-active");
      compactChatMessages("chat-other");
      expect(handler).not.toHaveBeenCalled();

      compactChatMessages("chat-active");
      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler).toHaveBeenCalledWith("chat-active");
    } finally {
      unregister();
      selectChat(previousChatId);
    }
  });
});

describe("chat message paging cache and CBS offsets", () => {

  it("keys paged message cache per window and invalidates on message mutation", async () => {
    const previousChatId = activeSelection.chatId;
    try {
      selectChat("chat-paged");
      let windowKey = "page:12";
      const adapter = messagesSqlCache(() => windowKey);
      const loader = vi.fn(async () => ({
        messages: [],
        offset: 88,
        total: 100,
        hasMore: true,
      }));

      const tags12 =
        typeof adapter.tags === "function" ? adapter.tags() : adapter.tags;
      await adapter.store.get(adapter.key(), { tags: tags12, load: loader });
      await adapter.store.get(adapter.key(), { tags: tags12, load: loader });
      expect(loader).toHaveBeenCalledTimes(1);

      windowKey = "page:20";
      const tags20 =
        typeof adapter.tags === "function" ? adapter.tags() : adapter.tags;
      await adapter.store.get(adapter.key(), { tags: tags20, load: loader });
      expect(loader).toHaveBeenCalledTimes(2);

      notifyStorageChanged("message");
      await adapter.store.get(adapter.key(), { tags: tags20, load: loader });
      expect(loader).toHaveBeenCalledTimes(3);
    } finally {
      messagesQueryCache.clear();
      selectChat(previousChatId);
    }
  });

  it("offsets {{lastmessageid}} by messageOffset for partially loaded chats", () => {
    const fn = new LastMessageIdCbsFunction();
    const context = new CbsContext({
      ...defaultCBSRegisterArg,
      getActiveChat: () => ({
        id: "chat-1",
        characterId: "char-1",
        position: 0,
        note: "",
        name: "Paged Chat",
        localLore: [],
        messageOffset: 40,
        message: [
          { role: "user", data: "hi" },
          { role: "char", data: "hello" },
        ],
      }),
    });
    const arg: matcherArg = {
      chatID: 0,
      db: { language: "en" },
      chara: null,
      rmVar: false,
      cbsConditions: {},
    };
    expect(fn.execute(context, "", arg, [], null)).toBe("41");
  });
});
