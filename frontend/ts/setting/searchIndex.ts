import { createPresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import { language } from "src/lang";
import { languageEnglish } from "src/lang/en";
import { get, writable } from "svelte/store";
import { getModelInfo } from "../model/modellist";
import { isLite } from "../core/lite";
import { isTauri } from "../core/platform";
import { checkCondition, getLabel } from "./utils";
import type { SettingItem, SettingContext, SettingsState } from "./types";
import { accessibilitySettingsItems } from "./accessibilitySettingsData";
import { advancedSettingsItems } from "./advancedSettingsData";
import { allBasicParameterItems } from "./botSettingsParamsData";
import {
  displayOtherSettingsItems,
  displaySizeSettingsItems,
  displayThemeSettingsItems,
} from "./displaySettingsData.svelte";
import { languageSettingsItems } from "./languageSettingsData.svelte";

export type SettingsSearchTarget =
  | {
      kind: "menu";
      menuIndex: number;
      subTab?: number;
      modelTab?: "main" | "sub" | "provider";
      itemId?: string;
    }
  | { kind: "dbExplorer" }
  | { kind: "storageExplorer" };

export interface SettingSearchResult {
  key: string;
  label: string;
  location: string;
  help?: string;
  target: SettingsSearchTarget;
  rank: number;
}
interface SearchSource {
  items: SettingItem[];
  menuIndex: number;
  subTab?: number;
  pageLabel: () => string;
  tabLabel?: () => string;
}

const sources: SearchSource[] = [
  {
    items: displayThemeSettingsItems,
    menuIndex: 3,
    subTab: 0,
    pageLabel: () => language.display,
    tabLabel: () => language.theme,
  },
  {
    items: displaySizeSettingsItems,
    menuIndex: 3,
    subTab: 1,
    pageLabel: () => language.display,
    tabLabel: () => language.sizeAndSpeed,
  },
  {
    items: displayOtherSettingsItems,
    menuIndex: 3,
    subTab: 2,
    pageLabel: () => language.display,
    tabLabel: () => language.others,
  },
  {
    items: accessibilitySettingsItems,
    menuIndex: 11,
    pageLabel: () => language.accessibility,
  },
  {
    items: advancedSettingsItems,
    menuIndex: 6,
    pageLabel: () => language.advancedSettings,
  },
  {
    items: languageSettingsItems,
    menuIndex: 10,
    pageLabel: () => language.language,
  },
  {
    items: allBasicParameterItems,
    menuIndex: 1,
    subTab: 1,
    pageLabel: () => language.chatBot,
    tabLabel: () => language.parameters,
  },
];

interface ManualEntry {
  id: string;
  label: () => string;
  keywords: string[];
  target: SettingsSearchTarget;
  location?: () => string;
}
const manualEntries: ManualEntry[] = [
  {
    id: "page.dataBackup",
    label: () => `${language.data} & ${language.backup}`,
    keywords: ["data", "backup", "restore", "데이터", "백업", "복원"],
    target: { kind: "menu", menuIndex: 0 },
  },
  {
    id: "page.chatbot",
    label: () => language.chatBot,
    keywords: ["chatbot", "model", "ai", "챗봇", "모델"],
    target: { kind: "menu", menuIndex: 1 },
  },
  {
    id: "chatbot.model",
    label: () => language.mainModelCardTitle || language.model,
    keywords: [
      "model",
      "main model",
      "openai",
      "claude",
      "gemini",
      "openrouter",
      "ollama",
      "nanogpt",
      "mistral",
      "novelai",
      "reverse proxy",
      "모델",
      "메인 모델",
      "메인모델",
    ],
    target: { kind: "menu", menuIndex: 1, subTab: 0, modelTab: "main" },
    location: () => language.chatBot,
  },
  {
    id: "chatbot.submodel",
    label: () => language.subModelCardTitle || language.submodel,
    keywords: [
      "submodel",
      "auxiliary",
      "auxiliary model",
      "ax model",
      "sub model",
      "보조 모델",
      "서브 모델",
      "보조모델",
      "서브모델",
    ],
    target: { kind: "menu", menuIndex: 1, subTab: 0, modelTab: "sub" },
    location: () => language.chatBot,
  },
  {
    id: "chatbot.providers",
    label: () => language.providerSettings || "API & Providers",
    keywords: [
      "provider",
      "api key",
      "credentials",
      "endpoint",
      "프로바이더",
      "api 키",
      "제공자",
    ],
    target: { kind: "menu", menuIndex: 1, subTab: 0, modelTab: "provider" },
    location: () => language.chatBot,
  },
  {
    id: "chatbot.parameters",
    label: () => language.parameters,
    keywords: [
      "parameters",
      "sampling",
      "temperature",
      "token",
      "파라미터",
      "샘플링",
    ],
    target: { kind: "menu", menuIndex: 1, subTab: 1 },
    location: () => language.chatBot,
  },
  {
    id: "chatbot.prompt",
    label: () => language.prompt,
    keywords: ["prompt", "main prompt", "jailbreak", "global note", "프롬프트"],
    target: { kind: "menu", menuIndex: 1, subTab: 2 },
    location: () => language.chatBot,
  },
  {
    id: "chatbot.others",
    label: () => language.others,
    keywords: ["bias", "additional params", "custom flags", "tools", "기타"],
    target: { kind: "menu", menuIndex: 1, subTab: 3 },
    location: () => language.chatBot,
  },
  {
    id: "page.otherBots",
    label: () => language.otherBots,
    keywords: [
      "other bots",
      "auxiliary",
      "memory",
      "tts",
      "image",
      "기타 봇",
      "보조",
    ],
    target: { kind: "menu", menuIndex: 2 },
  },
  {
    id: "other.memory",
    label: () => language.longTermMemory,
    keywords: ["memory", "hypa", "supa", "embedding", "메모리", "장기기억"],
    target: { kind: "menu", menuIndex: 2, subTab: 0 },
    location: () => language.otherBots,
  },
  {
    id: "other.tts",
    label: () => "TTS",
    keywords: ["tts", "voice", "speech", "elevenlabs", "음성", "보이스"],
    target: { kind: "menu", menuIndex: 2, subTab: 1 },
    location: () => language.otherBots,
  },
  {
    id: "other.emotion",
    label: () => language.emotionImage,
    keywords: ["emotion", "image", "감정", "표정"],
    target: { kind: "menu", menuIndex: 2, subTab: 2 },
    location: () => language.otherBots,
  },
  {
    id: "other.image",
    label: () => language.imageGeneration,
    keywords: [
      "image generation",
      "stable diffusion",
      "novelai",
      "dall-e",
      "comfyui",
      "wavespeed",
      "이미지 생성",
      "그림",
    ],
    target: { kind: "menu", menuIndex: 2, subTab: 3 },
    location: () => language.otherBots,
  },
  {
    id: "page.display",
    label: () => language.display,
    keywords: ["display", "theme", "appearance", "화면", "테마"],
    target: { kind: "menu", menuIndex: 3 },
  },
  {
    id: "page.plugin",
    label: () => language.plugin,
    keywords: ["plugin", "플러그인"],
    target: { kind: "menu", menuIndex: 4 },
  },
  {
    id: "page.advanced",
    label: () => language.advancedSettings,
    keywords: ["advanced", "developer", "고급", "개발자"],
    target: { kind: "menu", menuIndex: 6 },
  },
];
manualEntries.push(
  {
    id: "page.lorebook",
    label: () => language.loreBook,
    keywords: ["lorebook", "world info", "로어북", "월드인포"],
    target: { kind: "menu", menuIndex: 8 },
  },
  {
    id: "page.regex",
    label: () => language.regexScript,
    keywords: ["regex", "regexp", "정규식", "정규표현식"],
    target: { kind: "menu", menuIndex: 9 },
  },
  {
    id: "page.language",
    label: () => language.language,
    keywords: ["language", "translator", "translation", "언어", "번역"],
    target: { kind: "menu", menuIndex: 10 },
  },
  {
    id: "page.accessibility",
    label: () => language.accessibility,
    keywords: ["accessibility", "convenience", "접근성", "편의"],
    target: { kind: "menu", menuIndex: 11 },
  },
  {
    id: "page.persona",
    label: () => language.persona,
    keywords: ["persona", "user", "profile", "페르소나", "사용자"],
    target: { kind: "menu", menuIndex: 12 },
  },
  {
    id: "page.promptTemplate",
    label: () => language.promptTemplate,
    keywords: ["prompt template", "프롬프트 템플릿"],
    target: { kind: "menu", menuIndex: 13 },
  },
  {
    id: "page.module",
    label: () => language.modules,
    keywords: ["module", "lua", "script", "모듈", "스크립트"],
    target: { kind: "menu", menuIndex: 14 },
  },
  {
    id: "page.hotkey",
    label: () => language.hotkey,
    keywords: ["hotkey", "shortcut", "keyboard", "핫키", "단축키"],
    target: { kind: "menu", menuIndex: 15 },
  },
  {
    id: "backup.saveNative",
    label: () => language.saveBackupLocalNative,
    keywords: ["backup", "native", "haejeok", "백업", "해적리스"],
    target: { kind: "menu", menuIndex: 0, itemId: "backup.saveNative" },
    location: () => `${language.data} & ${language.backup}`,
  },
  {
    id: "backup.saveCompatible",
    label: () => language.saveBackupLocalCompatible,
    keywords: ["compatible backup", "legacy", "백업", "호환"],
    target: { kind: "menu", menuIndex: 0, itemId: "backup.saveCompatible" },
    location: () => `${language.data} & ${language.backup}`,
  },
  {
    id: "backup.savePartial",
    label: () => language.savePartialLocalBackup,
    keywords: ["partial backup", "essential", "부분 백업", "백업"],
    target: { kind: "menu", menuIndex: 0, itemId: "backup.savePartial" },
    location: () => `${language.data} & ${language.backup}`,
  },
  {
    id: "backup.saveDrive",
    label: () => language.savebackup,
    keywords: ["google drive", "cloud", "구글", "백업"],
    target: { kind: "menu", menuIndex: 0, itemId: "backup.saveDrive" },
    location: () => `${language.data} & ${language.backup}`,
  },
  {
    id: "backup.performance",
    label: () => language.localBackupPerformanceTitle,
    keywords: ["performance", "tuning", "성능", "백업 성능"],
    target: { kind: "menu", menuIndex: 0, itemId: "backup.performance" },
    location: () => `${language.data} & ${language.backup}`,
  },
  {
    id: "backup.loadLocal",
    label: () => language.loadBackupLocal,
    keywords: ["restore", "load backup", "복원", "백업 불러오기"],
    target: { kind: "menu", menuIndex: 0, itemId: "backup.loadLocal" },
    location: () => `${language.data} & ${language.backup}`,
  },
  {
    id: "backup.loadInternal",
    label: () => language.loadInternalBackup,
    keywords: ["internal backup", "snapshot", "내부 백업", "복원"],
    target: { kind: "menu", menuIndex: 0, itemId: "backup.loadInternal" },
    location: () => `${language.data} & ${language.backup}`,
  },
  {
    id: "backup.loadDrive",
    label: () => language.loadbackup,
    keywords: ["google drive", "restore", "구글", "복원"],
    target: { kind: "menu", menuIndex: 0, itemId: "backup.loadDrive" },
    location: () => `${language.data} & ${language.backup}`,
  },
  {
    id: "backup.cleanColdStorage",
    label: () => language.cleanColdStorage,
    keywords: ["cold storage", "clean", "콜드 스토리지", "정리"],
    target: { kind: "menu", menuIndex: 0, itemId: "backup.cleanColdStorage" },
    location: () => `${language.data} & ${language.backup}`,
  },
  {
    id: "backup.inlayMigration",
    label: () => language.inlayMigrationButton,
    keywords: ["inlay", "upload", "인레이", "업로드"],
    target: { kind: "menu", menuIndex: 0, itemId: "backup.inlayMigration" },
    location: () => `${language.data} & ${language.backup}`,
  },
  {
    id: "backup.exportDataset",
    label: () => language.exportAsDataset,
    keywords: ["dataset", "export", "fine-tuning", "데이터셋", "내보내기"],
    target: { kind: "menu", menuIndex: 0, itemId: "backup.exportDataset" },
    location: () => `${language.data} & ${language.backup}`,
  },
  {
    id: "page.dbExplorer",
    label: () => language.postgresDbExplorer,
    keywords: ["postgres", "database", "db explorer", "sql", "데이터베이스"],
    target: { kind: "dbExplorer" },
  },
  {
    id: "page.storageExplorer",
    label: () => language.storageExplorer,
    keywords: ["storage", "assets", "orphan", "missing", "저장소", "에셋"],
    target: { kind: "storageExplorer" },
  },
);

const SETTING_CONTEXT_KEYS = [
  "translator",
  "translatorType",
  "fixedChatTextarea",
  "autoScrollToNewMessage",
  "alwaysScrollToNewMessage",
  "theme",
  "colorSchemeName",
  "textTheme",
  "font",
  "autoColorAdapt",
  "macosSidebarTransparency",
  "showMemoryLimit",
  "chatEdgeFade",
  "customQuotes",
  "showUnrecommended",
  "useExperimental",
  "promptInfoInsideChat",
  "dynamicAssets",
] as const;

const PRESET_CONTEXT_KEYS = [
  "localNetworkMode",
  "aiModel",
  "thinkingType",
  "deepseekThinkingType",
  "instructChatTemplate",
] as const;

/**
 * Loads the active settings and preset fields needed to evaluate search visibility.
 * 검색 표시 여부를 평가하는 데 필요한 활성 설정 및 프리셋 필드를 로드합니다.
 *
 * @returns A settings context snapshot assembled directly from SQL storage. SQL 저장소에서 직접 조합한 설정 컨텍스트 스냅샷입니다.
 */
async function currentContext(): Promise<SettingContext> {
  const sql = await getSqlStorage();
  const [settingValues, presetFields] = await Promise.all([
    sql.setting.getMany(SETTING_CONTEXT_KEYS),
    (async () => {
      const active = await sql.preset.active.get();
      if (active) {
        const fields = await active.get(...PRESET_CONTEXT_KEYS);
        return { ...fields, id: active.id };
      }
      const first = await sql.preset.list({ offset: 0, limit: 1 });
      if (first.length === 0) return null;
      const fields = await sql.preset.read(first[0].id, ...PRESET_CONTEXT_KEYS);
      return { ...fields, id: first[0].id };
    })(),
  ]);
  const preset: PresetFields = {
    ...createPresetSettings(),
    ...(presetFields ?? {}),
    id: presetFields?.id ?? "",
    position: 0,
    name: "",
  };
  const db = {
    ...createPresetSettings(),
    ...settingValues,
  } as unknown as SettingsState;
  return {
    db,
    preset,
    modelInfo: getModelInfo(preset.aiModel),
    subModelInfo: getModelInfo(preset.subModel),
  };
}

function isMenuAvailable(menuIndex: number): boolean {
  if (get(isLite) && ![0, 10, 15].includes(menuIndex)) return false;
  if (
    menuIndex === 15 &&
    typeof window !== "undefined" &&
    window.innerWidth < 768
  ) {
    return false;
  }
  return true;
}
function collectVisible(
  items: SettingItem[],
  ctx: SettingContext,
  result: SettingItem[],
): void {
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!checkCondition(item, ctx)) continue;
    if (item.type === "accordion") {
      if (item.options?.children) {
        collectVisible(item.options.children, ctx, result);
      }
    } else if (item.type !== "header") result.push(item);
  }
}

