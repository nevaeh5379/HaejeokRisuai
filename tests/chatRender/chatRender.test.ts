import { describe, expect, it, vi } from "vitest";
import {
  messageRenderKey,
  resolveLoadWindow,
  sameRenderSignature,
} from "../../frontend/ts/chatRender/renderSignature";
import { DisplayReloadController } from "../../frontend/ts/chatRender/displayController.svelte";
import {
  diffChatUpdate,
  snapshotChatFields,
} from "../../frontend/ts/storage/sql/character/chatPatchDiff";
import type { RenderSignature } from "../../frontend/ts/chatRender/types";

describe("chatRender/renderSignature", () => {
  const baseSignature: RenderSignature = {
    data: "Hello world",
    idx: 0,
    scriptIdx: 0,
    role: "char",
    name: "Aria",
    largePortrait: false,
    disabled: false,
    hideButtons: false,
    isComment: false,
    activeStreaming: false,
    rerollIcon: true,
    generationInfo: undefined,
  };

  it("prefers message.chatId for render keys and falls back to index", () => {
    expect(
      messageRenderKey({ role: "char", data: "hi", chatId: "msg-1" }, 3),
    ).toBe("message:msg-1");
    expect(messageRenderKey({ role: "user", data: "yo" }, 3)).toBe("index:3");
  });

  it("compares render signatures structurally without reload pointers", () => {
    expect(sameRenderSignature(baseSignature, { ...baseSignature })).toBe(true);
    expect(
      sameRenderSignature(baseSignature, {
        ...baseSignature,
        data: "Updated",
      }),
    ).toBe(false);
    expect(
      sameRenderSignature(baseSignature, {
        ...baseSignature,
        generationInfo: { model: "gpt-test" },
      }),
    ).toBe(false);
  });

  it("resolves load windows for normal, from-beginning, and folded modes", () => {
    expect(resolveLoadWindow(50, 20, false, false, -1)).toEqual({
      loadStart: 49,
      loadEnd: 30,
    });
    expect(resolveLoadWindow(50, 20, true, false, -1)).toEqual({
      loadStart: 19,
      loadEnd: 0,
    });
    expect(resolveLoadWindow(50, 20, false, false, 25)).toEqual({
      loadStart: 25,
      loadEnd: 5,
    });
    expect(resolveLoadWindow(50, 20, false, true, 25)).toEqual({
      loadStart: 49,
      loadEnd: 30,
    });
  });
});

describe("chatRender/DisplayReloadController", () => {
  it("increments scriptCacheRevision and revision, resets cache, and notifies listeners", () => {
    const resetCache = vi.fn();
    const controller = new DisplayReloadController(resetCache);
    const listener = vi.fn();
    const unsubscribe = controller.onReload(listener);

    expect(controller.revision).toBe(0);
    expect(controller.scriptCacheRevision).toBe(0);

    controller.reload();

    expect(controller.scriptCacheRevision).toBe(1);
    expect(controller.revision).toBe(1);
    expect(resetCache).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    controller.reload();

    expect(controller.revision).toBe(2);
    expect(controller.scriptCacheRevision).toBe(2);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("chatPatchDiff", () => {
  it("returns null when no mutable fields changed and ignores read-only metadata", () => {
    const original = {
      id: "chat-1",
      characterId: "char-1",
      position: 0,
      note: "keep",
      name: "Chat 1",
      localLore: [],
      scriptstate: { hp: 10 },
    };
    const before = snapshotChatFields(original);
    const after = {
      ...original,
      id: "chat-1",
      position: 99,
    };

    expect(diffChatUpdate(before, after)).toBeNull();
  });

  it("captures only mutated fields even when scriptstate is mutated in place", () => {
    const liveChat = {
      id: "chat-1",
      characterId: "char-1",
      position: 0,
      note: "keep",
      name: "Chat 1",
      localLore: [],
      scriptstate: { hp: 10, mp: 5 },
    };
    const before = snapshotChatFields(liveChat);

    liveChat.scriptstate.hp = 20;

    expect(diffChatUpdate(before, liveChat)).toEqual({
      scriptstate: { hp: 20, mp: 5 },
    });
  });
});
