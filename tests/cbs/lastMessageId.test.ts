import { afterEach, describe, expect, it } from "vitest";
import {
  risuChatParser,
  syncActiveParserRoom,
} from "../../frontend/ts/parser/parser.svelte";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { Message } from "@risuai/protocol/domain/database.ts";

const makeChat = (id = "chat-1"): ChatFields => ({
  id,
  characterId: "char-1",
  position: 0,
  note: "",
  name: "Test Chat",
  localLore: [],
});

const makeMessages = (texts: string[]): Message[] =>
  texts.map((data, index) => ({
    id: `msg-${index}`,
    role: index % 2 === 0 ? "user" : "char",
    data,
    disabled: false,
    otherUser: false,
    isComment: false,
  }));

describe("CBS {{lastmessageid}} and active chat room resolution", () => {
  afterEach(() => {
    syncActiveParserRoom(null);
  });

  it("returns the 0-based last message index from synced active room", () => {
    syncActiveParserRoom({
      chat: makeChat("chat-1"),
      messages: makeMessages(["first", "second", "third"]),
    });

    expect(risuChatParser("{{lastmessageid}}")).toBe("2");
    expect(risuChatParser("{{lastmessageindex}}")).toBe("2");
    expect(risuChatParser("{{lastmessage}}")).toBe("third");
  });

  it("returns -1 when the synced active chat has no messages", () => {
    syncActiveParserRoom({
      chat: makeChat("chat-1"),
      messages: [],
    });

    expect(risuChatParser("{{lastmessageid}}")).toBe("-1");
  });

  it("prefers explicit messages passed to risuChatParser over synced room", () => {
    syncActiveParserRoom({
      chat: makeChat("chat-1"),
      messages: makeMessages(["only-one"]),
    });

    expect(
      risuChatParser("{{lastmessageid}}", {
        messages: makeMessages(["a", "b", "c", "d"]),
        chatTarget: { characterId: "char-1", chatId: "chat-other" },
      }),
    ).toBe("3");
  });

  it("returns empty string when chatTarget does not match synced chat and no messages were passed", () => {
    syncActiveParserRoom({
      chat: makeChat("chat-1"),
      messages: makeMessages(["first", "second"]),
    });

    expect(
      risuChatParser("{{lastmessageid}}", {
        chatTarget: { characterId: "char-1", chatId: "chat-other" },
      }),
    ).toBe("");
  });
});
