import { describe, expect, it, vi } from "vitest";
import { presetSchema } from "@risuai/protocol/domain/presetSchema.ts";
import {
  adjustBreakdownForTrimmedPlan,
  buildContextUsageSegments,
  classifyChatHistoryPrompt,
  createContextPromptBuckets,
  estimateFromLatestBreakdownAnchor,
  formatCompactTokenCount,
  getContextBreakdownTotal,
  tokenizeContextBuckets,
} from "./contextUsage";
import { formatPromptForRequest } from "./promptTemplate";
import { createBlankChar } from "../../character/defaults";

vi.mock("../scripts/scripts", () => ({
  risuChatParser: (text: string) => text,
}));

const lengthTimesTenTokenizer = {
  tokenizeChats(chats: Array<{ content: string }>) {
    return Promise.resolve(
      chats.reduce((sum, item) => sum + item.content.length * 10, 0),
    );
  },
};

function createSystemMergeTemplateContext() {
  return {
    currentChar: createBlankChar(),
    unformated: {
      main: [],
      jailbreak: [],
      chats: [
        { role: "user" as const, content: "HELLO_USER", removable: true },
        { role: "assistant" as const, content: "HELLO_BOT", removable: true },
      ],
      lorebook: [
        { role: "system" as const, content: "LORE_ONE" },
        { role: "system" as const, content: "LORE_TWO" },
      ],
      globalNote: [],
      authorNote: [],
      lastChat: [],
      description: [{ role: "system" as const, content: "CHAR_DESC" }],
      postEverything: [],
      personaPrompt: [{ role: "system" as const, content: "USER_PERSONA" }],
    },
    usingPromptTemplate: true,
    positionParser: (text: string) => text,
    getDescriptionPrompts: () => [
      { role: "system" as const, content: "CHAR_DESC" },
    ],
    chatTarget: { characterId: "char-1", chatId: "chat-1" },
    generation: { suppressTriggers: true },
    runtime: {
      preset: presetSchema.parse({ aiModel: "claude-3-5-sonnet" }),
      jailbreakToggle: false,
      chainOfThought: false,
      additionalPrompt: "",
      descriptionPrefix: "",
      illustration: undefined,
      useChatIllustrations: false,
      promptInfoInsideChat: false,
      promptTextInfoInsideChat: false,
      automaticCachePoint: false,
    },
  };
}

describe("contextUsage classification and formatting", () => {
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
      classifyChatHistoryPrompt({ role: "system", content: "depth lore" }),
    ).toBe("lorebook");
    expect(
      classifyChatHistoryPrompt({ role: "user", content: "last message" }, false),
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

    const breakdown = await tokenizeContextBuckets(
      buckets,
      lengthTimesTenTokenizer,
    );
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
});

describe("contextUsage segments", () => {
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

describe("contextUsage bucket isolation and plan trimming", () => {
  it("does not double-count merged system prompts in category buckets", async () => {
    const buckets = createContextPromptBuckets();
    const formated = await formatPromptForRequest({
      promptTemplate: [
        { type: "plain", text: "MAIN_PROMPT", role: "system", type2: "main" },
        { type: "plain", text: "   ", role: "system", type2: "normal" },
        { type: "persona" },
        { type: "description" },
        { type: "lorebook" },
        { type: "chat", rangeStart: 0, rangeEnd: "end" },
      ],
      context: createSystemMergeTemplateContext(),
      memories: [],
      hasCachePoint: false,
      promptInfo: {},
      categoryBuckets: buckets,
    });

    expect(formated[0].role).toBe("system");
    expect(formated[0].content).toContain("MAIN_PROMPT");
    expect(formated[0].content).toContain("LORE_TWO");
    expect(buckets.prompt.map((item) => item.content)).toEqual(["MAIN_PROMPT"]);
    expect(buckets.persona.map((item) => item.content)).toEqual(["USER_PERSONA"]);
    expect(buckets.description.map((item) => item.content)).toEqual(["CHAR_DESC"]);
    expect(buckets.lorebook.map((item) => item.content)).toEqual([
      "LORE_ONE",
      "LORE_TWO",
    ]);
    expect(buckets.chat.map((item) => item.content)).toEqual([
      "HELLO_USER",
      "HELLO_BOT",
    ]);
  });

  it("subtracts trimmed removable chat tokens from context breakdown", async () => {
    const adjusted = await adjustBreakdownForTrimmedPlan({
      breakdown: {
        prompt: 500,
        persona: 100,
        description: 200,
        lorebook: 300,
        memory: 400,
        chat: 1000,
      },
      formated: [
        { role: "system", content: "sys" },
        { role: "user", content: "old-msg", removable: true },
        { role: "assistant", content: "recent-msg", removable: true },
      ],
      keptIndexes: [0, 2],
      tokenizer: lengthTimesTenTokenizer,
    });
    expect(adjusted.chat).toBe(930);
    expect(adjusted.prompt).toBe(500);
  });
});

describe("contextUsage anchored live estimation", () => {
  it("preserves exact non-chat breakdown when a user turn is appended", async () => {
    const result = await estimateFromLatestBreakdownAnchor({
      messages: [
        {
          role: "char",
          data: "assistant reply",
          generationInfo: {
            maxContext: 75000,
            contextBreakdown: {
              prompt: 8123,
              persona: 1950,
              description: 837,
              lorebook: 16435,
              memory: 0,
              chat: 13422,
            },
          },
        },
        {
          role: "user",
          data: "new user turn",
        },
      ],
      maxContext: 75000,
      maxResponse: 33000,
      tokenizeText: (text) => Promise.resolve(text.length * 10),
    });

    expect(result?.source).toBe("estimated");
    expect(result?.reservedOutputTokens).toBe(33000);
    expect(result?.breakdown.prompt).toBe(8123);
    expect(result?.breakdown.lorebook).toBe(16435);
    expect(result?.breakdown.chat).toBeGreaterThan(13422);
    expect(result?.breakdown.chat).toBeLessThanOrEqual(75000 - 33000 - 27345);
  });
});
