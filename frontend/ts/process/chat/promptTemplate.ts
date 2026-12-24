import type { MessagePresetInfo } from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
import { safeStructuredClone } from "../../util/polyfill";
import { prebuiltAssetCommand } from "../../util/util";
import { parseChatML } from "../../parser/chatML";
import { ChatTokenizer } from "../../tokenizer/tokenizer";
import type {
  PromptItem,
  PromptItemAuthorNote,
  PromptItemChat,
  PromptItemTyped,
  PromptRole,
} from "@risuai/protocol/domain/promptTypes.ts";
import { risuChatParser } from "../scripts/scripts";
import { runLuaEditTrigger } from "../lua";
import {
  generationOverride,
  type ChatGenerationOverrides,
} from "./generationContext";
import {
  applyPromptBlockRole,
  PROMPT_ROLE_TO_OPENAI,
  type PromptRuntimeSettings,
  type PromptSections,
} from "./promptSections";
import {
  classifyChatHistoryPrompt,
  type ContextPromptBuckets,
} from "./contextUsage";
import type { OpenAIChat } from "@risuai/chat-core/types.ts";

interface RenderContext {
  currentChar: character;
  unformated: PromptSections;
  usingPromptTemplate: boolean;
  positionParser: (text: string, location: string) => string;
  getDescriptionPrompts: (role?: PromptRole) => OpenAIChat[];
  chatTarget: ChatExecutionTarget;
  generation?: ChatGenerationOverrides;
  runtime: PromptRuntimeSettings;
}

interface RenderedCard {
  prompts: OpenAIChat[];
  promptInfo: OpenAIChat[];
}

function isCardEnabled(card: PromptItem, context: RenderContext) {
  if (
    card.type === "jailbreak" &&
    !generationOverride(
      context.generation,
      "jailbreakToggle",
      context.runtime.jailbreakToggle,
    )
  ) {
    return false;
  }
  if (card.type === "cot" && !context.runtime.chainOfThought) return false;
  return true;
}

function appendPromptInfo(
  promptInfo: OpenAIChat[],
  role: OpenAIChat["role"],
  content: string,
  context: RenderContext,
) {
  if (!content.trim()) return;
  promptInfo.push({
    role,
    content: risuChatParser(content, {
      chara: context.currentChar,
      chatTarget: context.chatTarget,
    }),
  });
}

interface FormatTypedPromptsInput {
  prompts: OpenAIChat[];
  role: PromptRole | undefined;
  innerFormat: string | undefined;
  location: string;
  context: RenderContext;
  capturePromptInfo: boolean;
  defaultText?: string;
  usePositionParser?: boolean;
}

function formatTypedPrompts(input: FormatTypedPromptsInput) {
  const {
    prompts,
    role,
    innerFormat,
    location,
    context,
    capturePromptInfo,
  } = input;
  applyPromptBlockRole(prompts, role);
  const promptInfo: OpenAIChat[] = [];
  if (!innerFormat || prompts.length === 0) return { prompts, promptInfo };
  const usePositionParser = input.usePositionParser ?? true;
  const defaultText = input.defaultText ?? "";

  for (const prompt of prompts) {
    const format = usePositionParser
      ? context.positionParser(innerFormat, location)
      : innerFormat;
    prompt.content = risuChatParser(format, {
      chara: context.currentChar,
      chatTarget: context.chatTarget,
    }).replace("{{slot}}", prompt.content || defaultText);
    if (capturePromptInfo) {
      appendPromptInfo(promptInfo, prompt.role, innerFormat, context);
    }
  }
  return { prompts, promptInfo };
}

