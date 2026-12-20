import { readNote, resolveNote } from "../../chat/authorNote";
import type {
  Message,
  groupChat,
} from "@risuai/protocol/domain/database.ts";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
import {
  PRESET_SETTING_KEYS,
  createPresetSettings,
  type PresetSettings,
} from "@risuai/protocol/domain/presetSchema.ts";
import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";

type Chat = ChatFields & { message: Message[] };

/**
 * Runtime preset and global settings needed to prepare prompt sections.
 * 프롬프트 구간 준비에 필요한 런타임 프리셋 및 전역 설정입니다.
 */
export interface PromptRuntimeSettings {
  preset: PresetSettings;
  jailbreakToggle: boolean;
  chainOfThought: boolean;
  additionalPrompt: string;
  descriptionPrefix: string;
  illustration: SettingFields["illustration"];
  useChatIllustrations: boolean;
  promptInfoInsideChat: boolean;
  promptTextInfoInsideChat: boolean;
  automaticCachePoint: boolean;
}
import { safeStructuredClone } from "../../util/polyfill";
import { getAuthorNoteDefaultText, getPersonaPrompt } from "../../util/util";
import { risuChatParser } from "../scripts/scripts";
import { additionalInformations } from "../embedding/addinfo";
import { loadLoreBookV3Prompt } from "../lorebook/lorebook.svelte";
import type {
  PromptItem,
  PromptRole,
} from "@risuai/protocol/domain/promptTypes.ts";
import {
  generationOverride,
  type ChatGenerationOverrides,
} from "./generationContext";
import type { OpenAIChat, PromptSections } from "@risuai/chat-core/types.ts";
export type { PromptSections } from "@risuai/chat-core/types.ts";

export const PROMPT_ROLE_TO_OPENAI = {
  system: "system",
  user: "user",
  bot: "assistant",
} as const;

export function applyPromptBlockRole(chats: OpenAIChat[], role?: PromptRole) {
  if (!role) return;
  for (const chat of chats) chat.role = PROMPT_ROLE_TO_OPENAI[role];
}

function createPromptSections(): PromptSections {
  return {
    main: [],
    jailbreak: [],
    chats: [],
    lorebook: [],
    globalNote: [],
    authorNote: [],
    lastChat: [],
    description: [],
    postEverything: [],
    personaPrompt: [],
  };
}

function ensurePostEverythingCard(template: PromptItem[]) {
  if (!template.some((card) => card.type === "postEverything")) {
    template.push({ type: "postEverything" });
  }
}

function getUtilityBotTemplate(): PromptItem[] {
  return [
    { type: "plain", text: "", role: "system", type2: "main" },
    { type: "description" },
    { type: "lorebook" },
    { type: "chat", rangeStart: 0, rangeEnd: "end" },
    { type: "plain", text: "", role: "system", type2: "globalNote" },
    { type: "postEverything" },
  ];
}

function resolvePromptTemplate(
  currentChar: character,
  runtime: PromptRuntimeSettings,
  generation?: ChatGenerationOverrides,
) {
  let promptTemplate = safeStructuredClone(
    generationOverride(
      generation,
      "promptTemplate",
      runtime.preset.promptTemplate,
    ),
  );
  const usingPromptTemplate = !!promptTemplate;
  if (promptTemplate) ensurePostEverythingCard(promptTemplate);

  if (
    currentChar.utilityBot &&
    !(
      usingPromptTemplate &&
      generationOverride(
        generation,
        "promptSettings",
        runtime.preset.promptSettings,
      ).utilOverride
    )
  ) {
    promptTemplate = getUtilityBotTemplate();
  }

  return { promptTemplate, usingPromptTemplate };
}

function parseLegacyPrompt(data: string): OpenAIChat[] {
  const normalized = data.startsWith("@@") ? data : `@@system\n${data}`;
  const parts = normalized.split(/@@@?(user|assistant|system)\n/);
  const chats: OpenAIChat[] = [];
  for (let i = 1; i < parts.length; i += 2) {
    chats.push({
      role: parts[i] as "user" | "assistant" | "system",
      content: parts[i + 1]?.trim() || "",
    });
  }

  return chats;
}

