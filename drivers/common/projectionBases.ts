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
 * Creates a fresh character projection base with protocol defaults.
 * 프로토콜 기본값으로 새 캐릭터 투영 기준 객체를 만듭니다.
 *
 * @returns A fresh typed character base. 새로 만든 타입 캐릭터 기준 객체입니다.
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
 * Creates a fresh group chat projection base with protocol defaults.
 * 프로토콜 기본값으로 새 그룹 채팅 투영 기준 객체를 만듭니다.
 *
 * @returns A fresh typed group chat base. 새로 만든 타입 그룹 채팅 기준 객체입니다.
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
 * Creates a fresh chat projection base with empty required fields.
 * 빈 필수 필드로 새 채팅 투영 기준 객체를 만듭니다.
 *
 * @returns A fresh typed chat base. 새로 만든 타입 채팅 기준 객체입니다.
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
 * Creates a fresh module projection base with empty required fields.
 * 빈 필수 필드로 새 모듈 투영 기준 객체를 만듭니다.
 *
 * @returns A fresh typed module base. 새로 만든 타입 모듈 기준 객체입니다.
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
 * Creates a fresh persona projection base with empty required fields.
 * 빈 필수 필드로 새 페르소나 투영 기준 객체를 만듭니다.
 *
 * @returns A fresh typed persona base. 새로 만든 타입 페르소나 기준 객체입니다.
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
 * Creates a fresh author note projection base with empty required fields.
 * 빈 필수 필드로 새 작성자 노트 투영 기준 객체를 만듭니다.
 *
 * @returns A fresh typed author note base. 새로 만든 타입 작성자 노트 기준 객체입니다.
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
 * Returns a preset projection base carrying every protocol default.
 * 모든 프로토콜 기본값을 담은 프리셋 투영 기준 객체를 반환합니다.
 *
 * @returns A typed preset base. 타입 프리셋 기준 객체입니다.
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
 * Creates a fresh prompt settings projection base with empty defaults.
 * 빈 기본값으로 새 프롬프트 설정 투영 기준 객체를 만듭니다.
 *
 * @returns A fresh typed prompt settings base. 새로 만든 타입 프롬프트 설정 기준 객체입니다.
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