function renderPlainCard(
  card: Extract<PromptItem, { type: "plain" | "jailbreak" | "cot" }>,
  context: RenderContext,
  capturePromptInfo: boolean,
): RenderedCard {
  const positionType = card.type === "plain" ? card.type2 : card.type;
  let content = context.positionParser(card.text, positionType);
  if (card.type2 === "globalNote") {
    if (context.currentChar.replaceGlobalNote) {
      content = context
        .positionParser(context.currentChar.replaceGlobalNote, positionType)
        .replaceAll("{{original}}", content);
    }

    if (
      context.currentChar.prebuiltAssetCommand &&
      !card.text.includes("{{//@customimageinstruction}}")
    ) {
      content += prebuiltAssetCommand;
    }
  }
  content = risuChatParser(content, {
    chara: context.currentChar,
    role: card.role,
    chatTarget: context.chatTarget,
  });

  const prompt: OpenAIChat = {
    role: PROMPT_ROLE_TO_OPENAI[card.role],
    content,
  };
  const promptInfo: OpenAIChat[] = [];
  if (capturePromptInfo && card.type2 !== "globalNote") {
    appendPromptInfo(promptInfo, prompt.role, prompt.content, context);
  }

  return { prompts: [prompt], promptInfo };
}

function normalizeChatRange(card: PromptItemChat, length: number) {
  let start = card.rangeStart;
  let end = card.rangeEnd === "end" ? length : card.rangeEnd;
  if (start === -1000) return { start: 0, end: length };
  if (start < 0) start = Math.max(0, length + start);
  if (end < 0) end = Math.max(0, length + end);
  return { start, end };
}

function systemizeChat(chats: OpenAIChat[]) {
  for (const chat of chats) {
    if (chat.role !== "user" && chat.role !== "assistant") continue;
    const attr = chat.attr ?? [];
    if (chat.name?.startsWith("example_")) {
      chat.content = `${chat.name}: ${chat.content}`;
    } else if (!attr.includes("nameAdded")) {
      chat.content = `${chat.role}: ${chat.content}`;
    }

    chat.role = "system";
    delete chat.memo;
    delete chat.name;
  }
  return chats;
}

function renderChatCard(
  card: PromptItemChat,
  context: RenderContext,
): RenderedCard {
  const { start, end } = normalizeChatRange(
    card,
    context.unformated.chats.length,
  );
  if (start >= end) return { prompts: [], promptInfo: [] };
  let prompts = context.unformated.chats.slice(start, end);
  if (
    context.usingPromptTemplate &&
    generationOverride(
      context.generation,
      "promptSettings",
      context.runtime.preset.promptSettings,
    ).sendChatAsSystem &&
    !card.chatAsOriginalOnSystem
  ) {
    prompts = systemizeChat(prompts);
  }

  return { prompts, promptInfo: [] };
}

function renderPersonaCard(
  card: PromptItemTyped,
  context: RenderContext,
  capturePromptInfo: boolean,
) {
  return formatTypedPrompts({
    prompts: safeStructuredClone(context.unformated.personaPrompt),
    role: card.role2,
    innerFormat: card.innerFormat,
    location: card.type,
    context,
    capturePromptInfo,
  });
}

function renderDescriptionCard(
  card: PromptItemTyped,
  context: RenderContext,
  capturePromptInfo: boolean,
) {
  return formatTypedPrompts({
    prompts: context.getDescriptionPrompts(card.role2),
    role: undefined,
    innerFormat: card.innerFormat,
    location: card.type,
    context,
    capturePromptInfo,
  });
}

function renderAuthorNoteCard(
  card: PromptItemAuthorNote,
  context: RenderContext,
  capturePromptInfo: boolean,
) {
  return formatTypedPrompts({
    prompts: safeStructuredClone(context.unformated.authorNote),
    role: card.role2,
    innerFormat: card.innerFormat,
    location: card.type,
    context,
    capturePromptInfo,
    defaultText: card.defaultText || "",
  });
}

function renderMemoryCard(
  card: PromptItemTyped,
  context: RenderContext,
  memories: OpenAIChat[],
  capturePromptInfo: boolean,
) {
  return formatTypedPrompts({
    prompts: safeStructuredClone(memories),
    role: card.role2,
    innerFormat: card.innerFormat,
    location: card.type,
    context,
    capturePromptInfo,
    defaultText: "",
    usePositionParser: false,
  });
}