function buildLegacyMainPrompts(
  sections: PromptSections,
  currentChar: character,
  runtime: PromptRuntimeSettings,
  target?: ChatExecutionTarget,
  generation?: ChatGenerationOverrides,
) {
  const baseMainPrompt = generationOverride(
    generation,
    "mainPrompt",
    runtime.preset.mainPrompt,
  );
  const mainPrompt =
    currentChar.systemPrompt?.replaceAll("{{original}}", baseMainPrompt) ||
    baseMainPrompt;
  const promptPreprocess = generationOverride(
    generation,
    "promptPreprocess",
    runtime.preset.promptPreprocess,
  );
  const additionalPrompt =
    runtime.additionalPrompt && promptPreprocess
      ? `\n${runtime.additionalPrompt}`
      : "";
  sections.main.push(
    ...parseLegacyPrompt(
      risuChatParser(mainPrompt + additionalPrompt, {
        chara: currentChar,
        chatTarget: target,
      }),
    ),
  );
  if (
    generationOverride(
      generation,
      "jailbreakToggle",
      runtime.jailbreakToggle,
    )
  ) {
    sections.jailbreak.push(
      ...parseLegacyPrompt(
        risuChatParser(
          generationOverride(
            generation,
            "jailbreak",
            runtime.preset.jailbreak,
          ),
          {
            chara: currentChar,
            chatTarget: target,
          },
        ),
      ),
    );
  }
}

function buildLegacyGlobalNote(
  sections: PromptSections,
  currentChar: character,
  runtime: PromptRuntimeSettings,
  target?: ChatExecutionTarget,
  generation?: ChatGenerationOverrides,
) {
  const baseGlobalNote = generationOverride(
    generation,
    "globalNote",
    runtime.preset.globalNote,
  );
  const globalNote =
    currentChar.replaceGlobalNote?.replaceAll("{{original}}", baseGlobalNote) ||
    baseGlobalNote;
  sections.globalNote.push(
    ...parseLegacyPrompt(
      risuChatParser(globalNote, { chara: currentChar, chatTarget: target }),
    ),
  );
}

function buildLegacyPromptSections(
  sections: PromptSections,
  currentChar: character,
  promptTemplate: PromptItem[] | null | undefined,
  runtime: PromptRuntimeSettings,
  target?: ChatExecutionTarget,
  generation?: ChatGenerationOverrides,
) {
  if (currentChar.utilityBot || promptTemplate) return;
  buildLegacyMainPrompts(sections, currentChar, runtime, target, generation);
  buildLegacyGlobalNote(sections, currentChar, runtime, target, generation);
}

async function buildAuthorAndControlPrompts(
  sections: PromptSections,
  currentChar: character,
  currentChat: Chat,
  usingPromptTemplate: boolean,
  runtime: PromptRuntimeSettings,
  target?: ChatExecutionTarget,
  generation?: ChatGenerationOverrides,
) {
  const authorNote = resolveNote(
    target?.authorNoteContent ?? currentChat.note,
    await getAuthorNoteDefaultText(),
  );
  if (authorNote) {
    sections.authorNote.push({
      role: "system",
      content: risuChatParser(authorNote, {
        chara: currentChar,
        chatTarget: target,
      }),
    });
  }

  const promptSettings = generationOverride(
    generation,
    "promptSettings",
    runtime.preset.promptSettings,
  );
  if (
    runtime.chainOfThought &&
    !(usingPromptTemplate && promptSettings.customChainOfThought)
  ) {
    sections.postEverything.push({
      role: "system",
      content:
        "<instruction> - before respond everything, Think step by step as a ai assistant how would you respond inside <Thoughts> xml tag. this must be less than 5 paragraphs.</instruction>",
    });
  }
}

