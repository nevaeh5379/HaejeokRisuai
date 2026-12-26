import type { JsonValue } from "../protocol/json.ts";
import type { MultiModal, OpenAIChat } from "./types.ts";

export type GoogleGenerationParameter =
  | "temperature"
  | "top_p"
  | "top_k"
  | "presence_penalty"
  | "frequency_penalty"
  | "thinking_tokens"
  | "reasoning_effort"
  | "reasoning_effort_xhigh";

export interface GoogleResponseTextPart {
  text: string;
  thought?: boolean;
}

export interface GeminiFunctionCall {
  id?: string;
  name: string;
  args: JsonValue;
}

export interface GeminiFunctionResponse {
  id?: string;
  name: string;
  response: JsonValue;
}

export interface GeminiPart {
  text?: string;
  thought?: boolean;
  thoughtSignature?: string;
  inlineData?: {
    mimeType: string;
    data: string;
  };
  functionCall?: GeminiFunctionCall;
  functionResponse?: GeminiFunctionResponse;
}

export interface GeminiChat {
  role?: "user" | "model";
  parts: GeminiPart[];
}

export interface GoogleConversationOptions {
  hasImageInput?: boolean;
  hasAudioInput?: boolean;
  hasVideoInput?: boolean;
  resolveSignature?: (modal: MultiModal) => GeminiPart | null | undefined;
}

export interface GoogleConversationPreparation {
  chats: GeminiChat[];
  systemPrompt: string;
  consumedLeadingSystem: boolean;
}

export const GOOGLE_SAFETY_CATEGORIES = [
  "HARM_CATEGORY_SEXUALLY_EXPLICIT",
  "HARM_CATEGORY_HATE_SPEECH",
  "HARM_CATEGORY_HARASSMENT",
  "HARM_CATEGORY_DANGEROUS_CONTENT",
  "HARM_CATEGORY_CIVIC_INTEGRITY",
  "HARM_CATEGORY_JAILBREAK",
] as const;

export const GOOGLE_SAFETY_THRESHOLDS = [
  "OFF",
  "BLOCK_NONE",
  "BLOCK_ONLY_HIGH",
  "BLOCK_MEDIUM_AND_ABOVE",
  "BLOCK_LOW_AND_ABOVE",
  "HARM_BLOCK_THRESHOLD_UNSPECIFIED",
] as const;

export type GoogleSafetyCategory = (typeof GOOGLE_SAFETY_CATEGORIES)[number];
export type GoogleSafetyThreshold = (typeof GOOGLE_SAFETY_THRESHOLDS)[number];
export type GoogleSafetyOverrides = Partial<
  Record<GoogleSafetyCategory, GoogleSafetyThreshold>
>;

export interface GoogleSafetySetting {
  category: GoogleSafetyCategory;
  threshold: GoogleSafetyThreshold;
}

export interface GoogleGenerationConfig {
  thinkingBudget?: number;
  thinkingConfig?: {
    thinkingBudget?: number;
    thinkingLevel?: string;
    includeThoughts?: boolean;
  };
  responseModalities?: string[];
  mediaResolution?: string;
}

const GOOGLE_GENERATIVE_LANGUAGE_BASE_URL =
  "https://generativelanguage.googleapis.com/v1beta/models";

const GOOGLE_GENERATION_PARAMETER_RENAMES: Readonly<
  Partial<Record<GoogleGenerationParameter, string>>
> = Object.freeze({
  top_p: "topP",
  top_k: "topK",
  presence_penalty: "presencePenalty",
  frequency_penalty: "frequencyPenalty",
  thinking_tokens: "thinkingBudget",
  reasoning_effort: "thinkingConfig.thinkingLevel",
});

function selectGoogleGenerationParameters(
  supportedParameters: readonly string[],
  options?: { thinking?: boolean },
): GoogleGenerationParameter[] {
  const candidates: GoogleGenerationParameter[] = [
    "temperature",
    "top_p",
    "top_k",
    "presence_penalty",
    "frequency_penalty",
  ];
  if (options?.thinking) {
    candidates.push(
      "thinking_tokens",
      "reasoning_effort",
      "reasoning_effort_xhigh",
    );
  }

  return candidates.filter((parameter) =>
    supportedParameters.includes(parameter),
  );
}

