import { presetSchema } from "@risuai/protocol/domain/presetSchema.ts";
import { stringMapSchema } from "@risuai/protocol/domain/primitives.ts";
import type { PresetFields } from "@risuai/protocol/domain/preset.ts";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import { getHelpMessage } from "src/lang";
import * as m from "src/paraglide/messages";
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
    pageLabel: () => m.display(),
    tabLabel: () => m.theme(),
  },
  {
    items: displaySizeSettingsItems,
    menuIndex: 3,
    subTab: 1,
    pageLabel: () => m.display(),
    tabLabel: () => m.sizeAndSpeed(),
  },
  {
    items: displayOtherSettingsItems,
    menuIndex: 3,
    subTab: 2,
    pageLabel: () => m.display(),
    tabLabel: () => m.others(),
  },
  {
    items: accessibilitySettingsItems,
    menuIndex: 11,
    pageLabel: () => m.accessibility(),
  },
  {
    items: advancedSettingsItems,
    menuIndex: 6,
    pageLabel: () => m.advancedSettings(),
  },
  {
    items: languageSettingsItems,
    menuIndex: 10,
    pageLabel: () => m.language(),
  },
  {
    items: allBasicParameterItems,
    menuIndex: 1,
    subTab: 1,
    pageLabel: () => m.modelSettings(),
    tabLabel: () => m.parameters(),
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
    label: () => `${m.data()} & ${m.backup()}`,
    keywords: ["data", "backup", "restore", "데이터", "백업", "복원"],
    target: { kind: "menu", menuIndex: 0 },
  },
  {
    id: "page.chatbot",
    label: () => m.modelSettings(),
    keywords: ["chatbot", "model", "model settings", "ai", "챗봇", "모델", "모델 설정"],
    target: { kind: "menu", menuIndex: 1 },
  },
  {
    id: "chatbot.model",
    label: () => m.mainModelCardTitle() || m.model(),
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
    location: () => m.modelSettings(),
  },
  {
    id: "chatbot.submodel",
    label: () => m.subModelCardTitle() || m.submodel(),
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
    location: () => m.modelSettings(),
  },
  {
    id: "chatbot.providers",
    label: () => m.providerSettings() || "API & Providers",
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
    location: () => m.modelSettings(),
  },
  {
    id: "chatbot.parameters",
    label: () => m.parameters(),
    keywords: [
      "parameters",
      "sampling",
      "temperature",
      "token",
      "파라미터",
      "샘플링",
    ],
    target: { kind: "menu", menuIndex: 1, subTab: 1 },
    location: () => m.modelSettings(),
  },
  {
    id: "page.prompt",
    label: () => m.prompt(),
    keywords: ["prompt", "main prompt", "jailbreak", "global note", "프롬프트"],
    target: { kind: "menu", menuIndex: 18, subTab: 0 },
  },
  {
    id: "prompt.template",
    label: () => m.template(),
    keywords: ["prompt", "template", "main prompt", "jailbreak", "global note", "프롬프트", "템플릿"],
    target: { kind: "menu", menuIndex: 18, subTab: 0 },
    location: () => m.prompt(),
  },
  {
    id: "prompt.details",
    label: () => m.promptDetails(),
    keywords: ["details", "others", "bias", "additional params", "custom flags", "tools", "세부 설정", "기타"],
    target: { kind: "menu", menuIndex: 18, subTab: 1 },
    location: () => m.prompt(),
  },
  {
    id: "page.longTermMemory",
    label: () => m.longTermMemory(),
    keywords: ["memory", "long term memory", "hypa", "supa", "embedding", "메모리", "장기기억", "장기 기억"],
    target: { kind: "menu", menuIndex: 19 },
  },
  {
    id: "page.media",
    label: () => m.mediaSettings(),
    keywords: [
      "media",
      "other bots",
      "tts",
      "voice",
      "emotion",
      "image",
      "미디어",
      "기타 봇",
      "음성",
      "이미지",
    ],
    target: { kind: "menu", menuIndex: 2 },
  },
  {
    id: "media.tts",
    label: () => "TTS",
    keywords: ["tts", "voice", "speech", "elevenlabs", "음성", "보이스"],
    target: { kind: "menu", menuIndex: 2, subTab: 0 },
    location: () => m.mediaSettings(),
  },
  {
    id: "media.emotion",
    label: () => m.emotionImage(),
    keywords: ["emotion", "image", "감정", "표정"],
    target: { kind: "menu", menuIndex: 2, subTab: 1 },
    location: () => m.mediaSettings(),
  },
  {
    id: "media.image",
    label: () => m.imageGeneration(),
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
    target: { kind: "menu", menuIndex: 2, subTab: 2 },
    location: () => m.mediaSettings(),
  },
  {
    id: "page.display",
    label: () => m.display(),
    keywords: ["display", "theme", "appearance", "화면", "테마"],
    target: { kind: "menu", menuIndex: 3 },
  },
  {
    id: "page.plugin",
    label: () => m.plugin(),
    keywords: ["plugin", "플러그인"],
    target: { kind: "menu", menuIndex: 4 },
  },
  {
    id: "page.advanced",
    label: () => m.advancedSettings(),
    keywords: ["advanced", "developer", "고급", "개발자"],
    target: { kind: "menu", menuIndex: 6 },
  },
];
manualEntries.push(
  {
    id: "page.lorebook",
    label: () => m.loreBook(),
    keywords: ["lorebook", "world info", "로어북", "월드인포"],
    target: { kind: "menu", menuIndex: 8 },
  },
  {
    id: "page.regex",
    label: () => m.regexScript(),
    keywords: ["regex", "regexp", "정규식", "정규표현식"],
    target: { kind: "menu", menuIndex: 9 },
  },
  {
    id: "page.language",
    label: () => m.language(),
    keywords: ["language", "translator", "translation", "언어", "번역"],
    target: { kind: "menu", menuIndex: 10 },
  },
  {
    id: "page.accessibility",
    label: () => m.accessibility(),
    keywords: ["accessibility", "convenience", "접근성", "편의"],
    target: { kind: "menu", menuIndex: 11 },
  },
  {
    id: "page.persona",
    label: () => m.persona(),
    keywords: ["persona", "user", "profile", "페르소나", "사용자"],
    target: { kind: "menu", menuIndex: 12 },
  },
  {
    id: "page.promptTemplate",
    label: () => m.promptTemplate(),
    keywords: ["prompt template", "프롬프트 템플릿"],
    target: { kind: "menu", menuIndex: 13 },
  },
  {
    id: "page.module",
    label: () => m.modules(),
    keywords: ["module", "lua", "script", "모듈", "스크립트"],
    target: { kind: "menu", menuIndex: 14 },
  },
  {
    id: "page.mcp",
    label: () => m.mcp(),
    keywords: ["mcp", "model context protocol", "tool", "tools", "도구", "서버"],
    target: { kind: "menu", menuIndex: 20 },
  },
  {
    id: "page.hotkey",
    label: () => m.hotkey(),
    keywords: ["hotkey", "shortcut", "keyboard", "핫키", "단축키"],
    target: { kind: "menu", menuIndex: 15 },
  },
  {
    id: "backup.saveNative",
    label: () => m.saveBackupLocalNative(),
    keywords: ["backup", "native", "haejeok", "백업", "해적리스"],
    target: { kind: "menu", menuIndex: 0, itemId: "backup.saveNative" },
    location: () => `${m.data()} & ${m.backup()}`,
  },
  {
    id: "backup.saveCompatible",
    label: () => m.saveBackupLocalCompatible(),
    keywords: ["compatible backup", "legacy", "백업", "호환"],
    target: { kind: "menu", menuIndex: 0, itemId: "backup.saveCompatible" },
    location: () => `${m.data()} & ${m.backup()}`,
  },
  {
    id: "backup.savePartial",
    label: () => m.savePartialLocalBackup(),
    keywords: ["partial backup", "essential", "부분 백업", "백업"],
    target: { kind: "menu", menuIndex: 0, itemId: "backup.savePartial" },
    location: () => `${m.data()} & ${m.backup()}`,
  },
  {
    id: "backup.saveDrive",
    label: () => m.savebackup(),
    keywords: ["google drive", "cloud", "구글", "백업"],
    target: { kind: "menu", menuIndex: 0, itemId: "backup.saveDrive" },
    location: () => `${m.data()} & ${m.backup()}`,
  },
  {
    id: "backup.performance",
    label: () => m.localBackupPerformanceTitle(),
    keywords: ["performance", "tuning", "성능", "백업 성능"],
    target: { kind: "menu", menuIndex: 0, itemId: "backup.performance" },
    location: () => `${m.data()} & ${m.backup()}`,
  },
  {
    id: "backup.loadLocal",
    label: () => m.loadBackupLocal(),
    keywords: ["restore", "load backup", "복원", "백업 불러오기"],
    target: { kind: "menu", menuIndex: 0, itemId: "backup.loadLocal" },
    location: () => `${m.data()} & ${m.backup()}`,
  },
  {
    id: "backup.loadInternal",
    label: () => m.loadInternalBackup(),
    keywords: ["internal backup", "snapshot", "내부 백업", "복원"],
    target: { kind: "menu", menuIndex: 0, itemId: "backup.loadInternal" },
    location: () => `${m.data()} & ${m.backup()}`,
  },
  {
    id: "backup.loadDrive",
    label: () => m.loadbackup(),
    keywords: ["google drive", "restore", "구글", "복원"],
    target: { kind: "menu", menuIndex: 0, itemId: "backup.loadDrive" },
    location: () => `${m.data()} & ${m.backup()}`,
  },
  {
    id: "backup.cleanColdStorage",
    label: () => m.cleanColdStorage(),
    keywords: ["cold storage", "clean", "콜드 스토리지", "정리"],
    target: { kind: "menu", menuIndex: 0, itemId: "backup.cleanColdStorage" },
    location: () => `${m.data()} & ${m.backup()}`,
  },
  {
    id: "backup.inlayMigration",
    label: () => m.inlayMigrationButton(),
    keywords: ["inlay", "upload", "인레이", "업로드"],
    target: { kind: "menu", menuIndex: 0, itemId: "backup.inlayMigration" },
    location: () => `${m.data()} & ${m.backup()}`,
  },
  {
    id: "backup.exportDataset",
    label: () => m.exportAsDataset(),
    keywords: ["dataset", "export", "fine-tuning", "데이터셋", "내보내기"],
    target: { kind: "menu", menuIndex: 0, itemId: "backup.exportDataset" },
    location: () => `${m.data()} & ${m.backup()}`,
  },
  {
    id: "page.dbExplorer",
    label: () => m.postgresDbExplorer(),
    keywords: ["postgres", "database", "db explorer", "sql", "데이터베이스"],
    target: { kind: "dbExplorer" },
  },
  {
    id: "page.storageExplorer",
    label: () => m.storageExplorer(),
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
 * 검색 표시 여부를 평가하는 데 필요한 활성 설정 및 프리셋 필드를 로드함.
 *
 * @returns A settings context snapshot assembled directly from SQL storage. SQL 저장소에서 직접 조합한 설정 컨텍스트 스냅샷.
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
    ...presetSchema.parse({}),
    ...(presetFields ?? {}),
    id: presetFields?.id ?? "",
    position: 0,
    name: "",
  };
  const db: Partial<SettingsState> = {
    ...presetSchema.parse({}),
    ...settingValues,
  };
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

const localeMessagesSchema = stringMapSchema;
type LocaleMessages = Record<string, string>;

let englishMessagesPromise: Promise<LocaleMessages> | null = null;

/**
 * Loads the base-locale (English) message JSON once and caches the module
 * promise for the English fallback label/help lookups used while ranking
 * settings search results.
 * 설정 검색 결과 순위 산정에 사용되는 영어 폴백 라벨/도움말 조회를 위해
 * 기본 로케일(영어) 메시지 JSON을 한 번만 로드하고 모듈 프롬스를 캐시함.
 *
 * @returns The cached English message map. / 캐시된 영어 메시지 맵.
 */
function getEnglishMessages(): Promise<LocaleMessages> {
  englishMessagesPromise ??= import("../../../messages/en.json").then((mod) => {
    const parsed = localeMessagesSchema.safeParse(mod.default);
    return parsed.success ? parsed.data : {};
  });
  return englishMessagesPromise;
}

function englishLabel(
  item: SettingItem,
  english: LocaleMessages,
): string {
  if (!item.labelKey) return item.fallbackLabel ?? "";
  const value = english[item.labelKey];
  return typeof value === "string" ? value : item.fallbackLabel ?? "";
}

function itemHelp(item: SettingItem): string {
  if (!item.helpKey) return "";
  return getHelpMessage(item.helpKey);
}

function englishHelp(
  item: SettingItem,
  english: LocaleMessages,
): string {
  if (!item.helpKey) return "";
  const value = english[`help_${item.helpKey}`];
  return typeof value === "string" ? value : "";
}
/** Lowercases `secondary` and joins it to `primary`, or lowercases `primary` alone. */
function lowerCombine(primary: string, secondary: string): string {
  return secondary
    ? `${primary} ${secondary}`.toLowerCase()
    : primary.toLowerCase();
}

/**
 * Lowercases and joins keyword lists, or returns an empty string.
 * 키워드 목록을 소문자화하여 결합하거나 빈 문자열을 반환함.
 *
 * @param keywords - Keyword list, if any. / 키워드 목록(있는 경우).
 * @returns Lowercased joined keywords. / 소문자화하여 결합된 키워드.
 */
function keywordsToLower(keywords: string[] | undefined): string {
  return keywords && keywords.length > 0
    ? keywords.join(" ").toLowerCase()
    : "";
}

/**
 * Checks that every search term occurs inside the given text.
 * 모든 검색어가 주어진 텍스트 안에 나타나는지 확인함.
 *
 * @param text - Text to scan. / 스캔할 텍스트.
 * @param terms - Search terms. / 검색어.
 * @returns True when all terms are contained. / 모든 검색어가 포함되면 true.
 */
function containsAllTerms(text: string, terms: string[]): boolean {
  for (const term of terms) {
    if (!text.includes(term)) return false;
  }
  return true;
}

/** Input bundle for ranking one search result against the query. */
type RankMatchInput = {
  query: string;
  terms: string[];
  primaryLabel: string;
  secondaryLabel: string;
  keywords: string[] | undefined;
  primaryHelp: string;
  secondaryHelp: string;
};

/** Precomputed lowercase text used for ranking one search result. */
type RankTexts = {
  allText: string;
  labelText: string;
  keywordText: string;
};

/**
 * Builds the lowercase label/keyword/help texts for a ranking pass.
 * 순위 산정을 위한 소문자 라벨/키워드/도움말 텍스트를 구성함.
 *
 * @param input - Rank input bundle. / 순위 입력 번들.
 * @returns Lowercase texts for ranking. / 순위를 위한 소문자 텍스트.
 */
function buildRankTexts(input: RankMatchInput): RankTexts {
  const labelText = lowerCombine(input.primaryLabel, input.secondaryLabel);
  const keywordText = keywordsToLower(input.keywords);
  const helpText = lowerCombine(input.primaryHelp, input.secondaryHelp);
  return {
    allText: `${labelText} ${keywordText} ${helpText}`,
    labelText,
    keywordText,
  };
}

function rankMatch(input: RankMatchInput): number {
  const texts = buildRankTexts(input);
  if (!containsAllTerms(texts.allText, input.terms)) return -1;

  const primaryLower = input.primaryLabel.toLowerCase();
  const secondaryLower = input.secondaryLabel.toLowerCase();
  if (primaryLower === input.query || secondaryLower === input.query) return 0;
  if (primaryLower.startsWith(input.query) || secondaryLower.startsWith(input.query)) {
    return 1;
  }
  if (containsAllTerms(texts.labelText, input.terms)) return 2;
  if (texts.keywordText !== "" && containsAllTerms(texts.keywordText, input.terms)) {
    return 3;
  }
  return 4;
}

/** Query-wide context shared by all ranking passes of one search. */
type SearchRankContext = {
  query: string;
  terms: string[];
  englishMessages: LocaleMessages;
};

/**
 * Builds one ranked search result for a visible settings item, or null when
 * the item does not match the query.
 * 표시 가능한 설정 항목에 대해 순위가 매겨진 검색 결과 하나를 만들며,
 * 쿼리와 일치하지 않으면 null을 반환함.
 *
 * @param source - Search source the item belongs to. / 항목이 속한 검색 소스.
 * @param item - Visible settings item. / 표시 가능한 설정 항목.
 * @param rankCtx - Shared query context. / 공유되는 쿼리 컨텍스트.
 * @returns The ranked result, or null. / 순위가 매겨진 결과 또는 null.
 */
function rankSourceItem(
  source: SearchSource,
  item: SettingItem,
  rankCtx: SearchRankContext,
): SettingSearchResult | null {
  const label = getLabel(item);
  if (!label) return null;
  const help = itemHelp(item);
  const rank = rankMatch({
    query: rankCtx.query,
    terms: rankCtx.terms,
    primaryLabel: label,
    secondaryLabel: englishLabel(item, rankCtx.englishMessages),
    keywords: item.keywords,
    primaryHelp: help,
    secondaryHelp: englishHelp(item, rankCtx.englishMessages),
  });
  if (rank < 0) return null;
  return {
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
  };
}

/**
 * Collects ranked results for all visible items of one search source.
 * 하나의 검색 소스에서 표시 가능한 모든 항목에 대한 순위 결과를 수집함.
 *
 * @param source - Search source to scan. / 스캔할 검색 소스.
 * @param ctx - Settings context for visibility checks. / 표시 조건 검사를 위한 설정 컨텍스트.
 * @param rankCtx - Shared query context. / 공유되는 쿼리 컨텍스트.
 * @returns Ranked results in source order. / 소스 순서의 순위 결과.
 */
function collectSourceResults(
  source: SearchSource,
  ctx: SettingContext,
  rankCtx: SearchRankContext,
): SettingSearchResult[] {
  const visibleItems: SettingItem[] = [];
  collectVisible(source.items, ctx, visibleItems);
  const results: SettingSearchResult[] = [];
  for (const item of visibleItems) {
    const result = rankSourceItem(source, item, rankCtx);
    if (result) results.push(result);
  }
  return results;
}

/**
 * Checks whether a manual search entry is available on the current platform.
 * 수동 검색 항목이 현재 플랫폼에서 사용 가능한지 확인함.
 *
 * @param entry - Manual entry to check. / 확인할 수동 항목.
 * @returns True when the entry is visible. / 항목이 표시되면 true.
 */
function isManualEntryVisible(entry: ManualEntry): boolean {
  if (
    isTauri &&
    (entry.target.kind === "dbExplorer" ||
      entry.target.kind === "storageExplorer")
  ) {
    return false;
  }
  if (
    entry.target.kind === "menu" &&
    !isMenuAvailable(entry.target.menuIndex)
  ) {
    return false;
  }
  return true;
}

/**
 * Builds one ranked result for a manual entry, or null when it does not
 * match the query.
 * 수동 항목에 대해 순위가 매겨진 결과 하나를 만들며, 쿼리와 일치하지
 * 않으면 null을 반환함.
 *
 * @param entry - Manual entry to rank. / 순위 산정할 수동 항목.
 * @param rankCtx - Shared query context. / 공유되는 쿼리 컨텍스트.
 * @returns The ranked result, or null. / 순위가 매겨진 결과 또는 null.
 */
function rankManualEntry(
  entry: ManualEntry,
  rankCtx: SearchRankContext,
): SettingSearchResult | null {
  const label = entry.label();
  const rank = rankMatch({
    query: rankCtx.query,
    terms: rankCtx.terms,
    primaryLabel: label,
    secondaryLabel: "",
    keywords: entry.keywords,
    primaryHelp: "",
    secondaryHelp: "",
  });
  if (rank < 0) return null;
  return {
    key: entry.id,
    label,
    location: entry.location?.() ?? "",
    target: entry.target,
    rank,
  };
}

export async function searchSettings(
  rawQuery: string,
): Promise<SettingSearchResult[]> {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [];
  const terms = query.split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];
  const ctx = await currentContext();
  const englishMessages = await getEnglishMessages();
  const rankCtx: SearchRankContext = { query, terms, englishMessages };
  const results: SettingSearchResult[] = [];

  for (const source of sources) {
    if (!isMenuAvailable(source.menuIndex)) continue;
    results.push(...collectSourceResults(source, ctx, rankCtx));
  }

  for (const entry of manualEntries) {
    if (!isManualEntryVisible(entry)) continue;
    const result = rankManualEntry(entry, rankCtx);
    if (result) results.push(result);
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
  const child = wrapper?.firstElementChild;
  const target: Element | null = child ?? wrapper;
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