function renderTypedCard(
  card: PromptItemTyped | PromptItemAuthorNote,
  context: RenderContext,
  memories: OpenAIChat[],
  capturePromptInfo: boolean,
): RenderedCard {
  if (card.type === "persona") {
    return renderPersonaCard(card, context, capturePromptInfo);
  }

  if (card.type === "description") {
    return renderDescriptionCard(card, context, capturePromptInfo);
  }

  if (card.type === "authornote") {
    return renderAuthorNoteCard(card, context, capturePromptInfo);
  }

  return renderMemoryCard(card, context, memories, capturePromptInfo);
}

function renderPostEverythingCard(context: RenderContext): RenderedCard {
  const prompts = [...context.unformated.postEverything];
  const promptSettings = generationOverride(
    context.generation,
    "promptSettings",
    context.runtime.preset.promptSettings,
  );
  if (context.usingPromptTemplate && promptSettings.postEndInnerFormat) {
    prompts.push({
      role: "system",
      content: promptSettings.postEndInnerFormat,
    });
  }

  return { prompts, promptInfo: [] };
}

function renderTypedCardIfPresent(
  card: PromptItem,
  context: RenderContext,
  memories: OpenAIChat[],
  capturePromptInfo: boolean,
): RenderedCard | null {
  if (
    card.type === "persona" ||
    card.type === "description" ||
    card.type === "authornote" ||
    card.type === "memory"
  ) {
    return renderTypedCard(card, context, memories, capturePromptInfo);
  }
  return null;
}

function renderPlainCardIfPresent(
  card: PromptItem,
  context: RenderContext,
  capturePromptInfo: boolean,
): RenderedCard | null {
  if (
    card.type === "plain" ||
    card.type === "jailbreak" ||
    card.type === "cot"
  ) {
    return renderPlainCard(card, context, capturePromptInfo);
  }
  return null;
}

function renderSimpleCard(
  card: PromptItem,
  context: RenderContext,
): RenderedCard | null {
  if (card.type === "lorebook") {
    return { prompts: context.unformated.lorebook, promptInfo: [] };
  }
  if (card.type === "postEverything") return renderPostEverythingCard(context);
  if (card.type === "chatML") {
    return { prompts: parseChatML(card.text) ?? [], promptInfo: [] };
  }
  if (card.type === "chat") return renderChatCard(card, context);
  return null;
}

function renderCard(
  card: PromptItem,
  context: RenderContext,
  memories: OpenAIChat[] = [],
  capturePromptInfo = false,
): RenderedCard {
  if (!isCardEnabled(card, context)) return { prompts: [], promptInfo: [] };
  const typed = renderTypedCardIfPresent(
    card,
    context,
    memories,
    capturePromptInfo,
  );
  if (typed) return typed;
  const plain = renderPlainCardIfPresent(card, context, capturePromptInfo);
  if (plain) return plain;
  return renderSimpleCard(card, context) ?? { prompts: [], promptInfo: [] };
}

function collectUnformatedPrompts(sections: PromptSections): OpenAIChat[] {
  return [
    ...sections.main,
    ...sections.jailbreak,
    ...sections.chats,
    ...sections.lorebook,
    ...sections.globalNote,
    ...sections.authorNote,
    ...sections.lastChat,
    ...sections.description,
    ...sections.postEverything,
    ...sections.personaPrompt,
  ];
}

export async function estimatePromptTemplateTokens(options: {
  promptTemplate: PromptItem[] | null | undefined;
  context: RenderContext;
  tokenizer: ChatTokenizer;
}) {
  let tokens = 0;
  let supaMemoryCardUsed = false;
  let hasCachePoint = false;

  if (!options.promptTemplate) {
    const allPrompts = collectUnformatedPrompts(options.context.unformated);
    if (allPrompts.length > 0) {
      tokens += await options.tokenizer.tokenizeChats(allPrompts);
    }

    return { tokens, supaMemoryCardUsed, hasCachePoint };
  }

  const allPrompts: OpenAIChat[] = [];
  for (const card of options.promptTemplate) {
    if (card.type === "memory") {
      supaMemoryCardUsed = true;
      continue;
    }
    if (card.type === "cache") {
      hasCachePoint = true;
      continue;
    }
    const rendered = renderCard(card, options.context);
    if (rendered.prompts.length > 0) {
      allPrompts.push(...rendered.prompts);
    }
  }
  if (allPrompts.length > 0) {
    tokens += await options.tokenizer.tokenizeChats(allPrompts);
  }
  return { tokens, supaMemoryCardUsed, hasCachePoint };
}