function selectGoogleVertexRegion(
  modelId: string,
  configuredRegion: string,
): string {
  // Gemini 3 preview models and the 3.5/3.6/3.7 Flash family are not served
  // from the regions exposed by the browser settings.
  if (
    /^gemini-3-.*-preview$/.test(modelId) ||
    /^gemini-3\.[5678]-flash/.test(modelId)
  ) {
    return "global";
  }

  return configuredRegion;
}

function formatGoogleTextResponse(
  textParts: readonly GoogleResponseTextPart[],
  options?: { transformText?: (text: string) => string },
): string {
  const thoughts: string[] = [];
  const content: string[] = [];
  for (const part of textParts) {
    const text = options?.transformText
      ? options.transformText(part.text)
      : part.text;
    if (part.thought) thoughts.push(text);
    else content.push(text);
  }

  const thoughtText = thoughts.join("\n\n");
  const contentText = content.join("\n\n");
  return (
    (thoughtText ? `<Thoughts>\n\n${thoughtText}\n\n</Thoughts>\n\n` : "") +
    contentText
  );
}

function collectGoogleFunctionCalls(
  parts: readonly GeminiPart[],
): GeminiFunctionCall[] {
  const calls: GeminiFunctionCall[] = [];
  for (const part of parts) {
    if (part.functionCall) calls.push(part.functionCall);
  }

  return calls;
}

function buildGoogleGenerateContentUrl(modelId: string, apiKey: string): string {
  return `${GOOGLE_GENERATIVE_LANGUAGE_BASE_URL}/${modelId}:generateContent?key=${apiKey}`;
}

function isModalTypeSupported(
  modal: MultiModal,
  options: GoogleConversationOptions,
): boolean {
  if (modal.type === "image") return Boolean(options.hasImageInput);
  if (modal.type === "audio") return Boolean(options.hasAudioInput);
  if (modal.type === "video") return Boolean(options.hasVideoInput);
  return false;
}

function buildGoogleMultimodalParts(
  chat: OpenAIChat,
  options: GoogleConversationOptions,
): GeminiPart[] {
  const parts: GeminiPart[] = [{ text: chat.content }];
  for (const modal of chat.multimodals ?? []) {
    if (isModalTypeSupported(modal, options)) {
      const dataurl = modal.base64;
      parts.push({
        inlineData: {
          mimeType: dataurl.split(";")[0].split(":")[1],
          data: dataurl.split(",")[1],
        },
      });
      continue;
    }
    if (modal.type === "signature" && options.resolveSignature) {
      const signaturePart = options.resolveSignature(modal);
      if (signaturePart) parts.push(signaturePart);
    }
  }
  return parts;
}

function appendGoogleSystemChat(chats: GeminiChat[], content: string): void {
  const previous = chats.length > 0 ? chats[chats.length - 1] : undefined;
  if (previous?.role === "user") {
    const firstPart = previous.parts[0];
    firstPart.text = `${firstPart.text ?? ""}\nsystem:${content}`;
    return;
  }
  chats.push({ role: "user", parts: [{ text: `system:${content}` }] });
}

function appendGoogleChat(
  chats: GeminiChat[],
  chat: OpenAIChat,
  options: GoogleConversationOptions,
): void {
  if (chat.multimodals?.length) {
    chats.push({
      role: chat.role === "user" ? "user" : "model",
      parts: buildGoogleMultimodalParts(chat, options),
    });
    return;
  }

  if (chat.role === "system") {
    appendGoogleSystemChat(chats, chat.content);
    return;
  }

  if (chat.role === "assistant" || chat.role === "user") {
    chats.push({
      role: chat.role === "user" ? "user" : "model",
      parts: [{ text: chat.content }],
    });
    return;
  }

  chats.push({
    role: "user",
    parts: [{ text: `${chat.role}:${chat.content}` }],
  });
}

function prepareGoogleConversation(
  messages: readonly OpenAIChat[],
  options: GoogleConversationOptions = {},
): GoogleConversationPreparation {
  const chats: GeminiChat[] = [];
  let systemPrompt = "";
  let startIndex = 0;

  if (messages.length > 0 && messages[0].role === "system") {
    systemPrompt = messages[0].content;
    startIndex = 1;
  }

  for (let index = startIndex; index < messages.length; index++) {
    appendGoogleChat(chats, messages[index], options);
  }

  return {
    chats,
    systemPrompt,
    consumedLeadingSystem: startIndex === 1,
  };
}

