import type { OpenAIChat } from "./types.ts";

import type { LLMFlagValue } from "../protocol/modelFlags.ts";

import { LLM_FLAGS } from "../protocol/modelFlags.ts";

export interface ProviderPromptFormatOptions {
  systemContentReplacement?: string;
  systemRoleReplacement?: string;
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

  if (systemPrompt) result.unshift(systemPrompt);
  return result;
}

export { formatProviderMessages };