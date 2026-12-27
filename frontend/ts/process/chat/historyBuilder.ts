import type {
  groupChat,
  Message,
} from "@risuai/protocol/domain/database.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import { PRESET_SETTING_KEYS, createPresetSettings, type PresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import {
  diffChatUpdate,
  snapshotChatFields,
} from "src/ts/storage/sql/character/chatPatchDiff";

import { ChatTokenizer } from "../../tokenizer/tokenizer";
import { getUserName } from "../../util/util";
import { getModelInfo, LLMFlags } from "../../model/modellist";
import { readImage } from "../../core/globalApi.svelte";
import { v4 } from "uuid";
import { exampleMessage } from "./exampleMessages";
import {
  prepareScriptExecutionContext,
  processScript,
  processScriptFull,
  risuChatParser,
  type ScriptExecutionContext,
} from "../scripts/scripts";
import { runTrigger } from "../scripts/triggers";

import { getInlayAsset } from "../files/inlays";
import { runImageEmbedding } from "../models/transformers";
import { getModuleAssets } from "../modules/modules";
import type { MultiModal, OpenAIChat } from "@risuai/chat-core/types.ts";
import {
  generationOverride,
  type ChatGenerationOverrides,
} from "./generationContext";
import { getSelectedFirstMessage } from "../../chat/firstMessageSelection";

type LorePrompt = Awaited<
  ReturnType<typeof import("../lorebook/lorebook.svelte").loadLoreBookV3Prompt>
>;
type Chat = ChatFields & { message: Message[] };

function getActiveMessages(chat: Chat) {
  const messages: Message[] = [];
  let reset = false;
  for (let i = chat.message.length - 1; i >= 0; i--) {
    const message = chat.message[i];
    if (message.disabled === true) continue;
    if (message.disabled === "allBefore") {
      reset = true;
      break;
    }
    messages.unshift(message);
  }
  return { messages, reset };
}

interface AddFirstMessageInput {
  chats: OpenAIChat[];
  currentChar: character;
  nowChatroom: character | groupChat;
  currentChat: Chat;
  usingPromptTemplate: boolean;
  chatTarget: ChatExecutionTarget;
  activePreset: PresetSettings;
  generation?: ChatGenerationOverrides;
  scriptContext?: ScriptExecutionContext;
}

async function addFirstMessage(input: AddFirstMessageInput) {
  const { chats, currentChar, nowChatroom, currentChat, chatTarget } = input;
  const active = getActiveMessages(currentChat);
  if (nowChatroom.type === "group" || active.reset) return null;

  const firstMessage = getSelectedFirstMessage(
    nowChatroom.firstMessage,
    nowChatroom.alternateGreetings,
    currentChat.fmIndex,
  );
  const parsedFirstMessage = risuChatParser(firstMessage, {
    chara: currentChar,
    chatTarget,
  });
  const chat: OpenAIChat = {
    role: "assistant",
    content: input.generation?.suppressTriggers
      ? parsedFirstMessage
      : await processScript(
          nowChatroom,
          parsedFirstMessage,
          "editprocess",
          {},
          chatTarget,
          input.scriptContext,
        ),
  };
  const promptSettings = generationOverride(
    input.generation,
    "promptSettings",
    input.activePreset.promptSettings,
  );
  if (input.usingPromptTemplate && promptSettings.sendName) {
    chat.content = `${currentChar.name}: ${chat.content}`;
    chat.attr = ["nameAdded"];
  }
  chats.push(chat);
  return chat;
}

function extractInlayReferences(content: string, role: Message["role"]) {
  const inlays: string[] = [];
  if (role !== "char") {
    inlays.push(
      ...(content.match(/{{(inlay|inlayed|inlayeddata)::(.+?)}}/g) ?? []),
    );
    return { content, inlays };
  }

  const stripped = content.replace(
    /{{(inlay|inlayed|inlayeddata)::(.+?)}}/g,
    (_match: string, kind: string, value: string) => {
      if (value && kind === "inlayeddata") inlays.push(value);
      return "";
    },
  );
  return { content: stripped, inlays };
}

