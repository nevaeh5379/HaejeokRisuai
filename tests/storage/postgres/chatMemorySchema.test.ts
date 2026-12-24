// @vitest-environment node
import { describe, expect, it } from "vitest";
import { rebuild } from "../../../drivers/postgres/utils/chat.ts";

describe("postgres chat memory schemas", () => {
  it("accepts null legacy first-message markers in hypaV3Data and hypaV2Data", () => {
    const projected = rebuild(
      { id: "chat-1" },
      ["hypaV3Data", "hypaV2Data"],
      {
        memory: [
          {
            chat_id: "chat-1",
            memory_type: "hypa-v3",
            payload: {
              summaries: [
                {
                  text: "s1",
                  chatMemos: [null, "memo-1"],
                  isImportant: false,
                },
              ],
            },
          },
          {
            chat_id: "chat-1",
            memory_type: "hypa-v2",
            payload: {
              lastMainChunkID: 0,
              mainChunks: [
                {
                  id: 0,
                  text: "c1",
                  chatMemos: [null, "memo-1"],
                  lastChatMemo: null,
                },
              ],
              chunks: [],
            },
          },
        ],
      },
    );

    expect(projected.hypaV3Data?.summaries[0]?.chatMemos).toEqual([
      null,
      "memo-1",
    ]);
    expect(projected.hypaV2Data?.mainChunks[0]?.chatMemos).toEqual([
      null,
      "memo-1",
    ]);
    expect(projected.hypaV2Data?.mainChunks[0]?.lastChatMemo).toBeNull();
  });
});
