import type { Database } from "@risuai/protocol/domain/legacy/database.ts";
import { isNodeServer, isTauri } from "../../core/platform";
import { defaultHotkeys } from "../../gui/defaulthotkeys";
import { createHypaV3Preset } from "../../process/memory/hypav3Preset";
import { normalizeTranslatorPresetState } from "../../translator/presets";
import { safeStructuredClone } from "../../util/polyfill";
import { applyLocalBackupPerformanceDefaults } from "../backup/localBackupPerformance";
import { presetTemplate } from "../presets/presetDefaults";
import { normalizePromptTemplate } from "../presets/promptTemplateNormalization";
import type { LegacyDatabaseSnapshot } from "./legacyDatabaseSchema";

type NormalizedDatabaseTarget = Database | LegacyDatabaseSnapshot;

type LegacyPresetFieldTarget = {
  NAIsettings?: Database["NAIsettings"];
  NAISettings?: Database["NAIsettings"];
  presetRegex?: Database["presetRegex"];
  regex?: Database["presetRegex"];
  reasoningEffort?: Database["reasoningEffort"];
  reasonEffort?: Database["reasoningEffort"];
};

const DEFAULT_FORMATTING_ORDER: Database["formatingOrder"] = [
  "main",
  "description",
  "personaPrompt",
  "chats",
  "lastChat",
  "jailbreak",
  "lorebook",
  "globalNote",
  "authorNote",
];

const FALLBACK_MODEL_KEYS = [
  "model",
  "memory",
  "emotion",
  "translate",
  "otherAx",
] as const;

/**
 * Migrates legacy preset field aliases in place.
 * 레거시 프리셋 필드 별칭을 제자리에서 마이그레이션함.
 */
function migrateLegacyPresetFields(root: LegacyPresetFieldTarget): void {
  if (root.NAISettings == null && root.NAIsettings != null) {
    root.NAISettings = root.NAIsettings;
  }
  if (root.regex == null && root.presetRegex != null) {
    root.regex = root.presetRegex;
  }
  if (root.reasonEffort == null && root.reasoningEffort != null) {
    root.reasonEffort = root.reasoningEffort;
  }
  delete root.NAIsettings;
  delete root.presetRegex;
  delete root.reasoningEffort;
}

/**
 * Normalizes formatting order, lorebook container state, and prompt template.
 * 포맷팅 순서, 로어북 컨테이너 상태, 프롬프트 템플릿을 정규화함.
 */
function normalizeFormattingAndLore(data: NormalizedDatabaseTarget): void {
  if (data.formatingOrder.length === 0) {
    data.formatingOrder = [...DEFAULT_FORMATTING_ORDER];
  } else if (!data.formatingOrder.includes("personaPrompt")) {
    data.formatingOrder.splice(
      data.formatingOrder.indexOf("main"),
      0,
      "personaPrompt",
    );
  }
  if (data.loreBook.length === 0) {
    data.loreBookPage = 0;
    data.loreBook = [{ name: "My First LoreBook", data: [] }];
  } else if (data.loreBook.length < data.loreBookPage) {
    data.loreBookPage = 0;
  }
  if ("promptTemplate" in data && Array.isArray(data.promptTemplate)) {
    data.promptTemplate = normalizePromptTemplate(data.promptTemplate) ?? [];
  }
}

/**
 * Migrates single legacy ComfyUI workflow string into the workflows array.
 * 단일 레거시 ComfyUI 워크플로우 문자열을 워크플로우 배열로 마이그레이션함.
 */
function normalizeComfyWorkflows(data: NormalizedDatabaseTarget): void {
  const comfy = data.comfyConfig;
  if (!("workflows" in comfy) || !Array.isArray(comfy.workflows)) return;
  const workflows = comfy.workflows.map((item, index) => ({
    id: item.id || `workflow-${index}`,
    name: item.name,
    workflow: item.workflow,
  }));
  if (workflows.length === 0 && comfy.workflow) {
    workflows.push({
      id: "legacy",
      name: "Workflow",
      workflow: comfy.workflow,
    });
    comfy.workflow = "";
  }
  comfy.workflows = workflows;
  if (!workflows.some((item) => item.id === comfy.selectedWorkflowId)) {
    comfy.selectedWorkflowId = workflows[0]?.id ?? "";
  }
}

/**
 * Appends newly introduced default hotkeys and enforces scroll-hotkey preference.
 * 새로 추가된 기본 단축키를 보충하고 활성 캐릭터 스크롤 단축키 설정을 반영함.
 */
function normalizeHotkeys(data: NormalizedDatabaseTarget): void {
  if (data.hotkeys.length === 0) {
    data.hotkeys = safeStructuredClone(defaultHotkeys);
  } else {
    const existingActions = new Set(data.hotkeys.map((hotkey) => hotkey.action));
    const missingHotkeys = defaultHotkeys.filter(
      (hotkey) => !existingActions.has(hotkey.action),
    );
    if (missingHotkeys.length > 0) {
      data.hotkeys = [...data.hotkeys, ...safeStructuredClone(missingHotkeys)];
    }
  }
  if (!data.enableScrollToActiveChar) {
    data.hotkeys = data.hotkeys.filter(
      (hotkey) => hotkey.action !== "scrollToActiveChar",
    );
  }
}

/**
 * Normalizes HypaV3 presets, translator presets, overload flag, and fallback models.
 * HypaV3 프리셋, 번역 프리셋, 과부하 플래그, 폴백 모델을 정규화함.
 */