async function buildDescriptionText(
  currentChar: character,
  currentChat: Chat,
  runtime: PromptRuntimeSettings,
  target?: ChatExecutionTarget,
  generation?: ChatGenerationOverrides,
) {
  const promptPreprocess = generationOverride(
    generation,
    "promptPreprocess",
    runtime.preset.promptPreprocess,
  );
  let description = risuChatParser(
    (promptPreprocess ? runtime.descriptionPrefix : "") +
      currentChar.desc,
    { chara: currentChar, chatTarget: target },
  );
  const additionalInfo = await additionalInformations(
    currentChar,
    currentChat,
    target,
  );
  if (additionalInfo) {
    description += `\n\n${risuChatParser(additionalInfo, {
      chara: currentChar,
      chatTarget: target,
    })}`;
  }

  if (currentChar.personality) {
    description += risuChatParser(
      `\n\nDescription of {{char}}: ${currentChar.personality}`,
      { chara: currentChar, chatTarget: target },
    );
  }

  if (currentChar.scenario) {
    description += risuChatParser(
      `\n\nCircumstances and context of the dialogue: ${currentChar.scenario}`,
      { chara: currentChar, chatTarget: target },
    );
  }

  return description;
}

function appendGroupSpeakerInstruction(
  sections: PromptSections,
  currentChar: character,
  nowChatroom: character | groupChat,
) {
  if (nowChatroom.type !== "group") return;
  sections.postEverything.push({
    role: "system",
    content: `[Write the next reply only as ${currentChar.name}]`,
  });
}

async function buildDescriptionPrompt(
  sections: PromptSections,
  currentChar: character,
  currentChat: Chat,
  nowChatroom: character | groupChat,
  runtime: PromptRuntimeSettings,
  target?: ChatExecutionTarget,
  generation?: ChatGenerationOverrides,
) {
  const prompt: OpenAIChat = {
    role: "system",
    content: await buildDescriptionText(
      currentChar,
      currentChat,
      runtime,
      target,
      generation,
    ),
  };
  sections.description.push(prompt);
  appendGroupSpeakerInstruction(sections, currentChar, nowChatroom);
  return prompt;
}

type LorePrompt = Awaited<ReturnType<typeof loadLoreBookV3Prompt>>;

function createPositionResolver(lorePrompt: LorePrompt) {
  const positionRegex = /{{position::(.+?)}}/g;
  return (text: string, maxDepth = 5) => {
    let result = text;
    for (let depth = 0; depth < maxDepth; depth++) {
      let replaced = false;
      result = result.replace(positionRegex, (_match, position) => {
        replaced = true;
        return lorePrompt.actives
          .filter((active) => active.pos === `pt_${position}`)
          .map((active) => active.prompt)
          .join("\n");
      });
      if (!replaced) break;
    }
    return result.replace(positionRegex, "");
  };
}

function buildLorebookSections(
  sections: PromptSections,
  currentChar: character,
  lorePrompt: LorePrompt,
  resolvePosition: (text: string, maxDepth?: number) => string,
  target?: ChatExecutionTarget,
) {
  const toChat = (lorebook: LorePrompt["actives"][number]): OpenAIChat => ({
    role: lorebook.role,
    content: risuChatParser(resolvePosition(lorebook.prompt), {
      chara: currentChar,
      chatTarget: target,
    }),
  });

  for (const lorebook of lorePrompt.actives) {
    if (lorebook.pos === "" && lorebook.inject === null) {
      sections.lorebook.push(toChat(lorebook));
      continue;
    }
    if (
      lorebook.pos === "after_desc" ||
      lorebook.pos === "personality" ||
      lorebook.pos === "scenario"
    ) {
      sections.description.push(toChat(lorebook));
      continue;
    }
    if (lorebook.pos === "before_desc") {
      sections.description.unshift(toChat(lorebook));
      continue;
    }
  }
}

