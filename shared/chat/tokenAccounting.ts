import type { MultiModal, OpenAIChat } from "./types.ts";

export interface ChatTokenAccountingOptions {
  chatAdditionalTokens: number;
  useName: boolean;
  countThoughts?: boolean;
  supportsInlayImage: boolean;
  visionQuality?: string;
}

interface ChatTokenCountState {
  index: number;
}

function clampImageDimensions(data: MultiModal): {
  height: number;
  width: number;
} {
  let height = data.height ?? 0;
  let width = data.width ?? 0;

  if (height === width) {
    if (height > 768) {
      height = 768;
      width = 768;
    }
  } else if (height > width) {
    if (width > 768) {
      width = 768;
      height *= 768 / width;
    }
  } else if (height > 768) {
    height = 768;
    width *= 768 / height;
  }

  return { height, width };
}

function calculateMultimodalTokenCost(
  data: MultiModal,
  options: ChatTokenAccountingOptions,
): number {
  if (!options.supportsInlayImage) return options.chatAdditionalTokens;
  if (options.visionQuality === "low") return 87;

  const { height, width } = clampImageDimensions(data);
  const chunkSize = Math.ceil(width / 512) * Math.ceil(height / 512);
  return options.chatAdditionalTokens + chunkSize * 2 + 85;
}

function collectChatTexts(
  chats: readonly OpenAIChat[],
  options: ChatTokenAccountingOptions,
): string[] {
  const texts: string[] = [];
  for (const chat of chats) {
    texts.push(chat.content);
    if (chat.name && options.useName) texts.push(chat.name);
    if (options.countThoughts && chat.thoughts?.length) {
      texts.push(...chat.thoughts);
    }
  }
  return texts;
}

function countChatTokenCost(
  chat: OpenAIChat,
  counts: number[],
  state: ChatTokenCountState,
  options: ChatTokenAccountingOptions,
): number {
  let encoded = counts[state.index++] + options.chatAdditionalTokens;
  if (chat.name && options.useName) encoded += counts[state.index++] + 1;
  if (options.countThoughts && chat.thoughts?.length) {
    for (let i = 0; i < chat.thoughts.length; i++) {
      encoded += counts[state.index++] + 1;
    }
  }

  for (const multimodal of chat.multimodals ?? []) {
    encoded += calculateMultimodalTokenCost(multimodal, options);
  }
  return encoded;
}

async function countChatTokensDetailed(
  chats: readonly OpenAIChat[],
  countTexts: (texts: string[]) => Promise<number[]>,
  options: ChatTokenAccountingOptions,
): Promise<number[]> {
  const texts = collectChatTexts(chats, options);
  const counts: unknown = await countTexts(texts);
  if (!Array.isArray(counts) || counts.length !== texts.length) {
    throw new TypeError("Text token counter returned an invalid count array");
  }

  const state: ChatTokenCountState = { index: 0 };
  const detailed: number[] = [];
  const countValues: number[] = counts.map((entry: number): number => entry);
  for (const chat of chats) {
    detailed.push(countChatTokenCost(chat, countValues, state, options));
  }
  return detailed;
}

export {
  calculateMultimodalTokenCost,
  collectChatTexts,
  countChatTokensDetailed,
};