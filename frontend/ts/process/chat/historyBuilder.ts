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
type DepthPrompt = LorePrompt["actives"][number];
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

async function addFirstMessage(
  chats: OpenAIChat[],
  currentChar: character,
  nowChatroom: character | groupChat,
  currentChat: Chat,
  usingPromptTemplate: boolean,
  chatTarget: ChatExecutionTarget,
  activePreset: PresetSettings,
  generation?: ChatGenerationOverrides,
  scriptContext?: ScriptExecutionContext,
) {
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
    content: generation?.suppressTriggers
      ? parsedFirstMessage
      : await processScript(
          nowChatroom,
          parsedFirstMessage,
          "editprocess",
          {},
          chatTarget,
          scriptContext,
        ),
  };
  const promptSettings = generationOverride(
    generation,
    "promptSettings",
    activePreset.promptSettings,
  );
  if (usingPromptTemplate && promptSettings.sendName) {
    chat.content = `${currentChar.name}: ${chat.content}`;
    chat.attr = ["nameAdded"];
  }
  chats.push(chat);
  return chat;
}

function extractInlayReferences(content: string, role: Message["role"]) {
  const inlays: string[] = [];
  if (role === "char") {
    content = content.replace(
      /{{(inlay|inlayed|inlayeddata)::(.+?)}}/g,
      (_match: string, kind: string, value: string) => {
        if (value && kind === "inlayeddata") inlays.push(value);
        return "";
      },
    );
  } else {
    inlays.push(
      ...(content.match(/{{(inlay|inlayed|inlayeddata)::(.+?)}}/g) ?? []),
    );
  }

  return { content, inlays };
}

async function resolveInlays(
  content: string,
  inlays: string[],
  activePreset: PresetSettings,
) {
  const multimodals: MultiModal[] = [];
  const modelInfo = getModelInfo(activePreset.aiModel);
  for (const inlay of inlays) {
    const name = inlay
      .replace("{{inlayed::", "")
      .replace("{{inlay::", "")
      .replace("}}", "")
      .replace("{{inlayeddata::", "");
    const data = await getInlayAsset(name);
    if (data?.type === "image") {
      if (modelInfo.flags.includes(LLMFlags.hasImageInput)) {
        multimodals.push({
          type: "image",
          base64: data.data,
          width: data.width,
          height: data.height,
        });
      } else {
        const caption = await runImageEmbedding(data.data);
        content += `[${caption[0].generated_text}]`;
      }
    } else if (
      (data?.type === "video" || data?.type === "audio") &&
      multimodals.length === 0
    ) {
      multimodals.push({ type: data.type, base64: data.data });
    } else if (data?.type === "signature") {
      multimodals.push({ type: "signature", base64: data.data });
    }

    content = content.replace(inlay, "");
  }
  return { content, multimodals };
}

