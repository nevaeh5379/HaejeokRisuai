import { describe, expect, it } from "vitest";
import {
  CONTINUE_PROMPT_CONTENT,
  buildContinuePromptContent,
  formatProviderMessages,
  requiresUserTurnOnContinue,
} from "@risuai/chat-core/providerPrompt.ts";
import { LLM_FLAGS } from "../../../../packages/protocol/modelFlags.ts";
import { LLM_FORMATS } from "../../../../packages/protocol/modelFormat.ts";

describe("provider prompt formatting", () => {
  it("merges leading system prompts without crashing on system-only input", () => {
    expect(
      formatProviderMessages(
        [
          { role: "system", content: "one" },
          { role: "system", content: "two" },
        ],
        [LLM_FLAGS.hasFirstSystemPrompt],
      ),
    ).toEqual([{ role: "system", content: "one\n\ntwo" }]);
  });

  it("takes the first system run as the system prompt after leading turns", () => {
    expect(
      formatProviderMessages(
        [
          { role: "assistant", content: "greeting" },
          { role: "user", content: "hi" },
          { role: "system", content: "one" },
          { role: "system", content: "two" },
          { role: "user", content: "next" },
          { role: "system", content: "late" },
        ],
        [LLM_FLAGS.hasFirstSystemPrompt],
      ),
    ).toEqual([
      { role: "system", content: "one\n\ntwo" },
      { role: "assistant", content: "greeting" },
      { role: "user", content: "hi" },
      { role: "user", content: "next" },
      { role: "user", content: "system: late" },
    ]);
  });

  it("replaces unsupported system messages with configured role and template", () => {
    expect(
      formatProviderMessages([{ role: "system", content: "rules" }], [], {
        systemContentReplacement: "SYS={{slot}}",
        systemRoleReplacement: "assistant",
      }),
    ).toEqual([{ role: "assistant", content: "SYS=rules" }]);
  });

  it("merges consecutive roles and preserves attached metadata", () => {
    const result = formatProviderMessages(
      [
        { role: "user", content: "a", cachePoint: false },
        { role: "user", content: "b", thoughts: ["t"], cachePoint: true },
      ],
      [LLM_FLAGS.hasFullSystemPrompt, LLM_FLAGS.requiresAlternateRole],
    );
    expect(result).toEqual([
      { role: "user", content: "a\nb", thoughts: ["t"], cachePoint: true },
    ]);
  });

  it("inserts a user message when required", () => {
    expect(
      formatProviderMessages(
        [{ role: "assistant", content: "hello" }],
        [LLM_FLAGS.hasFullSystemPrompt, LLM_FLAGS.mustStartWithUserInput],
      )[0],
    ).toEqual({ role: "user", content: " " });
  });

  it("identifies non-prefill chat-turn formats that require a trailing user turn on continue", () => {
    expect(
      requiresUserTurnOnContinue(LLM_FORMATS.Anthropic, [
        LLM_FLAGS.hasFirstSystemPrompt,
      ]),
    ).toBe(true);
    expect(
      requiresUserTurnOnContinue(LLM_FORMATS.GoogleCloud, [
        LLM_FLAGS.hasFirstSystemPrompt,
        LLM_FLAGS.requiresAlternateRole,
      ]),
    ).toBe(true);
    expect(
      requiresUserTurnOnContinue(LLM_FORMATS.OpenAICompatible, [
        LLM_FLAGS.hasFullSystemPrompt,
      ]),
    ).toBe(true);
    expect(
      requiresUserTurnOnContinue(LLM_FORMATS.Anthropic, [
        LLM_FLAGS.hasPrefill,
        LLM_FLAGS.hasFirstSystemPrompt,
      ]),
    ).toBe(false);
    expect(
      requiresUserTurnOnContinue(LLM_FORMATS.NovelAI, [
        LLM_FLAGS.hasFullSystemPrompt,
      ]),
    ).toBe(false);
    expect(requiresUserTurnOnContinue(LLM_FORMATS.Kobold, [])).toBe(false);
  });

  it("appends a user continue prompt with the cut-off tail when continuing on non-prefill models ending in assistant turn", () => {
    const input = [
      { role: "system" as const, content: "sys" },
      { role: "user" as const, content: "hi" },
      { role: "assistant" as const, content: "incomplete" },
    ];
    const result = formatProviderMessages(
      input,
      [LLM_FLAGS.hasFirstSystemPrompt, LLM_FLAGS.requiresAlternateRole],
      { ensureUserEndOnContinue: true },
    );
    expect(result).toEqual([
      { role: "system", content: "sys" },
      { role: "user", content: "hi" },
      { role: "assistant", content: "incomplete" },
      { role: "user", content: buildContinuePromptContent(input) },
    ]);
    expect(result[3].content).toContain('"incomplete"');
    expect(result[3].content).toContain("status bars");
    expect(result[3].content).toContain("Do NOT repeat");
  });

  it("truncates long assistant tails to 120 characters in the continue prompt", () => {
    const longContent = "a".repeat(200) + "ENDING_MARKER";
    const prompt = buildContinuePromptContent([
      { role: "assistant", content: longContent },
    ]);
    expect(prompt).toContain(`"...${longContent.slice(-120)}"`);
    expect(prompt).not.toContain(`"${longContent}"`);
  });

  it("keeps trailing assistant turn on continue when model supports prefill", () => {
    expect(
      formatProviderMessages(
        [
          { role: "user", content: "hi" },
          { role: "assistant", content: "incomplete" },
        ],
        [LLM_FLAGS.hasFirstSystemPrompt, LLM_FLAGS.hasPrefill],
        { ensureUserEndOnContinue: true },
      ),
    ).toEqual([
      { role: "user", content: "hi" },
      { role: "assistant", content: "incomplete" },
    ]);
  });

  it("does not duplicate the continue prompt if the conversation already ends with a user turn", () => {
    expect(
      formatProviderMessages(
        [
          { role: "user", content: "hi" },
          { role: "assistant", content: "incomplete" },
          { role: "user", content: CONTINUE_PROMPT_CONTENT },
        ],
        [LLM_FLAGS.hasFullSystemPrompt],
        { ensureUserEndOnContinue: true },
      ),
    ).toEqual([
      { role: "user", content: "hi" },
      { role: "assistant", content: "incomplete" },
      { role: "user", content: CONTINUE_PROMPT_CONTENT },
    ]);
  });

  it("converts a trailing system continue prompt to user role for full-system-prompt non-prefill models", () => {
    const input = [
      { role: "user" as const, content: "hi" },
      { role: "assistant" as const, content: "incomplete" },
      { role: "system" as const, content: CONTINUE_PROMPT_CONTENT },
    ];
    expect(
      formatProviderMessages(input, [LLM_FLAGS.hasFullSystemPrompt], {
        ensureUserEndOnContinue: true,
      }),
    ).toEqual([
      { role: "user", content: "hi" },
      { role: "assistant", content: "incomplete" },
      { role: "user", content: buildContinuePromptContent(input) },
    ]);
  });

  it("ensures a trailing user turn even when systemRoleReplacement maps system messages to assistant", () => {
    const expectedMergedAssistant = "incomplete\nsystem: post note";
    expect(
      formatProviderMessages(
        [
          { role: "user", content: "hi" },
          { role: "assistant", content: "incomplete" },
          { role: "system", content: "post note" },
        ],
        [LLM_FLAGS.requiresAlternateRole],
        {
          systemRoleReplacement: "assistant",
          ensureUserEndOnContinue: true,
        },
      ),
    ).toEqual([
      { role: "user", content: "hi" },
      { role: "assistant", content: expectedMergedAssistant },
      {
        role: "user",
        content: buildContinuePromptContent([
          { role: "assistant", content: expectedMergedAssistant },
        ]),
      },
    ]);
  });
});
