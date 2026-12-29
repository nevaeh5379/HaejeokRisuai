import { describe, expect, it } from "vitest";
import {
  fromLegacyMessage,
  normalizeDisabledValue,
  normalizeMessageStatusFields,
  portableMessageCodec,
  readMessageIdentity,
  toPortableMessage,
} from "@risuai/protocol/domain/messageCodec.ts";
import type { Message } from "@risuai/protocol/domain/database.ts";

describe("portableMessageCodec decode", () => {
  it("decodes legacy chatId payloads into normalized domain messages", () => {
    const decoded = portableMessageCodec.decode({
      role: "char",
      data: "Hello",
      chatId: "msg-legacy-1",
      saying: "Alice",
      time: 123456,
    });

    expect(decoded).toEqual({
      id: "msg-legacy-1",
      role: "char",
      data: "Hello",
      saying: "Alice",
      time: 123456,
      otherUser: false,
      disabled: false,
      isComment: false,
    });
    expect("chatId" in decoded).toBe(false);
  });

  it("prefers non-empty canonical id over legacy chatId when both exist", () => {
    const decoded = portableMessageCodec.decode({
      role: "user",
      data: "Hi",
      id: "msg-new",
      chatId: "msg-old",
      disabled: "allBefore",
      otherUser: true,
      isComment: true,
    });

    expect(decoded).toEqual({
      id: "msg-new",
      role: "user",
      data: "Hi",
      disabled: "allBefore",
      otherUser: true,
      isComment: true,
    });
  });

  it("falls back to chatId when id is empty and preserves unknown fields", () => {
    const decoded = portableMessageCodec.decode({
      role: "char",
      data: "Text",
      id: "",
      chatId: "msg-fallback",
      customMeta: "keep-me",
    });

    expect(decoded.id).toBe("msg-fallback");
    expect(decoded.customMeta).toBe("keep-me");
  });
});

describe("portableMessageCodec encode and helpers", () => {
  it("encodes domain messages to portable chatId wire shape and round-trips", () => {
    const domain: Message = {
      id: "msg-42",
      role: "char",
      data: "Round trip",
      saying: "Bob",
      otherUser: false,
      disabled: "allBefore",
      isComment: true,
    };

    const encoded = portableMessageCodec.encode(domain);
    expect(encoded).toEqual({
      chatId: "msg-42",
      role: "char",
      data: "Round trip",
      saying: "Bob",
      otherUser: false,
      disabled: "allBefore",
      isComment: true,
    });
    expect("id" in encoded).toBe(false);
    expect(portableMessageCodec.decode(encoded)).toEqual(domain);
    expect(toPortableMessage(domain)).toEqual(encoded);
  });
});

describe("messageCodec helpers", () => {
  it("converts typed LegacyMessage snapshots with fallback id and defaults", () => {
    expect(
      fromLegacyMessage(
        { role: "user", data: "Prompt" },
        "fallback-1",
        { otherUser: true, disabled: "allBefore", isComment: false },
      ),
    ).toEqual({
      id: "fallback-1",
      role: "user",
      data: "Prompt",
      otherUser: true,
      disabled: "allBefore",
      isComment: false,
    });

    expect(
      fromLegacyMessage(
        { role: "char", data: "Reply", chatId: "legacy-9", disabled: true },
        "fallback-2",
      ),
    ).toEqual({
      id: "legacy-9",
      role: "char",
      data: "Reply",
      otherUser: false,
      disabled: true,
      isComment: false,
    });
  });

  it("extracts non-empty identity and normalizes status helpers", () => {
    expect(readMessageIdentity({ id: "a", chatId: "b" })).toBe("a");
    expect(readMessageIdentity({ id: "", chatId: "b" })).toBe("b");
    expect(readMessageIdentity({ id: "", chatId: "" })).toBeUndefined();
    expect(readMessageIdentity(null)).toBeUndefined();

    expect(normalizeDisabledValue(true)).toBe(true);
    expect(normalizeDisabledValue("allBefore")).toBe("allBefore");
    expect(normalizeDisabledValue("invalid")).toBe(false);

    expect(normalizeMessageStatusFields({})).toEqual({
      otherUser: false,
      disabled: false,
      isComment: false,
    });
  });
});