function modelMergesSystem(aiModel: string): boolean {
  if (aiModel.startsWith("gpt")) return true;
  if (aiModel.startsWith("claude")) return true;
  return aiModel === "openrouter" || aiModel === "reverse_proxy";
}

function mergeSystemPrompt(target: OpenAIChat[], chat: OpenAIChat): void {
  const previous = target.at(-1);
  if (
    previous?.role === "system" &&
    previous.memo === chat.memo &&
    previous.name === chat.name
  ) {
    previous.content += `\n\n${chat.content}`;
  } else target.push(chat);
}

function mergePrompts(
  target: OpenAIChat[],
  prompts: OpenAIChat[],
  aiModel: string,
) {
  const mergeSystem = modelMergesSystem(aiModel);
  for (const chat of prompts) {
    if (!chat.content.trim() && !chat.multimodals?.length) continue;
    if (mergeSystem && chat.role === "system") {
      mergeSystemPrompt(target, chat);
    } else {
      target.push(chat);
    }
  }
}

function applyCachePoint(
  formated: OpenAIChat[],
  depth: number,
  role: "user" | "assistant" | "system" | "all",
) {
  let pointer = formated.length - 1;
  let remaining = depth;
  while (pointer >= 0 && remaining > 0) {
    if (role === "all" || formated[pointer].role === role) {
      formated[pointer].cachePoint = true;
      remaining--;
    }
    pointer--;
  }
}

function shouldAppendContinuePrompt(continued?: boolean, aiModel = "") {
  if (!continued) return false;
  const model = aiModel;
  return (
    model.startsWith("claude") ||
    model.startsWith("gpt") ||
    model.startsWith("openrouter") ||
    model.startsWith("reverse_proxy")
  );
}

interface FormatPromptOptions {
  promptTemplate: PromptItem[] | null | undefined;
  context: RenderContext;
  memories: OpenAIChat[];
  hasCachePoint: boolean;
  continued?: boolean;
  promptInfo: MessagePresetInfo;
  categoryBuckets?: ContextPromptBuckets;
}

function appendContinuePrompt(options: FormatPromptOptions) {
  if (
    !shouldAppendContinuePrompt(
      options.continued,
      options.context.runtime.preset.aiModel,
    )
  ) {
    return;
  }
  options.context.unformated.postEverything.push({
    role: "system",
    content: "[Continue the last response]",
  });
}

function recordTemplateCardBuckets(
  card: PromptItem,
  prompts: OpenAIChat[],
  buckets?: ContextPromptBuckets,
) {
  if (!buckets || prompts.length === 0) return;
  if (card.type === "persona") {
    buckets.persona.push(...prompts);
  } else if (card.type === "description") {
    buckets.description.push(...prompts);
  } else if (card.type === "lorebook") {
    buckets.lorebook.push(...prompts);
  } else if (card.type === "memory") {
    buckets.memory.push(...prompts);
  } else if (card.type === "chat") {
    for (const prompt of prompts) {
      buckets[classifyChatHistoryPrompt(prompt, true)].push(prompt);
    }
  } else {
    buckets.prompt.push(...prompts);
  }
}

function renderTemplateCards(
  options: FormatPromptOptions,
  formated: OpenAIChat[],
  promptInfoBody: OpenAIChat[],
  capturePromptInfo: boolean,
) {
  for (const card of options.promptTemplate ?? []) {
    if (card.type === "cache") {
      applyCachePoint(formated, card.depth, card.role);
      continue;
    }

    const rendered = renderCard(
      card,
      options.context,
      options.memories,
      capturePromptInfo,
    );
    recordTemplateCardBuckets(card, rendered.prompts, options.categoryBuckets);
    mergePrompts(
      formated,
      rendered.prompts,
      options.context.runtime.preset.aiModel,
    );
    if (capturePromptInfo) promptInfoBody.push(...rendered.promptInfo);
    if (
      card.type === "chat" &&
      options.context.runtime.automaticCachePoint &&
      !options.hasCachePoint
    ) {
      applyCachePoint(formated, 3, "user");
    }
  }
}