interface GoogleFinalizeOptions {
  thinking?: boolean;
  thinkingNoMinimal?: boolean;
  useStreaming?: boolean;
  hasAudioOutput?: boolean;
  hasImageOutput?: boolean;
  imageResponse?: boolean;
  highMediaResolution?: boolean;
}

function applyGoogleThinkingConfig(
  generationConfig: GoogleGenerationConfig,
  options: GoogleFinalizeOptions,
): void {
  if (!options.thinking) return;

  if (generationConfig.thinkingBudget !== undefined) {
    generationConfig.thinkingConfig = {
      thinkingBudget: generationConfig.thinkingBudget,
      includeThoughts: true,
    };
    delete generationConfig.thinkingBudget;
    return;
  }

  const thinkingConfig = generationConfig.thinkingConfig;
  if (!thinkingConfig) return;

  if (thinkingConfig.thinkingLevel === "minimal" && options.thinkingNoMinimal) {
    thinkingConfig.thinkingLevel = "low";
  }

  thinkingConfig.includeThoughts = true;
}

function finalizeGoogleGenerationConfig(
  generationConfig: GoogleGenerationConfig,
  options: GoogleFinalizeOptions = {},
): { generationConfig: GoogleGenerationConfig; useStreaming: boolean } {
  applyGoogleThinkingConfig(generationConfig, options);

  let useStreaming = Boolean(options.useStreaming);
  if (options.hasAudioOutput) {
    generationConfig.responseModalities = ["TEXT", "AUDIO"];
    useStreaming = false;
  }
  if (options.imageResponse || options.hasImageOutput) {
    generationConfig.responseModalities = ["TEXT", "IMAGE"];
    useStreaming = false;
  }
  if (options.highMediaResolution) {
    generationConfig.mediaResolution = "MEDIA_RESOLUTION_MEDIUM";
  }

  return { generationConfig, useStreaming };
}

function buildGoogleSafetySettings(
  options: {
    includeCivicIntegrity?: boolean;
    blockOff?: boolean;
    settings?: GoogleSafetyOverrides;
  } = {},
): GoogleSafetySetting[] {
  // Preserve legacy callers; preset-aware requests always pass settings, even {}.
  const hasPresetSettings = options.settings !== undefined;
  const defaultThreshold =
    hasPresetSettings || options.blockOff ? "OFF" : "BLOCK_NONE";
  return GOOGLE_SAFETY_CATEGORIES.filter(
    (category) =>
      (category !== "HARM_CATEGORY_CIVIC_INTEGRITY" ||
        options.includeCivicIntegrity !== false) &&
      (category !== "HARM_CATEGORY_JAILBREAK" || hasPresetSettings),
  ).map((category) => ({
    category,
    threshold: options.settings?.[category] ?? defaultThreshold,
  }));
}

function mergeGoogleChatPair(chats: GeminiChat[], index: number): void {
  const current = chats[index];
  const previous = chats[index - 1];
  if (current.role !== previous.role) return;

  const previousLastPart =
    previous.parts.length > 0
      ? previous.parts[previous.parts.length - 1]
      : undefined;
  const currentFirstPart = current.parts.length > 0 ? current.parts[0] : undefined;
  if (previousLastPart?.text && currentFirstPart?.text) {
    previousLastPart.text += `\n\n${currentFirstPart.text}`;
    previous.parts.push(...current.parts.slice(1));
  } else {
    previous.parts.push(...current.parts);
  }

  chats.splice(index, 1);
}

function mergeGoogleConsecutiveChats(chats: GeminiChat[]): GeminiChat[] {
  for (let index = chats.length - 1; index >= 1; index--) {
    mergeGoogleChatPair(chats, index);
  }
  return chats;
}

export {
  GOOGLE_GENERATIVE_LANGUAGE_BASE_URL,
  GOOGLE_GENERATION_PARAMETER_RENAMES,
  buildGoogleGenerateContentUrl,
  selectGoogleGenerationParameters,
  selectGoogleVertexRegion,
  formatGoogleTextResponse,
  collectGoogleFunctionCalls,
  prepareGoogleConversation,
  mergeGoogleConsecutiveChats,
  buildGoogleSafetySettings,
  finalizeGoogleGenerationConfig,
};