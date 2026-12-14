import type { OpenAIChat } from "./types.ts";

import type { LLMFlagValue } from "../protocol/modelFlags.ts";
import type { LLMFormatValue } from "../protocol/modelFormat.ts";

export interface ProviderPromptFormatOptions {
  systemContentReplacement?: string;
  systemRoleReplacement?: string;
  ensureUserEndOnContinue?: boolean;
}
("use strict");

import { LLM_FLAGS } from "../protocol/modelFlags.ts";
import { LLM_FORMATS } from "../protocol/modelFormat.ts";

const CONTINUE_PROMPT_CONTENT = "[Continue the last response]";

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

function cloneMessage(message?: any): any {
  return {
    ...message,
    multimodals: message.multimodals ? [...message.multimodals] : undefined,
    thoughts: message.thoughts ? [...message.thoughts] : undefined,
  };
}

function mergeMessage(target?: any, source?: any): any {
  target.content += `\n${source.content}`;
  if (source.multimodals?.length) {
    target.multimodals ||= [];
    target.multimodals.push(...source.multimodals);
  }
  if (source.thoughts?.length) {
    target.thoughts ||= [];
    target.thoughts.push(...source.thoughts);
  }
  if (source.cachePoint) target.cachePoint = true;
}

function formatProviderMessages(
  formated: OpenAIChat[],
  flags: readonly LLMFlagValue[],
  options?: ProviderPromptFormatOptions,
): OpenAIChat[];
function formatProviderMessages(
  formated?: any,
  flags?: any,
  options: any = {},
): any {
  let messages: any = formated.map(cloneMessage);
  let systemPrompt: any = null;

  if (!flags.includes(LLM_FLAGS.hasFullSystemPrompt)) {
    if (flags.includes(LLM_FLAGS.hasFirstSystemPrompt)) {
      // The first run of system messages becomes the system prompt, even when
      // user or model turns come before it.
      const start: any = messages.findIndex(
        (message: any) => message.role === "system",
      );
      while (start >= 0 && messages[start]?.role === "system") {
        const current: any = messages.splice(start, 1)[0];
        if (systemPrompt) systemPrompt.content += `\n\n${current.content}`;
        else systemPrompt = current;
      }
    }

    for (const message of messages) {
      if (message.role !== "system") continue;
      message.content = options.systemContentReplacement
        ? options.systemContentReplacement.replace("{{slot}}", message.content)
        : `system: ${message.content}`;
      message.role = options.systemRoleReplacement || "user";
    }
  }

  if (flags.includes(LLM_FLAGS.requiresAlternateRole)) {
    const alternated: any = [];
    for (const message of messages) {
      const previous: any = alternated.at(-1);
      if (previous && previous.role === message.role)
        mergeMessage(previous, message);
      else alternated.push(message);
    }
    messages = alternated;
  }

  if (flags.includes(LLM_FLAGS.mustStartWithUserInput)) {
    if (messages.length === 0 || messages[0].role !== "user") {
      messages.unshift({ role: "user", content: " " });
    }
  }

  if (
    options.ensureUserEndOnContinue &&
    !flags.includes(LLM_FLAGS.hasPrefill) &&
    messages.length > 0
  ) {
    const lastMessage = messages[messages.length - 1];
    if (
      lastMessage.role === "system" &&
      typeof lastMessage.content === "string" &&
      lastMessage.content.trim() === CONTINUE_PROMPT_CONTENT
    ) {
      if (
        flags.includes(LLM_FLAGS.requiresAlternateRole) &&
        messages.length >= 2 &&
        messages[messages.length - 2].role === "user"
      ) {
        mergeMessage(messages[messages.length - 2], lastMessage);
        messages.pop();
      } else {
        lastMessage.role = "user";
      }
    } else if (lastMessage.role !== "user") {
      messages.push({
        role: "user",
        content: CONTINUE_PROMPT_CONTENT,
      });
    }
  }

  if (systemPrompt) messages.unshift(systemPrompt);
  return messages;
}

export {
  CONTINUE_PROMPT_CONTENT,
  formatProviderMessages,
  requiresUserTurnOnContinue,
};