function recordLegacySectionBuckets(
  key: keyof PromptSections,
  prompts: OpenAIChat[],
  buckets?: ContextPromptBuckets,
) {
  if (!buckets || prompts.length === 0) return;
  if (key === "personaPrompt") {
    buckets.persona.push(...prompts);
  } else if (key === "description") {
    buckets.description.push(...prompts);
  } else if (key === "lorebook") {
    buckets.lorebook.push(...prompts);
  } else if (key === "chats") {
    for (const prompt of prompts) {
      buckets[classifyChatHistoryPrompt(prompt, true)].push(prompt);
    }
  } else if (key === "lastChat") {
    for (const prompt of prompts) {
      buckets[classifyChatHistoryPrompt(prompt, false)].push(prompt);
    }
  } else {
    buckets.prompt.push(...prompts);
  }
}

function renderLegacyPromptOrder(
  options: FormatPromptOptions,
  formated: OpenAIChat[],
) {
  const formatOrder = safeStructuredClone(
    generationOverride(
      options.context.generation,
      "formatingOrder",
      options.context.runtime.preset.formatingOrder,
    ),
  );
  formatOrder.push("postEverything");
  const aiModel = options.context.runtime.preset.aiModel;
  for (const key of formatOrder) {
    const sectionPrompts = options.context.unformated[key];
    recordLegacySectionBuckets(key, sectionPrompts, options.categoryBuckets);
    mergePrompts(formated, sectionPrompts, aiModel);
  }
}

function trimPromptContents(prompts: OpenAIChat[]) {
  for (const prompt of prompts) prompt.content = prompt.content.trim();
}

function insertCharacterDepthPrompt(
  options: FormatPromptOptions,
  formated: OpenAIChat[],
) {
  const depthPrompt = options.context.currentChar.depth_prompt;
  if (!depthPrompt?.prompt) return;
  const depthChat: OpenAIChat = {
    role: "system",
    content: risuChatParser(depthPrompt.prompt, {
      chara: options.context.currentChar,
      chatTarget: options.context.chatTarget,
    }),
  };
  options.categoryBuckets?.prompt.push(depthChat);
  formated.splice(formated.length - depthPrompt.depth, 0, depthChat);
}

async function runPromptEditTriggers(
  options: FormatPromptOptions,
  formated: OpenAIChat[],
  promptInfoBody: OpenAIChat[],
  capturePromptInfo: boolean,
) {
  if (options.context.generation?.suppressTriggers) return formated;
  const edited = await runLuaEditTrigger(
    options.context.currentChar,
    "editRequest",
    formated,
    undefined,
    options.context.chatTarget,
  );
  if (capturePromptInfo) {
    options.promptInfo.promptText = await runLuaEditTrigger(
      options.context.currentChar,
      "editRequest",
      promptInfoBody,
      undefined,
      options.context.chatTarget,
    );
  }

  return edited;
}

export async function formatPromptForRequest(options: FormatPromptOptions) {
  appendContinuePrompt(options);
  const formated: OpenAIChat[] = [];
  const promptInfoBody: OpenAIChat[] = [];
  const capturePromptInfo =
    options.context.runtime.promptInfoInsideChat &&
    options.context.runtime.promptTextInfoInsideChat;

  if (options.promptTemplate) {
    renderTemplateCards(options, formated, promptInfoBody, capturePromptInfo);
  } else renderLegacyPromptOrder(options, formated);

  trimPromptContents(formated);
  if (capturePromptInfo) trimPromptContents(promptInfoBody);
  insertCharacterDepthPrompt(options, formated);
  return runPromptEditTriggers(
    options,
    formated,
    promptInfoBody,
    capturePromptInfo,
  );
}