type InlayData = NonNullable<Awaited<ReturnType<typeof getInlayAsset>>>;

async function appendImageInlay(
  data: InlayData,
  multimodals: MultiModal[],
  supportsImage: boolean,
): Promise<string> {
  if (supportsImage) {
    multimodals.push({
      type: "image",
      base64: data.data,
      width: data.width,
      height: data.height,
    });
    return "";
  }
  const caption = await runImageEmbedding(data.data);
  return `[${caption[0].generated_text}]`;
}

async function resolveInlayAsset(
  inlay: string,
  multimodals: MultiModal[],
  supportsImage: boolean,
): Promise<string> {
  const name = inlay
    .replace("{{inlayed::", "")
    .replace("{{inlay::", "")
    .replace("}}", "")
    .replace("{{inlayeddata::", "");
  const data = await getInlayAsset(name);
  if (!data) return "";
  if (data.type === "image") {
    return await appendImageInlay(data, multimodals, supportsImage);
  }
  if (
    (data.type === "video" || data.type === "audio") &&
    multimodals.length === 0
  ) {
    multimodals.push({ type: data.type, base64: data.data });
    return "";
  }
  if (data.type === "signature") {
    multimodals.push({ type: "signature", base64: data.data });
  }
  return "";
}

async function resolveInlays(
  content: string,
  inlays: string[],
  activePreset: PresetSettings,
) {
  const multimodals: MultiModal[] = [];
  const modelInfo = getModelInfo(activePreset.aiModel);
  const supportsImage = modelInfo.flags.includes(LLMFlags.hasImageInput);
  let result = content;
  for (const inlay of inlays) {
    result += await resolveInlayAsset(inlay, multimodals, supportsImage);
    result = result.replace(inlay, "");
  }
  return { content: result, multimodals };
}

interface AssetPromptInput {
  content: string;
  multimodals: MultiModal[];
  currentChar: character;
  moduleRoom: character | groupChat;
  moduleIds?: string[];
}

async function resolveAssetPrompts(input: AssetPromptInput) {
  const assetPromises: Promise<void>[] = [];
  const moduleAssets = await getModuleAssets(
    input.moduleRoom,
    input.moduleIds,
  );
  const assets = (input.currentChar.additionalAssets ?? []).concat(
    moduleAssets,
  );
  const content = input.content.replace(
    /\{\{asset_?prompt::(.+?)\}\}/gimsu,
    (_match: string, name: string) => {
      const asset = assets.find((entry) => entry[0] === name);
      const imagePath =
        asset?.[1] ??
        (name === "icon" ? (input.currentChar.image ?? "") : null);
      if (imagePath !== null) {
        assetPromises.push(
          (async () => {
            const data = await readImage(imagePath);
            input.multimodals.push({
              type: "image",
              base64: `data:image/png;base64,${Buffer.from(data).toString("base64")}`,
            });
          })(),
        );
      }

      return "";
    },
  );
  await Promise.all(assetPromises);
  return content;
}

interface MessageRoleInput {
  message: Message;
  currentChar: character;
  nowChatroom: character | groupChat;
  usingPromptTemplate: boolean;
  findCharacter: (id: string) => character;
  content: string;
  chatTarget: ChatExecutionTarget;
  activePreset: PresetSettings;
  generation?: ChatGenerationOverrides;
}

function normalizeMessageRole(value: string): "user" | "assistant" | "system" | null {
  if (value === "user" || value === "assistant" || value === "system") {
    return value;
  }
  return null;
}

function shouldWrapRoleName(
  input: MessageRoleInput,
  speaker: character,
  sendName: boolean,
): boolean {
  if (input.nowChatroom.type !== "group") {
    return input.usingPromptTemplate && sendName;
  }
  return (
    speaker.chaId !== input.currentChar.chaId ||
    input.activePreset.groupOtherBotRole === "assistant" ||
    (input.usingPromptTemplate && sendName)
  );
}

