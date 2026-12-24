import { describe, expect, it } from "vitest";
import {
  buildContextUsageSegments,
  classifyChatHistoryPrompt,
  createContextPromptBuckets,
  formatCompactTokenCount,
  getContextBreakdownTotal,
  tokenizeContextBuckets,
} from "./contextUsage";

describe("contextUsage", () => {
  it("classifies chat history prompts into memory, lorebook, and chat", () => {
    expect(
      classifyChatHistoryPrompt({
        role: "system",
        content: "summary",
        memo: "hypaMemory",
      }),
    ).toBe("memory");

    expect(
      classifyChatHistoryPrompt({
        role: "system",
        content: "summary",
        memo: "supaMemory",
      }),
    ).toBe("memory");

    expect(
      classifyChatHistoryPrompt({
        role: "system",
        content: "depth lore",
      }),
    ).toBe("lorebook");

    expect(
      classifyChatHistoryPrompt(
        {
          role: "user",
          content: "last message",
        },
        false,
      ),
    ).toBe("chat");

    expect(
      classifyChatHistoryPrompt({
        role: "user",
        content: "hello",
        removable: true,
      }),
    ).toBe("chat");
  });

  it("tokenizes populated buckets and sums totals", async () => {
    const buckets = createContextPromptBuckets();
    buckets.prompt.push({ role: "system", content: "sys" });
    buckets.persona.push({ role: "system", content: "persona" });
    buckets.description.push({ role: "system", content: "desc" });
    buckets.lorebook.push({ role: "system", content: "lore" });
    buckets.memory.push({ role: "system", content: "mem" });
    buckets.chat.push({ role: "user", content: "hello" });

    const tokenizer = {
      async tokenizeChats(chats: Array<{ content: string }>) {
        return chats.reduce((sum, item) => sum + item.content.length * 10, 0);
      },
    };

    const breakdown = await tokenizeContextBuckets(buckets, tokenizer);
    expect(breakdown).toEqual({
      prompt: 30,
      persona: 70,
      description: 40,
      lorebook: 40,
      memory: 30,
      chat: 50,
    });
    expect(getContextBreakdownTotal(breakdown)).toBe(260);
  });

  it("formats compact remaining token counts", () => {
    expect(formatCompactTokenCount(36929)).toBe("36.9k");
    expect(formatCompactTokenCount(1000)).toBe("1.0k");
    expect(formatCompactTokenCount(842)).toBe("842");
    expect(formatCompactTokenCount(-50)).toBe("0");
  });

  it("builds normalized segments within 100% even when over maxContext", () => {
    const breakdown = {
      prompt: 3918,
      persona: 2962,
      description: 1176,
      lorebook: 4933,
      memory: 7901,
      chat: 8181,
    };
    const segments = buildContextUsageSegments(breakdown, 66000);
    const totalPct = segments.reduce((sum, seg) => sum + seg.percent, 0);
    expect(totalPct).toBeCloseTo((29071 / 66000) * 100, 3);

    const overSegments = buildContextUsageSegments(breakdown, 10000);
    const overTotalPct = overSegments.reduce((sum, seg) => sum + seg.percent, 0);
    expect(overTotalPct).toBeCloseTo(100, 3);
  });
});