function appendDepthZeroLorebookPrompts(
  sections: PromptSections,
  currentChar: character,
  lorePrompt: LorePrompt,
  resolvePosition: (text: string, maxDepth?: number) => string,
  target?: ChatExecutionTarget,
) {
  const append = (assistant: boolean) => {
    for (const lorebook of lorePrompt.actives) {
      if (
        lorebook.pos === "depth" &&
        lorebook.depth === 0 &&
        (lorebook.role === "assistant") === assistant
      ) {
        sections.postEverything.push({
          role: lorebook.role,
          content: risuChatParser(resolvePosition(lorebook.prompt), {
            chara: currentChar,
            chatTarget: target,
          }),
        });
      }
    }
  };

  append(false);
  // Assistant depth-0 lorebooks must remain after user/system lorebooks.
  append(true);
}

async function addPersonaAndInlayPrompts(
  sections: PromptSections,
  currentChar: character,
  target?: ChatExecutionTarget,
) {
  const personaPrompt = await getPersonaPrompt(target);
  if (personaPrompt) {
    sections.personaPrompt.push({
      role: "system",
      content: risuChatParser(personaPrompt, {
        chara: currentChar,
        chatTarget: target,
      }),
    });
  }

  if (!currentChar.inlayViewScreen) return;
  const newGenData = currentChar.newGenData;
  if (!newGenData) return;
  if (currentChar.viewScreen === "emotion") {
    sections.postEverything.push({
      role: "system",
      content: newGenData.emotionInstructions.replaceAll(
        "{{slot}}",
        currentChar.emotionImages.map((asset) => asset[0]).join(", "),
      ),
    });
  } else if (currentChar.viewScreen === "imggen") {
    sections.postEverything.push({
      role: "system",
      content: newGenData.instructions,
    });
  }
}

function createPositionParser(
  lorePrompt: LorePrompt,
  resolvePosition: (text: string, maxDepth?: number) => string,
) {
  const injections = lorePrompt.actives.filter(
    (active) => active.inject && !active.inject.lore,
  );
  const byLocation = new Map<string, typeof injections>();
  for (const injection of injections) {
    const inject = injection.inject;
    if (!inject) continue;
    const entries = byLocation.get(inject.location) ?? [];
    entries.push(injection);
    byLocation.set(inject.location, entries);
  }

  return (text: string, location: string) => {
    for (const lore of byLocation.get(location) ?? []) {
      const inject = lore.inject;
      if (!inject) continue;
      switch (inject.operation) {
        case "append":
          text += ` ${lore.prompt}`;
          break;
        case "prepend":
          text = `${lore.prompt} ${text}`;
          break;
        case "replace":
          text = text.replace(inject.param, lore.prompt);
          break;
      }
    }

    return resolvePosition(text);
  };
}

function createDescriptionPromptGetter(
  sections: PromptSections,
  lorePrompt: LorePrompt,
) {
  const beforeDescriptionCount = lorePrompt.actives.filter(
    (active) => active.pos === "before_desc",
  ).length;
  return (role?: PromptRole) => {
    const prompts = safeStructuredClone(sections.description);
    applyPromptBlockRole([prompts[beforeDescriptionCount]], role);
    return prompts;
  };
}

/**
 * Prepares description, persona, lore and control sections for a chat generation request.
 *
 * 한국어: 채팅 생성 요청에 사용할 설명·페르소나·로어·제어 프롬프트 구간을 준비하는 함수.
 *
 * @param currentChar - Character being generated. / 답변을 생성할 캐릭터.
 * @param currentChat - Chat snapshot supplying notes and history metadata. / 메모·이력 메타데이터를 제공하는 채팅 사본.
 * @param nowChatroom - Current one-to-one or group room. / 현재 1:1 또는 그룹 채팅방.
 * @param target - Stable variable/script target. / 안정적인 변수·스크립트 대상.
 * @param generation - Optional isolated generation overrides. / 선택적 독립 생성 변경값.
 * @remarks
 * Returns the isolated description content separately for illustrations, before lore is merged into it.
 * 한국어: 삽화에 사용할 설명 내용은 로어가 설명 구간에 합쳐지기 전의 독립 값으로 별도 반환.
 */