function resolveMessageRole(input: MessageRoleInput) {
  let role: "user" | "assistant" | "system" =
    input.message.role === "user" ? "user" : "assistant";
  const promptSettings = generationOverride(
    input.generation,
    "promptSettings",
    input.activePreset.promptSettings,
  );
  const speaker = input.findCharacter(input.message.saying ?? "");
  const shouldWrapName = shouldWrapRoleName(
    input,
    speaker,
    promptSettings.sendName,
  );

  if (!shouldWrapName) return { role, content: input.content };

  const format =
    input.activePreset.groupTemplate ||
    `<{{char}}'s Message>\n{{slot}}\n</{{char}}'s Message>`;
  const content = risuChatParser(format, {
    chara: speaker.name,
    chatTarget: input.chatTarget,
  }).replace("{{slot}}", input.content);
  role =
    normalizeMessageRole(input.activePreset.groupOtherBotRole) ?? "assistant";
  return { role, content };
}

interface ThoughtsInput {
  content: string;
  index: number;
  messageCount: number;
  activePreset: PresetSettings;
  generation?: ChatGenerationOverrides;
}

function extractThoughts(input: ThoughtsInput) {
  const thoughts: string[] = [];
  const maxDepth =
    generationOverride(
      input.generation,
      "promptSettings",
      input.activePreset.promptSettings,
    ).maxThoughtTagDepth ?? -1;
  const content = input.content.replace(
    /<Thoughts>(.+)<\/Thoughts>/gms,
    (_match: string, thought: string) => {
      if (maxDepth === -1 || maxDepth - input.messageCount <= input.index) {
        thoughts.push(thought);
      }
      return "";
    },
  );
  return { content, thoughts };
}

interface HistoryPayloadInput {
  message: Message;
  index: number;
  currentChar: character;
  nowChatroom: character | groupChat;
  chatTarget: ChatExecutionTarget;
  activePreset: PresetSettings;
  generation?: ChatGenerationOverrides;
  scriptContext?: ScriptExecutionContext;
}

async function resolveHistoryMessagePayload(input: HistoryPayloadInput) {
  const { message, currentChar, nowChatroom, chatTarget } = input;
  const parsed = risuChatParser(message.data, {
    chara: currentChar,
    role: message.role,
    chatTarget,
  });
  const processed = input.generation?.suppressTriggers
    ? { data: parsed, emoChanged: false }
    : await processScriptFull(
        nowChatroom,
        parsed,
        "editprocess",
        input.index,
        { chatRole: message.role },
        chatTarget,
        input.scriptContext,
      );
  const extracted = extractInlayReferences(processed.data, message.role);
  const resolved = await resolveInlays(
    extracted.content,
    extracted.inlays,
    input.activePreset,
  );
  const content = await resolveAssetPrompts({
    content: resolved.content,
    multimodals: resolved.multimodals,
    currentChar,
    moduleRoom: nowChatroom,
    moduleIds: input.generation?.moduleIds,
  });
  return { content, multimodals: resolved.multimodals };
}

interface FormatHistoryMessageInput extends HistoryPayloadInput {
  messageCount: number;
  usingPromptTemplate: boolean;
  findCharacter: (id: string) => character;
}

async function formatHistoryMessage(
  input: FormatHistoryMessageInput,
): Promise<OpenAIChat> {
  const { message, currentChar, nowChatroom, chatTarget } = input;
  message.chatId ??= v4();
  const payload = await resolveHistoryMessagePayload(input);
  const roleResult = resolveMessageRole({
    message,
    currentChar,
    nowChatroom,
    usingPromptTemplate: input.usingPromptTemplate,
    findCharacter: input.findCharacter,
    content: payload.content,
    chatTarget,
    activePreset: input.activePreset,
    generation: input.generation,
  });
  const thoughtResult = extractThoughts({
    content: roleResult.content,
    index: input.index,
    messageCount: input.messageCount,
    activePreset: input.activePreset,
    generation: input.generation,
  });
  const chat: OpenAIChat = {
    role: roleResult.role,
    content: thoughtResult.content,
    memo: message.chatId,
    attr: [],
    multimodals: payload.multimodals,
    thoughts: thoughtResult.thoughts,
  };
  if (chat.multimodals?.length === 0) delete chat.multimodals;
  return chat;
}