function englishLabel(item: SettingItem): string {
  if (!item.labelKey) return item.fallbackLabel ?? "";
  return (languageEnglish as any)[item.labelKey] ?? item.fallbackLabel ?? "";
}

function itemHelp(item: SettingItem): string {
  if (!item.helpKey) return "";
  return (language.help as any)?.[item.helpKey] ?? "";
}

function englishHelp(item: SettingItem): string {
  if (!item.helpKey) return "";
  return (languageEnglish.help as any)?.[item.helpKey] ?? "";
}
function rankMatch(
  query: string,
  terms: string[],
  primaryLabel: string,
  secondaryLabel: string,
  keywords: string[] | undefined,
  primaryHelp: string,
  secondaryHelp: string,
): number {
  const labelText = secondaryLabel
    ? `${primaryLabel} ${secondaryLabel}`.toLowerCase()
    : primaryLabel.toLowerCase();
  const keywordText =
    keywords && keywords.length > 0 ? keywords.join(" ").toLowerCase() : "";
  const helpText = secondaryHelp
    ? `${primaryHelp} ${secondaryHelp}`.toLowerCase()
    : primaryHelp.toLowerCase();
  const allText = `${labelText} ${keywordText} ${helpText}`;

  for (let i = 0; i < terms.length; i++) {
    if (!allText.includes(terms[i])) return -1;
  }

  if (
    primaryLabel.toLowerCase() === query ||
    (secondaryLabel && secondaryLabel.toLowerCase() === query)
  ) {
    return 0;
  }
  if (
    primaryLabel.toLowerCase().startsWith(query) ||
    (secondaryLabel && secondaryLabel.toLowerCase().startsWith(query))
  ) {
    return 1;
  }

  let allInLabel = true;
  for (let i = 0; i < terms.length; i++) {
    if (!labelText.includes(terms[i])) {
      allInLabel = false;
      break;
    }
  }

  if (allInLabel) return 2;

  if (keywordText) {
    let allInKeywords = true;
    for (let i = 0; i < terms.length; i++) {
      if (!keywordText.includes(terms[i])) {
        allInKeywords = false;
        break;
      }
    }

    if (allInKeywords) return 3;
  }
  return 4;
}