function normalizeFeatureMigrations(data: NormalizedDatabaseTarget): void {
  if (data.hypaV3Presets.length === 0) {
    const prompt =
      data.hypaV3Settings.summarizationPrompt || data.supaMemoryPrompt;
    data.hypaV3Presets = [
      createHypaV3Preset("Default", {
        ...data.hypaV3Settings,
        summarizationPrompt: prompt,
      }),
    ];
  } else {
    data.hypaV3Presets = data.hypaV3Presets.map((entry, index) =>
      createHypaV3Preset(entry.name || `Preset ${index + 1}`, entry.settings),
    );
  }
  const translator = normalizeTranslatorPresetState({
    translatorPrompt: data.translatorPrompt,
    translatorMaxResponse: data.translatorMaxResponse,
    translatorPresets: data.translatorPresets,
    translatorPresetId: data.translatorPresetId,
  });
  data.translatorPrompt = translator.translatorPrompt;
  data.translatorMaxResponse = translator.translatorMaxResponse;
  data.translatorPresets = translator.translatorPresets;
  data.translatorPresetId = translator.translatorPresetId;
  if (data.antiClaudeOverload) {
    data.antiClaudeOverload = false;
    data.antiServerOverloads = true;
  }
  for (const key of FALLBACK_MODEL_KEYS) {
    data.fallbackModels[key] = data.fallbackModels[key].filter(Boolean);
  }
}

/**
 * Applies platform runtime constraints and local backup performance bounds.
 * 플랫폼 런타임 제약과 로컬 백업 성능 한도를 적용함.
 */
function normalizeRuntimePolicy(data: NormalizedDatabaseTarget): void {
  if ("localBackupDatabasePageRecords" in data) {
    applyLocalBackupPerformanceDefaults(data);
  }
  if (!isNodeServer && !isTauri) {
    data.promptInfoInsideChat = false;
  }
}

/**
 * Mirrors legacy persona fields into the normalized persona shape.
 * 레거시 페르소나 필드를 정규화된 페르소나 형태로 반영함.
 */
function normalizeLegacyPersonaMirrors(data: NormalizedDatabaseTarget): {
  username: string;
  userIcon: string;
  userNote: string;
  personaPrompt: string;
} {
  const username = data.username || "User";
  const userIcon = data.userIcon || "";
  const userNote = data.userNote || "";
  const personaPrompt = data.personaPrompt || "";
  data.username = username;
  data.userIcon = userIcon;
  data.userNote = userNote;
  data.personaPrompt = personaPrompt;
  return { username, userIcon, userNote, personaPrompt };
}

/**
 * Ensures the legacy persona list is populated and normalized.
 * 레거시 페르소나 목록이 채워지고 정규화되도록 보장함.
 */
function normalizePersonas(
  data: NormalizedDatabaseTarget,
  mirrors: {
    username: string;
    userIcon: string;
    userNote: string;
    personaPrompt: string;
  },
): void {
  if (data.personas.length === 0) {
    data.personas = [
      {
        name: mirrors.username,
        icon: mirrors.userIcon,
        personaPrompt: mirrors.personaPrompt,
        note: mirrors.userNote,
        largePortrait: false,
      },
    ];
    return;
  }
  for (const persona of data.personas) {
    if ("largePortrait" in persona) {
      persona.largePortrait ??= false;
    }
  }
}

/**
 * Repairs an out-of-range selected persona index.
 * 범위를 벗어난 선택된 페르소나 인덱스를 보정함.
 */
function normalizeSelectedPersona(data: NormalizedDatabaseTarget): void {
  const selected = data.selectedPersona;
  const valid =
    Number.isInteger(selected) && Boolean(data.personas[selected]);
  if (!valid) data.selectedPersona = 0;
}

/**
 * Ensures legacy bot presets exist and have normalized prompt templates.
 * 레거시 봇 프리셋이 존재하고 프롬프트 템플릿이 정규화되도록 보장함.
 */
function normalizeBotPresets(data: NormalizedDatabaseTarget): void {
  if (data.botPresets.length === 0) {
    data.botPresets = [
      {
        ...safeStructuredClone(presetTemplate),
        name: "Default",
      },
    ];
  }
  for (const preset of data.botPresets) {
    if ("promptTemplate" in preset && Array.isArray(preset.promptTemplate)) {
      preset.promptTemplate =
        normalizePromptTemplate(preset.promptTemplate) ?? undefined;
    }
  }
}

/**
 * Resets runtime streaming flags for all character chats.
 * 모든 캐릭터 채팅의 런타임 스트리밍 플래그를 초기화함.
 */
function normalizeCharacterStreamingList(
  data: NormalizedDatabaseTarget,
): void {
  for (const entry of data.characters) {
    for (const chat of entry.chats) {
      chat.isStreaming = false;
      if ("activeStreamingDisplayOptimizationMode" in chat) {
        chat.activeStreamingDisplayOptimizationMode = undefined;
      }
    }
  }
}

/**
 * Applies legacy database migrations in place on a Zod-validated legacy snapshot.
 * Zod로 검증된 레거시 스냅샷에 레거시 데이터베이스 마이그레이션을 제자리에서 적용함.
 */
export function normalizeDatabaseDefaults(
  input: NormalizedDatabaseTarget,
): void {
  migrateLegacyPresetFields(input);
  normalizeFormattingAndLore(input);
  normalizeComfyWorkflows(input);
  normalizeHotkeys(input);
  normalizeFeatureMigrations(input);
  normalizeRuntimePolicy(input);
  const mirrors = normalizeLegacyPersonaMirrors(input);
  normalizePersonas(input, mirrors);
  normalizeSelectedPersona(input);
  normalizeBotPresets(input);
  normalizeCharacterStreamingList(input);
}
