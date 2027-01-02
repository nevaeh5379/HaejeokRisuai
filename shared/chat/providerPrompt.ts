import type { OpenAIChat } from "./types.ts";

import type { LLMFlagValue } from "../protocol/modelFlags.ts";
import type { LLMFormatValue } from "../protocol/modelFormat.ts";

import { LLM_FLAGS } from "../protocol/modelFlags.ts";
import { LLM_FORMATS } from "../protocol/modelFormat.ts";

export interface ProviderPromptFormatOptions {
  systemContentReplacement?: string;
  systemRoleReplacement?: string;
  ensureUserEndOnContinue?: boolean;
}

const CONTINUE_PROMPT_CONTENT = "[Continue the last response]";
const CONTINUE_TAIL_MAX_CHARS = 120;

const NON_CHAT_TURN_FORMATS: ReadonlySet<LLMFormatValue> = new Set([
  LLM_FORMATS.OpenAILegacyInstruct,
  LLM_FORMATS.AnthropicLegacy,
  LLM_FORMATS.NovelList,
  LLM_FORMATS.NovelAI,
  LLM_FORMATS.OobaLegacy,
  LLM_FORMATS.Ooba,
  LLM_FORMATS.Kobold,
  LLM_FORMATS.Horde,
  LLM_FORMATS.Echo,
  LLM_FORMATS.NanoGPTLegacy,
]);

function requiresUserTurnOnContinue(
  format: LLMFormatValue,
  flags: readonly LLMFlagValue[],
): boolean {
  return (
    !NON_CHAT_TURN_FORMATS.has(format) && !flags.includes(LLM_FLAGS.hasPrefill)
  );
}

function extractLastAssistantTail(
  messages: readonly OpenAIChat[],
): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role !== "assistant" || typeof message.content !== "string") {
      continue;
    }
    const trimmed = message.content.trimEnd();
    if (!trimmed) continue;
    if (trimmed.length > CONTINUE_TAIL_MAX_CHARS) {
      return `...${trimmed.slice(-CONTINUE_TAIL_MAX_CHARS)}`;
    }
    return trimmed;
  }
  return null;
}

function buildContinuePromptContent(messages: readonly OpenAIChat[]): string {
  const tail = extractLastAssistantTail(messages);
  const lines = [
    "[System Note: Your previous assistant message was cut off mid-response and your next output will be appended directly to its end.",
    "Continue seamlessly from the exact point where it stopped.",
    "- Do NOT repeat, paraphrase, or restart any already-written text.",
    "- Do NOT start a new turn or new scene, and do NOT re-output any turn-start headers, status bars, timestamps, metadata, or format prefixes/wrappers.",
    "- Output ONLY the remaining continuation text immediately following the cut-off point.]",
  ];
  if (tail) {
    lines.splice(
      2,
      0,
      `Cut-off ending (do NOT repeat this text; resume immediately after it): "${tail}"`,
    );
  }
  return lines.join("\n");
}

function cloneMessage(message: OpenAIChat): OpenAIChat {
  return {
    ...message,
    multimodals: message.multimodals ? [...message.multimodals] : undefined,
    thoughts: message.thoughts ? [...message.thoughts] : undefined,
  };
}

function mergeMessage(target: OpenAIChat, source: OpenAIChat): void {
  target.content += `\n${source.content}`;
  if (source.multimodals?.length) {
    target.multimodals ??= [];
    target.multimodals.push(...source.multimodals);
  }
  if (source.thoughts?.length) {
    target.thoughts ??= [];
    target.thoughts.push(...source.thoughts);
  }
  if (source.cachePoint) target.cachePoint = true;
}

function extractLeadingSystemPrompt(
  messages: OpenAIChat[],
  flags: readonly LLMFlagValue[],
): OpenAIChat | null {
  if (
    flags.includes(LLM_FLAGS.hasFullSystemPrompt) ||
    !flags.includes(LLM_FLAGS.hasFirstSystemPrompt)
  ) {
    return null;
  }

  // The first run of system messages becomes the system prompt, even when
  // user or model turns come before it.
  let systemPrompt: OpenAIChat | null = null;
  const start = messages.findIndex((message) => message.role === "system");
  while (start >= 0 && messages[start].role === "system") {
    const current = messages.splice(start, 1)[0];
    if (systemPrompt) systemPrompt.content += `\n\n${current.content}`;
    else systemPrompt = current;
  }
  return systemPrompt;
}

function relabelSystemMessages(
  messages: OpenAIChat[],
  options: ProviderPromptFormatOptions,
): void {
  for (const message of messages) {
    if (message.role !== "system") continue;
    message.content = options.systemContentReplacement
      ? options.systemContentReplacement.replace("{{slot}}", message.content)
      : `system: ${message.content}`;
    message.role =
      options.systemRoleReplacement === "assistant" ? "assistant" : "user";
  }
}

function mergeConsecutiveRoleMessages(messages: OpenAIChat[]): OpenAIChat[] {
  const merged: OpenAIChat[] = [];
  for (const message of messages) {
    const previous = merged.at(-1);
    if (previous && previous.role === message.role) {
      mergeMessage(previous, message);
    } else merged.push(message);
  }
  return merged;
}

function prependUserPlaceholderIfNeeded(
  messages: OpenAIChat[],
  flags: readonly LLMFlagValue[],
): OpenAIChat[] {
  if (!flags.includes(LLM_FLAGS.mustStartWithUserInput)) return messages;
  if (messages.length > 0 && messages[0].role === "user") return messages;
  return [{ role: "user", content: " " }, ...messages];
}

function formatProviderMessages(
  formated: OpenAIChat[],
  flags: readonly LLMFlagValue[],
  options: ProviderPromptFormatOptions = {},
): OpenAIChat[] {
  const messages = formated.map(cloneMessage);
  const systemPrompt = extractLeadingSystemPrompt(messages, flags);
  if (!flags.includes(LLM_FLAGS.hasFullSystemPrompt)) {
    relabelSystemMessages(messages, options);
  }

  let result = flags.includes(LLM_FLAGS.requiresAlternateRole)
    ? mergeConsecutiveRoleMessages(messages)
    : messages;
  result = prependUserPlaceholderIfNeeded(result, flags);

  if (
    options.ensureUserEndOnContinue &&
    !flags.includes(LLM_FLAGS.hasPrefill) &&
    result.length > 0
  ) {
    const lastMessage = result[result.length - 1];
    if (
      lastMessage.role === "system" &&
      typeof lastMessage.content === "string" &&
      lastMessage.content.trim() === CONTINUE_PROMPT_CONTENT
    ) {
      const continueContent = buildContinuePromptContent(result);
      if (
        flags.includes(LLM_FLAGS.requiresAlternateRole) &&
        result.length >= 2 &&
        result[result.length - 2].role === "user"
      ) {
        mergeMessage(result[result.length - 2], {
          ...lastMessage,
          content: continueContent,
        });
        result.pop();
      } else {
        lastMessage.role = "user";
        lastMessage.content = continueContent;
      }
    } else if (lastMessage.role !== "user") {
      result.push({
        role: "user",
        content: buildContinuePromptContent(result),
      });
    }
  }

  if (systemPrompt) result.unshift(systemPrompt);
  return result;
}

export {
  CONTINUE_PROMPT_CONTENT,
  buildContinuePromptContent,
  formatProviderMessages,
  requiresUserTurnOnContinue,
};