export interface BuildChatHistoryOptions {
  currentChar: character;
  nowChatroom: character | groupChat;
  currentChat: Chat;
  usingPromptTemplate: boolean;
  tokenizer: ChatTokenizer;
  currentTokens: number;
  lorePrompt: LorePrompt;
  resolvePosition: (text: string, maxDepth?: number) => string;
  findCharacter: (id: string) => character;
  chatTarget: ChatExecutionTarget;
  generation?: ChatGenerationOverrides;
}

async function initializeHistory(
  options: BuildChatHistoryOptions,
  activePreset: PresetSettings,
  scriptContext?: ScriptExecutionContext,
) {
  const exampleChats = exampleMessage(
    options.currentChar,
    await getUserName(options.chatTarget),
    options.chatTarget,
  );
  const chats = [...exampleChats];
  const promptSettings = generationOverride(
    options.generation,
    "promptSettings",
    activePreset.promptSettings,
  );
  if (
    !activePreset.aiModel.startsWith("novelai") &&
    !promptSettings.trimStartNewChat
  ) {
    chats.push({
      role: "system",
      content: "[Start a new chat]",
      memo: "NewChat",
    });
  }

  const firstMessage = await addFirstMessage({
    chats,
    currentChar: options.currentChar,
    nowChatroom: options.nowChatroom,
    currentChat: options.currentChat,
    usingPromptTemplate: options.usingPromptTemplate,
    chatTarget: options.chatTarget,
    activePreset,
    generation: options.generation,
    scriptContext,
  });
  const tokenTargets = firstMessage
    ? [...exampleChats, firstMessage]
    : exampleChats;
  const currentTokens =
    options.currentTokens + (await options.tokenizer.tokenizeChats(tokenTargets));

  return { chats, currentTokens };
}

async function runStartTrigger(
  options: BuildChatHistoryOptions,
  currentChat: Chat,
  currentTokens: number,
) {
  let active = getActiveMessages(currentChat);
  if (options.generation?.suppressTriggers) {
    return {
      stopSending: false as const,
      currentChat,
      currentTokens,
      active,
      triggerResult: undefined,
    };
  }

  const beforeChat = snapshotChatFields(currentChat);
  const triggerResult = await runTrigger(options.currentChar, "start", {
    chat: currentChat,
    target: options.chatTarget,
  });
  if (!triggerResult) {
    return {
      stopSending: false as const,
      currentChat,
      currentTokens,
      active,
      triggerResult,
    };
  }

  const triggeredChat = triggerResult.chat;
  if (triggeredChat.id && triggeredChat.id === activeSelection.chatId) {
    const chatPatch = diffChatUpdate(beforeChat, triggeredChat);
    if (chatPatch) {
      const sql = await getSqlStorage();
      await sql.chat.update(triggeredChat.id, chatPatch);
    }
  }
  active = getActiveMessages(triggeredChat);
  const nextTokens = currentTokens + triggerResult.tokens;
  return {
    stopSending: !!triggerResult.stopSending,
    currentChat: triggeredChat,
    currentTokens: nextTokens,
    active,
    triggerResult,
  };
}

interface AppendHistoryInput {
  options: BuildChatHistoryOptions;
  chats: OpenAIChat[];
  messages: Message[];
  activePreset: PresetSettings;
  scriptContext?: ScriptExecutionContext;
}

/**
 * Formats active history messages and appends them to `chats`, returning the
 * newly appended slice for batched token counting.
 * 활성 대화 이력 메시지를 포맷해 `chats`에 추가하고, 일괄 토큰 계산을 위해
 * 새로 추가된 조각을 반환함.
 *
 * @param input - History formatting parameters. 이력 포맷 매개변수.
 * @returns Newly appended formatted chat messages. 새로 추가된 포맷 메시지 목록.
 */