export async function searchSettings(
  rawQuery: string,
): Promise<SettingSearchResult[]> {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [];
  const terms = query.split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];
  const ctx = await currentContext();
  const results: SettingSearchResult[] = [];
  const visibleItems: SettingItem[] = [];

  for (const source of sources) {
    if (!isMenuAvailable(source.menuIndex)) continue;
    visibleItems.length = 0;
    collectVisible(source.items, ctx, visibleItems);
    for (let i = 0; i < visibleItems.length; i++) {
      const item = visibleItems[i];
      const label = getLabel(item);
      if (!label) continue;
      const help = itemHelp(item);
      const rank = rankMatch(
        query,
        terms,
        label,
        englishLabel(item),
        item.keywords,
        help,
        englishHelp(item),
      );
      if (rank < 0) continue;
      results.push({
        key: `${source.menuIndex}:${source.subTab ?? ""}:${item.id}`,
        label,
        location: [source.pageLabel(), source.tabLabel?.()]
          .filter(Boolean)
          .join(" · "),
        help: help || undefined,
        target: {
          kind: "menu",
          menuIndex: source.menuIndex,
          subTab: source.subTab,
          itemId: item.id,
        },
        rank,
      });
    }
  }

  for (const entry of manualEntries) {
    if (
      isTauri &&
      (entry.target.kind === "dbExplorer" ||
        entry.target.kind === "storageExplorer")
    ) {
      continue;
    }
    if (
      entry.target.kind === "menu" &&
      !isMenuAvailable(entry.target.menuIndex)
    ) {
      continue;
    }
    const label = entry.label();
    const rank = rankMatch(query, terms, label, "", entry.keywords, "", "");
    if (rank < 0) continue;
    results.push({
      key: entry.id,
      label,
      location: entry.location?.() ?? "",
      target: entry.target,
      rank,
    });
  }

  results.sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label));
  return results.slice(0, 30);
}

/** Set by scrollToSettingAnchor so collapsible sections can open themselves for search navigation. */
export const requestedSettingAnchor = writable<string | null>(null);

export function scrollToSettingAnchor(itemId: string, attempt = 0): void {
  if (typeof document === "undefined") return;
  requestedSettingAnchor.set(itemId);
  const wrapper = document.querySelector<HTMLElement>(
    `[data-setting-id="${CSS.escape(itemId)}"]`,
  );
  const target = (wrapper?.firstElementChild as HTMLElement | null) ?? wrapper;
  if (target) {
    target.scrollIntoView({ behavior: "smooth", block: "center" });
    target.animate(
      [
        { outline: "3px solid var(--risu-theme-primary, #fbbf24)" },
        { outline: "3px solid transparent" },
      ],
      { duration: 1600, easing: "ease-out" },
    );
    return;
  }
  if (attempt < 45) {
    requestAnimationFrame(() => scrollToSettingAnchor(itemId, attempt + 1));
  }
}
