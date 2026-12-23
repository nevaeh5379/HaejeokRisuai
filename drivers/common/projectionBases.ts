import type { AuthorNoteFields } from "../../shared/protocol/domain/authorNote.ts";
import type { CharacterFields } from "../../shared/protocol/domain/character.ts";
import type { ChatFields } from "../../shared/protocol/domain/chat.ts";
import type { GroupChatFields } from "../../shared/protocol/domain/groupChat.ts";
import type { ModuleFields } from "../../shared/protocol/domain/module.ts";
import type { PersonaFields } from "../../shared/protocol/domain/persona.ts";
import type { PromptFields } from "../../shared/protocol/domain/prompt.ts";
import type { PresetFields } from "../../shared/protocol/domain/preset.ts";
import { createPresetSettings } from "../../shared/protocol/domain/presetSchema.ts";

/**
 * Creates a character projection base with protocol defaults.
 * 프로토콜 기본값으로 캐릭터 투영 기준 객체를 만든다.
 */
export function characterFieldsBase(): CharacterFields {
  return {
    type: "character",
    name: "",
    firstMessage: "",
    desc: "",
    notes: "",
    viewScreen: "none",
    bias: [],
    emotionImages: [],
    globalLore: [],
    chaId: "",
    sdData: [],
    customscript: [],
    triggerscript: [],
    utilityBot: false,
    exampleMessage: "",
    creatorNotes: "",
    systemPrompt: "",
    postHistoryInstructions: "",
    alternateGreetings: [],
    tags: [],
    creator: "",
    characterVersion: "",
    personality: "",
    scenario: "",
    firstMsgIndex: -1,
    replaceGlobalNote: "",
    additionalText: "",
  };
}

/**
 * Creates a group chat projection base with protocol defaults.
 * 프로토콜 기본값으로 그룹 채팅 투영 기준 객체를 만든다.
 */
export function groupChatFieldsBase(): GroupChatFields {
  return {
    type: "group",
    chaId: "",
    name: "",
    firstMessage: "",
    viewScreen: "none",
    characters: [],
    characterTalks: [],
    characterActive: [],
    globalLore: [],
    autoMode: false,
    useCharacterLore: false,
    emotionImages: [],
    customscript: [],
  };
}

/**
 * Creates a chat projection base with empty required fields.
 * 빈 필수 필드로 채팅 투영 기준 객체를 만든다.
 */
export function chatFieldsBase(): ChatFields {
  return {
    id: "",
    characterId: "",
    position: 0,
    note: "",
    name: "",
    localLore: [],
  };
}

/**
 * Creates a module projection base with empty required fields.
 * 빈 필수 필드로 모듈 투영 기준 객체를 만든다.
 */
export function moduleFieldsBase(): ModuleFields {
  return {
    id: "",
    position: 0,
    name: "",
    description: "",
  };
}

/**
 * Creates a persona projection base with empty required fields.
 * 빈 필수 필드로 페르소나 투영 기준 객체를 만든다.
 */
export function personaFieldsBase(): PersonaFields {
  return {
    id: "",
    position: 0,
    personaPrompt: "",
    name: "",
    icon: "",
  };
}

/**
 * Creates an author note projection base with empty required fields.
 * 빈 필수 필드로 작성자 노트 투영 기준 객체를 만든다.
 */
export function authorNoteFieldsBase(): AuthorNoteFields {
  return {
    id: "",
    name: "",
    content: "",
    updatedAt: 0,
  };
}

let cachedPresetBase: PresetFields | null = null;

/**
 * Returns a cached preset projection base with protocol defaults.
 * 프로토콜 기본값을 담은 캐시된 프리셋 투영 기준 객체를 반환한다.
 */
export function presetFieldsBase(): PresetFields {
  cachedPresetBase ??= {
    ...createPresetSettings(),
    id: "",
    position: 0,
    name: "",
  };
  return cachedPresetBase;
}

/**
 * Creates a prompt settings projection base with protocol defaults.
 * 프로토콜 기본값으로 프롬프트 설정 투영 기준 객체를 만든다.
 */
export function promptFieldsBase(): PromptFields {
  const preset = createPresetSettings();
  return {
    mainPrompt: preset.mainPrompt,
    jailbreak: preset.jailbreak,
    globalNote: preset.globalNote,
    additionalPrompt: "",
    supaMemoryPrompt: "",
    emotionPrompt: "",
    emotionPrompt2: "",
    autoSuggestPrompt: preset.autoSuggestPrompt,
    translatorPrompt: "",
    instructChatTemplate: preset.instructChatTemplate,
    JinjaTemplate: preset.JinjaTemplate,
    customTokenizer: "",
    promptTemplate: preset.promptTemplate,
    promptSettings: preset.promptSettings,
    customPromptTemplateToggle: preset.customPromptTemplateToggle,
  };
}