async function appendFormattedHistoryMessages(
  input: AppendHistoryInput,
): Promise<OpenAIChat[]> {
  const { options, chats, messages } = input;
  const historyStart = chats.length;
  for (let index = 0; index < messages.length; index++) {
    chats.push(
      await formatHistoryMessage({
        message: messages[index],
        index,
        messageCount: messages.length,
        currentChar: options.currentChar,
        nowChatroom: options.nowChatroom,
        usingPromptTemplate: options.usingPromptTemplate,
        findCharacter: options.findCharacter,
        chatTarget: options.chatTarget,
        activePreset: input.activePreset,
        generation: options.generation,
        scriptContext: input.scriptContext,
      }),
    );
  }

  return chats.slice(historyStart);
}

/**
 * Collects active depth lore prompts and formats them into OpenAI chat items
 * so they can be token-counted together with chat history in one batch.
 * 활성 depth 로어 프롬프트를 수집해 OpenAI 채팅 항목으로 변환하여 대화 이력과
 * 한 번의 배치로 토큰 수를 계산할 수 있게 함.
 *
 * @param options - Chat history build options. 채팅 이력 구성 옵션.
 * @returns Matched depth lore entries and their formatted chat items.
 * 일치하는 depth 로어 항목과 포맷된 채팅 항목 목록.
 */
function buildDepthPromptChats(options: BuildChatHistoryOptions) {
  const depthPrompts = options.lorePrompt.actives.filter(
    (prompt) =>
      (prompt.pos === "depth" && prompt.depth > 0) ||
      prompt.pos === "reverse_depth",
  );
  const depthPromptChats: OpenAIChat[] = depthPrompts.map((depthPrompt) => ({
    role: depthPrompt.role,
    content: risuChatParser(options.resolvePosition(depthPrompt.prompt), {
      chara: options.currentChar,
      chatTarget: options.chatTarget,
    }),
  }));

  return { depthPrompts, depthPromptChats };
}

export async function buildChatHistory(options: BuildChatHistoryOptions) {
  let currentChat = options.currentChat;
  const sql = await getSqlStorage();
  const activePresetHandle = await sql.preset.active.get();
  const activePresetId =
    activePresetHandle?.id ??
    (await sql.preset.list({ offset: 0, limit: 1 })).at(0)?.id ??
    null;
  const ALL_PRESET_READ_KEYS: [keyof PresetFields, ...(keyof PresetFields)[]] = [
    "id",
    "position",
    "name",
    "image",
    ...PRESET_SETTING_KEYS,
  ];
  const activePreset = activePresetId
    ? createPresetSettings(
        await sql.preset.read(activePresetId, ...ALL_PRESET_READ_KEYS),
      )
    : createPresetSettings();
  const scriptContext = options.generation?.suppressTriggers
    ? undefined
    : await prepareScriptExecutionContext(
        options.nowChatroom,
        options.chatTarget,
      );
  const initialized = await initializeHistory(
    options,
    activePreset,
    scriptContext,
  );
  let currentTokens = initialized.currentTokens;
  const chats = initialized.chats;

  const triggered = await runStartTrigger(options, currentChat, currentTokens);
  currentChat = triggered.currentChat;
  currentTokens = triggered.currentTokens;
  if (triggered.stopSending) {
    return { stopSending: true as const, currentChat, currentTokens };
  }

  const appendedHistoryChats = await appendFormattedHistoryMessages({
    options,
    chats,
    messages: triggered.active.messages,
    activePreset,
    scriptContext,
  });
  const depth = buildDepthPromptChats(options);
  currentTokens += await options.tokenizer.tokenizeChats([
    ...appendedHistoryChats,
    ...depth.depthPromptChats,
  ]);
  return {
    stopSending: false as const,
    chats,
    currentChat,
    currentTokens,
    triggerResult: triggered.triggerResult,
    depthPrompts: depth.depthPrompts,
  };
}