export async function preparePromptSections(
  currentChar: character,
  currentChat: Chat,
  nowChatroom: character | groupChat,
  target?: ChatExecutionTarget,
  generation?: ChatGenerationOverrides,
) {
  const [authorNoteContent, sql] = await Promise.all([
    target?.authorNoteContent ?? readNote(currentChat),
    getSqlStorage(),
  ]);
  const [activePresetSettings, settingValues] = await Promise.all([
    (async (): Promise<PresetSettings> => {
      const active = await sql.preset.active.get();
      let targetId: string | null = active?.id ?? null;
      if (!targetId) {
        const first = await sql.preset.list({ offset: 0, limit: 1 });
        targetId = first[0]?.id ?? null;
      }
      if (!targetId) return createPresetSettings();
      const raw = await sql.preset.read(
        targetId,
        "id",
        "position",
        "name",
        "image",
        ...PRESET_SETTING_KEYS,
      );
      return createPresetSettings(raw);
    })(),
    sql.setting.getMany([
      "jailbreakToggle",
      "chainOfThought",
      "additionalPrompt",
      "descriptionPrefix",
      "illustration",
      "useChatIllustrations",
      "promptInfoInsideChat",
      "promptTextInfoInsideChat",
      "automaticCachePoint",
    ]),
  ]);
  const runtime: PromptRuntimeSettings = {
    preset: activePresetSettings,
    jailbreakToggle: settingValues.jailbreakToggle ?? false,
    chainOfThought: settingValues.chainOfThought ?? false,
    additionalPrompt: settingValues.additionalPrompt ?? "",
    descriptionPrefix: settingValues.descriptionPrefix ?? "",
    illustration: settingValues.illustration,
    useChatIllustrations: settingValues.useChatIllustrations === true,
    promptInfoInsideChat: settingValues.promptInfoInsideChat ?? false,
    promptTextInfoInsideChat: settingValues.promptTextInfoInsideChat ?? false,
    automaticCachePoint: settingValues.automaticCachePoint ?? false,
  };
  const sections = createPromptSections();
  const scopedTarget: ChatExecutionTarget = {
    characterId: nowChatroom.chaId ?? "",
    chatId: currentChat.id ?? "",
    ...target,
    authorNoteContent,
    globalVariables: generation?.chatVariables ?? target?.globalVariables,
  };
  const { promptTemplate, usingPromptTemplate } = resolvePromptTemplate(
    currentChar,
    runtime,
    generation,
  );
  buildLegacyPromptSections(
    sections,
    currentChar,
    promptTemplate,
    runtime,
    scopedTarget,
    generation,
  );
  await buildAuthorAndControlPrompts(
    sections,
    currentChar,
    currentChat,
    usingPromptTemplate,
    runtime,
    scopedTarget,
    generation,
  );

  const descriptionPrompt = await buildDescriptionPrompt(
    sections,
    currentChar,
    currentChat,
    nowChatroom,
    runtime,
    scopedTarget,
    generation,
  );
  const lorePrompt = await loadLoreBookV3Prompt(scopedTarget, {
    chat: currentChat,
    moduleIds: generation?.moduleIds,
    chatVariables: generation?.chatVariables,
  });
  const resolvePosition = createPositionResolver(lorePrompt);
  buildLorebookSections(
    sections,
    currentChar,
    lorePrompt,
    resolvePosition,
    scopedTarget,
  );
  await addPersonaAndInlayPrompts(sections, currentChar, scopedTarget);
  appendDepthZeroLorebookPrompts(
    sections,
    currentChar,
    lorePrompt,
    resolvePosition,
    scopedTarget,
  );

  return {
    runtime,
    illustrationDescription: descriptionPrompt.content,
    authorNoteContent,
    unformated: sections,
    promptTemplate,
    usingPromptTemplate,
    lorepmt: lorePrompt,
    resolvePosition,
    positionParser: createPositionParser(lorePrompt, resolvePosition),
    getDescriptionPrompts: createDescriptionPromptGetter(sections, lorePrompt),
  };
}
