import type { OpenAIChat } from "./types.ts";

export interface ChatGenerationPlanInput {
  formated: OpenAIChat[];
  maxContextTokens: number;
}

export interface ChatGenerationSettings {
  maxResponseTokens: number;
  imageResponse?: boolean;
  rememberToolUsage?: boolean;
}

export interface ChatGenerationContext {
  realChatId: string;
  generationId: string;
  model?: string;
  speakerId?: string;
}

export interface ChatModelRequest<TCharacter> {
  formated: OpenAIChat[];
  triggerTarget?: { characterId: string; chatId: string };
  biasString?: [string, number][];
  currentChar?: TCharacter;
  useStreaming?: boolean;
  isGroupChat?: boolean;
  bias: Record<number, number>;
  continue?: boolean;
  chatId?: string;
  imageResponse?: boolean;
  previewBody?: boolean;
  escape?: boolean;
  rememberToolUsage?: boolean;
}

export interface ChatGenerationRuntime<
  TCharacter,
  TResponse extends { model?: string },
> {
  tokenizeChatsDetailed(chats: OpenAIChat[]): Promise<number[]>;
  getGenerationSettings(): ChatGenerationSettings;
  createGenerationId(): string;
  getGenerationModel(model?: string): string;
  requestModel(
    request: ChatModelRequest<TCharacter>,
    signal: AbortSignal,
  ): Promise<TResponse>;
  registerGenerationContext?(context: ChatGenerationContext): void;
  unregisterGenerationContext?(generationId: string): void;
}

export type ChatGenerationPlan =
  | {
      ok: true;
      formated: OpenAIChat[];
      keptIndexes: number[];
      inputTokens: number;
      outputTokens: number;
      generationId: string;
      generationModel: string;
    }
  | {
      ok: false;
      requiredTokens: number;
    };

export interface ExecuteChatModelRequestInput<TCharacter> {
  plan: Extract<ChatGenerationPlan, { ok: true }>;
  biases: [string, number][];
  triggerTarget?: { characterId: string; chatId: string };
  currentChar: TCharacter;
  isGroupChat: boolean;
  continueGeneration?: boolean;
  previewBody?: boolean;
  escape?: boolean;
  durableChatId?: string;
  speakerId?: string;
}

function hasRenderableContent(chat: OpenAIChat): boolean {
  return chat.content !== "" || Boolean(chat.multimodals?.length);
}

function trimRemovableChats(
  formated: OpenAIChat[],
  tokenCounts: number[],
  inputTokens: number,
  maxContextTokens: number,
): number {
  let remaining = inputTokens;
  let pointer = 0;
  while (remaining > maxContextTokens && pointer < formated.length) {
    const chat = formated[pointer];
    if (chat.removable) {
      remaining -= tokenCounts[pointer];
      chat.content = "";
    }
    pointer++;
  }
  return remaining;
}

async function createChatGenerationPlan<
  TCharacter,
  TResponse extends { model?: string },
>(
  runtime: ChatGenerationRuntime<TCharacter, TResponse>,
  input: ChatGenerationPlanInput,
): Promise<ChatGenerationPlan> {
  const formated: OpenAIChat[] = input.formated.map((chat) => ({ ...chat }));
  const tokenCounts: number[] = await runtime.tokenizeChatsDetailed(formated);
  let inputTokens = 0;
  for (const count of tokenCounts) inputTokens += count;

  if (inputTokens > input.maxContextTokens) {
    inputTokens = trimRemovableChats(
      formated,
      tokenCounts,
      inputTokens,
      input.maxContextTokens,
    );
    if (inputTokens > input.maxContextTokens) {
      return { ok: false, requiredTokens: inputTokens };
    }
  }

  const compacted: OpenAIChat[] = [];
  const keptIndexes: number[] = [];
  for (let index = 0; index < formated.length; index++) {
    const chat = formated[index];
    if (hasRenderableContent(chat)) {
      compacted.push(chat);
      keptIndexes.push(index);
    }
  }
  const settings = runtime.getGenerationSettings();
  const outputTokens: number = Math.min(
    settings.maxResponseTokens,
    Math.max(0, input.maxContextTokens - inputTokens),
  );

  return {
    ok: true,
    formated: compacted,
    keptIndexes,
    inputTokens,
    outputTokens,
    generationId: runtime.createGenerationId(),
    generationModel: runtime.getGenerationModel(),
  };
}

async function executeChatModelRequest<
  TCharacter,
  TResponse extends { model?: string },
>(
  runtime: ChatGenerationRuntime<TCharacter, TResponse>,
  input: ExecuteChatModelRequestInput<TCharacter>,
  signal: AbortSignal,
): Promise<TResponse> {
  const { plan } = input;
  const settings = runtime.getGenerationSettings();
  if (input.durableChatId) {
    runtime.registerGenerationContext?.({
      realChatId: input.durableChatId,
      generationId: plan.generationId,
      model: plan.generationModel,
      speakerId: input.speakerId,
    });
  }

  try {
    return await runtime.requestModel(
      {
        formated: plan.formated,
        biasString: input.biases,
        triggerTarget: input.triggerTarget,
        currentChar: input.currentChar,
        useStreaming: true,
        isGroupChat: input.isGroupChat,
        bias: {},
        continue: input.continueGeneration,
        chatId: plan.generationId,
        imageResponse: settings.imageResponse,
        previewBody: input.previewBody,
        escape: input.escape,
        rememberToolUsage: settings.rememberToolUsage,
      },
      signal,
    );
  } finally {
    runtime.unregisterGenerationContext?.(plan.generationId);
  }
}

export { createChatGenerationPlan, executeChatModelRequest };