async function resolveAssetPrompts(
  content: string,
  multimodals: MultiModal[],
  currentChar: character,
  moduleRoom: character | groupChat,
  moduleIds?: string[],
) {
  const assetPromises: Promise<void>[] = [];
  const moduleAssets = await getModuleAssets(moduleRoom, moduleIds);
  const assets = (currentChar.additionalAssets ?? []).concat(moduleAssets);
  content = content.replace(
    /\{\{asset_?prompt::(.+?)\}\}/gimsu,
    (_match, name) => {
      const asset = assets.find((entry) => entry[0] === name);
      const imagePath =
        asset?.[1] ?? (name === "icon" ? (currentChar.image ?? "") : null);
      if (imagePath !== null) {
        assetPromises.push(
          (async () => {
            const data = await readImage(imagePath);
            multimodals.push({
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

function resolveMessageRole(
  message: Message,
  currentChar: character,
  nowChatroom: character | groupChat,
  usingPromptTemplate: boolean,
  findCharacter: (id: string) => character,
  content: string,
  chatTarget: ChatExecutionTarget,
  activePreset: PresetSettings,
  generation?: ChatGenerationOverrides,
) {
  let role: "user" | "assistant" | "system" =
    message.role === "user" ? "user" : "assistant";
  const promptSettings = generationOverride(
    generation,
    "promptSettings",
    activePreset.promptSettings,
  );
  const speaker = findCharacter(message.saying ?? "");
  const shouldWrapName =
    (nowChatroom.type === "group" && speaker.chaId !== currentChar.chaId) ||
    (nowChatroom.type === "group" &&
      activePreset.groupOtherBotRole === "assistant") ||
    (usingPromptTemplate && promptSettings.sendName);

  if (!shouldWrapName) return { role, content };

  const format =
    activePreset.groupTemplate ||
    `<{{char}}\'s Message>\n{{slot}}\n</{{char}}\'s Message>`;
  content = risuChatParser(format, {
    chara: speaker.name,
    chatTarget,
  }).replace("{{slot}}", content);
  role = ["user", "assistant", "system"].includes(
    activePreset.groupOtherBotRole,
  )
    ? (activePreset.groupOtherBotRole as typeof role)
    : "assistant";
  return { role, content };
}

function extractThoughts(
  content: string,
  index: number,
  messageCount: number,
  activePreset: PresetSettings,
  generation?: ChatGenerationOverrides,
) {
  const thoughts: string[] = [];
  const maxDepth =
    generationOverride(
      generation,
      "promptSettings",
      activePreset.promptSettings,
    )?.maxThoughtTagDepth ?? -1;
  content = content.replace(
    /<Thoughts>(.+)<\/Thoughts>/gms,
    (_match, thought) => {
      if (maxDepth === -1 || maxDepth - messageCount <= index) {
        thoughts.push(thought);
      }
      return "";
    },
  );
  return { content, thoughts };
}

async function resolveHistoryMessagePayload(
  message: Message,
  index: number,
  currentChar: character,
  nowChatroom: character | groupChat,
  chatTarget: ChatExecutionTarget,
  activePreset: PresetSettings,
  generation?: ChatGenerationOverrides,
  scriptContext?: ScriptExecutionContext,
) {
  const parsed = risuChatParser(message.data, {
    chara: currentChar,
    role: message.role,
    chatTarget,
  });
  const processed = generation?.suppressTriggers
    ? { data: parsed, emoChanged: false }
    : await processScriptFull(
        nowChatroom,
        parsed,
        "editprocess",
        index,
        { chatRole: message.role },
        chatTarget,
        scriptContext,
      );
  const extracted = extractInlayReferences(processed.data, message.role);
  const resolved = await resolveInlays(
    extracted.content,
    extracted.inlays,
    activePreset,
  );
  const content = await resolveAssetPrompts(
    resolved.content,
    resolved.multimodals,
    currentChar,
    nowChatroom,
    generation?.moduleIds,
  );
  return { content, multimodals: resolved.multimodals };
}

async function formatHistoryMessage(
  message: Message,
  index: number,
  messageCount: number,
  currentChar: character,
  nowChatroom: character | groupChat,
  usingPromptTemplate: boolean,
  findCharacter: (id: string) => character,
  chatTarget: ChatExecutionTarget,
  activePreset: PresetSettings,
  generation?: ChatGenerationOverrides,
  scriptContext?: ScriptExecutionContext,
): Promise<OpenAIChat> {
  message.chatId ??= v4();
  const payload = await resolveHistoryMessagePayload(
    message,
    index,
    currentChar,
    nowChatroom,
    chatTarget,
    activePreset,
    generation,
    scriptContext,
  );
  const roleResult = resolveMessageRole(
    message,
    currentChar,
    nowChatroom,
    usingPromptTemplate,
    findCharacter,
    payload.content,
    chatTarget,
    activePreset,
    generation,
  );
  const thoughtResult = extractThoughts(
    roleResult.content,
    index,
    messageCount,
    activePreset,
    generation,
  );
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
  const chats = exampleMessage(
    options.currentChar,
    await getUserName(options.chatTarget),
    options.chatTarget,
  );
  let currentTokens =
    options.currentTokens + (await options.tokenizer.tokenizeChats(chats));
  const promptSettings = generationOverride(
    options.generation,
    "promptSettings",
    activePreset.promptSettings,
  );
  if (
    !activePreset.aiModel.startsWith("novelai") &&
    !promptSettings?.trimStartNewChat
  ) {
    chats.push({
      role: "system",
      content: "[Start a new chat]",
      memo: "NewChat",
    });
  }

  const firstMessage = await addFirstMessage(
    chats,
    options.currentChar,
    options.nowChatroom,
    options.currentChat,
    options.usingPromptTemplate,
    options.chatTarget,
    activePreset,
    options.generation,
    scriptContext,
  );
  if (firstMessage) {
    currentTokens += await options.tokenizer.tokenizeChat(firstMessage);
  }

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

  currentChat = triggerResult.chat;
  if (currentChat.id && currentChat.id === activeSelection.chatId) {
    const chatPatch = diffChatUpdate(beforeChat, currentChat);
    if (chatPatch) {
      const sql = await getSqlStorage();
      await sql.chat.update(currentChat.id, chatPatch);
    }
  }
  active = getActiveMessages(currentChat);
  currentTokens += triggerResult.tokens;
  return {
    stopSending: !!triggerResult.stopSending,
    currentChat,
    currentTokens,
    active,
    triggerResult,
  };
}

async function appendHistoryMessages(
  options: BuildChatHistoryOptions,
  chats: OpenAIChat[],
  messages: Message[],
  currentTokens: number,
  activePreset: PresetSettings,
  scriptContext?: ScriptExecutionContext,
) {
  const historyStart = chats.length;
  for (let index = 0; index < messages.length; index++) {
    chats.push(
      await formatHistoryMessage(
        messages[index],
        index,
        messages.length,
        options.currentChar,
        options.nowChatroom,
        options.usingPromptTemplate,
        options.findCharacter,
        options.chatTarget,
        activePreset,
        options.generation,
        scriptContext,
      ),
    );
  }

  return (
    currentTokens +
    (await options.tokenizer.tokenizeChats(chats.slice(historyStart)))
  );
}

async function collectDepthPrompts(
  options: BuildChatHistoryOptions,
  currentTokens: number,
) {
  const depthPrompts = options.lorePrompt.actives.filter(
    (prompt) =>
      (prompt.pos === "depth" && prompt.depth > 0) ||
      prompt.pos === "reverse_depth",
  );
  if (depthPrompts.length > 0) {
    const depthPromptChats: OpenAIChat[] = depthPrompts.map((depthPrompt) => ({
      role: depthPrompt.role,
      content: risuChatParser(options.resolvePosition(depthPrompt.prompt), {
        chara: options.currentChar,
        chatTarget: options.chatTarget,
      }),
    }));
    currentTokens += await options.tokenizer.tokenizeChats(depthPromptChats);
  }

  return { depthPrompts: depthPrompts as DepthPrompt[], currentTokens };
}

export async function buildChatHistory(options: BuildChatHistoryOptions) {
  let { currentChat } = options;
  const sql = await getSqlStorage();
  const activePresetHandle = await sql.preset.active.get();
  const activePresetId =
    activePresetHandle?.id ??
    (await sql.preset.list({ offset: 0, limit: 1 }))[0]?.id ??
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

  currentTokens = await appendHistoryMessages(
    options,
    chats,
    triggered.active.messages,
    currentTokens,
    activePreset,
    scriptContext,
  );
  const depth = await collectDepthPrompts(options, currentTokens);
  return {
    stopSending: false as const,
    chats,
    currentChat,
    currentTokens: depth.currentTokens,
    triggerResult: triggered.triggerResult,
    depthPrompts: depth.depthPrompts,
  };
}
