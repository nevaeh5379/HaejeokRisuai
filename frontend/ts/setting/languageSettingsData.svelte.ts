/**
 * Language Settings Data
 *
 * Data-driven definition for LanguageSettings page.
 * Uses `.svelte.ts` extension to support reactive `langState` via Svelte 5 runes.
 */

import type { SettingItem, SettingContext } from "./types";
import type { JsonObject } from "@risuai/protocol/json.ts";
import { parseJsonObject } from "@risuai/protocol/jsonValue.ts";
import { isTauri } from "../core/platform";
import { changeLanguage, resolveLocale } from "src/lang";
import * as m from "src/paraglide/messages";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import {
  alertNormal,
  alertSelect,
  alertConfirm,
  alertError,
  alertWait,
} from "../gui/alert";
import { downloadFile } from "../core/globalApi.svelte";
import { selectFileByDom } from "../util/util";
import {
  exportLLMCacheAsJSON,
  importLLMCacheFromJSON,
  clearLLMCache,
} from "../translator/translator";

export const langState = $state({ changed: false });

type LocaleMessages = JsonObject;

/**
 * Lazy JSON loaders for the raw message file of every supported locale.
 * 모든 지원 로케일의 원본 메시지 파일에 대한 지연 JSON 로더.
 *
 * Each entry is a thunk so Vite splits every locale JSON into its own
 * lazy chunk that is only fetched when a translation download needs it.
 * 각 항목은 thunk이므로 Vite가 모든 로케일 JSON을 별도의 지연 청크로
 * 나누고 번역 다운로드에 필요할 때만 가져오게 함.
 */
const localeMessageLoaders = {
  de: () => import("../../../messages/de.json"),
  en: () => import("../../../messages/en.json"),
  es: () => import("../../../messages/es.json"),
  ko: () => import("../../../messages/ko.json"),
  vi: () => import("../../../messages/vi.json"),
  "zh-Hans": () => import("../../../messages/zh-Hans.json"),
  "zh-Hant": () => import("../../../messages/zh-Hant.json"),
} as const;

/**
 * Loads the raw translation JSON of a language code as a lazy chunk.
 * 언어 코드에 해당하는 원본 번역 JSON을 지연 청크로 로드함.
 *
 * Legacy codes such as "cn" are first resolved to their Paraglide locale,
 * so callers can pass any stored language identifier directly.
 * "cn"과 같은 레거시 코드는 먼저 Paraglide 로케일로 변환되므로
 * 호출자는 저장된 언어 식별자를 그대로 전달할 수 있음.
 *
 * @param lang - Language code whose messages should be downloaded. / 다운로드할 메시지의 언어 코드.
 * @returns The message map of the resolved locale. / 변환된 로케일의 메시지 맵.
 */
async function loadLocaleMessages(lang: string): Promise<LocaleMessages> {
  const loader = localeMessageLoaders[resolveLocale(lang)];
  const module = await loader();
  return parseJsonObject(module.default) ?? {};
}

/**
 * Handles the UI language select change, including the translang flow that
 * lets the user export or pick a custom language JSON.
 * 사용자 지정 언어 JSON을 내보내거나 선택하게 하는 translang 흐름을
 * 포함하여 UI 언어 셀렉트 변경을 처리함.
 *
 * @param val - Selected option value. / 선택된 옵션 값.
 * @param ctx - Setting context. / 설정 컨텍스트.
 */
async function handleUiLanguageChange(
  val: unknown,
  ctx: SettingContext,
): Promise<void> {
  let targetLanguage = typeof val === "string" ? val : (ctx.db.language ?? "");
  if (val === "translang") {
    const j = await alertSelect([
      "Continue Translating Existing Language",
      "Make a new language",
    ]);

    if (parseInt(j) === 0) {
      const langs = ["de", "ko", "cn", "vi", "zh-Hant"];
      const lang = parseInt(await alertSelect(langs));
      const selected = langs[lang];
      await changeLanguage(selected);
      const messages = await loadLocaleMessages(selected);
      void downloadFile(
        "lang.json",
        new TextEncoder().encode(JSON.stringify(messages, null, 4)),
      );
      alertNormal(
        "Downloaded JSON, translate it, and send it to the dev by discord DM and email. I will add it to the next version.",
      );
    } else {
      const messages = await loadLocaleMessages("en");
      void downloadFile(
        "lang.json",
        new TextEncoder().encode(JSON.stringify(messages, null, 4)),
      );
      alertNormal(
        "Downloaded JSON, translate it, and send it to the dev by discord DM and email. I will add it to the next version.",
      );
    }

    const sql = await getSqlStorage();
    await sql.setting.set("language", "en");
    targetLanguage = "en";
  }

  await changeLanguage(targetLanguage);
  langState.changed = true;
}

/**
 * Reads the message of a caught value, preferring Error instances.
 * 포획된 값의 메시지를 읽되 Error 인스턴스를 우선함.
 *
 * @param error - Caught value. / 포획된 값.
 * @returns The message string. / 메시지 문자열.
 */
function caughtMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Imports a previously exported translation cache JSON file.
 * 이전에 내보낸 번역 캐시 JSON 파일을 가져옴.
 */
async function importTranslationCache(): Promise<void> {
  try {
    const files = await selectFileByDom([".json"]);
    if (!files || files.length === 0) return;
    if (!files[0].name.endsWith(".json")) {
      void alertError("Invalid file type. Please select a .json file.");
      return;
    }
    const text = await files[0].text();
    const parsed: unknown = JSON.parse(text);
    const data = parseJsonObject(parsed);
    if (data === null) {
      void alertError("Invalid JSON format");
      return;
    }
    const entries: [string, string][] = [];
    for (const [key, value] of Object.entries(data)) {
      if (typeof value !== "string") {
        void alertError("Invalid JSON format");
        return;
      }
      entries.push([key, value]);
    }

    const confirmed = await alertConfirm(
      m.importTranslationCacheConfirm(),
    );
    if (!confirmed) return;
    alertWait(m.loading());
    const { count, failed } = await importLLMCacheFromJSON(
      Object.fromEntries(entries),
    );
    if (failed > 0) {
      void alertError(
        m.importTranslationCacheFailed()
          .replace("{0}", String(count))
          .replace("{1}", String(failed)),
      );
    } else {
      alertNormal(
        m.importTranslationCacheSuccess().replace(
          "{0}",
          String(count),
        ),
      );
    }
  } catch (e) {
    void alertError(caughtMessage(e));
  }
}

export const languageSettingsItems: SettingItem[] = [
  {
    id: "lang.header",
    type: "header",
    labelKey: "language",
    options: { level: "h2" },
  },

  // UI Language
  {
    id: "lang.uiLanguage",
    type: "select",
    labelKey: "UiLanguage",
    bindKey: "language",
    classes: "mt-4",
    options: {
      selectOptions: [
        { value: "de", label: "Deutsch" },
        { value: "en", label: "English" },
        { value: "ko", label: "한국어" },
        { value: "cn", label: "中文" },
        { value: "zh-Hant", label: "中文(繁體)" },
        { value: "vi", label: "Tiếng Việt" },
        { value: "translang", label: "[Translate in your own language]" },
      ],
    },
    onChange: (val, ctx) => {
      void handleUiLanguageChange(val, ctx);
    },
  },

  {
    id: "lang.restartWarn",
    type: "header",
    fallbackLabel: "Close the settings to take effect",
    options: { level: "span" },
    classes: "bg-red-500 text-sm",
    condition: () => langState.changed,
  },

  // Translator Base
  {
    id: "lang.translatorLang",
    type: "select",
    labelKey: "translatorLanguage",
    bindKey: "translator",
    classes: "mt-4",
    options: {
      selectOptions: [
        { value: "", labelKey: "disabled" },
        { value: "ko", label: "Korean" },
        { value: "ru", label: "Russian" },
        { value: "zh", label: "Chinese" },
        {
          value: "zh-TW",
          label: "Chinese (Traditional)",
          condition: (ctx) => ctx.db.translatorType === "google",
        },
        {
          value: "fa",
          label: "Persian (Farsi)",
          condition: (ctx) => ctx.db.translatorType === "google",
        },
        { value: "ja", label: "Japanese" },
        { value: "fr", label: "French" },
        { value: "es", label: "Spanish" },
        { value: "pt", label: "Portuguese" },
        { value: "de", label: "German" },
        { value: "id", label: "Indonesian" },
        { value: "ms", label: "Malaysian" },
        { value: "uk", label: "Ukranian" },
      ],
    },
  },

  {
    id: "lang.translatorType",
    type: "select",
    labelKey: "translatorType",
    bindKey: "translatorType",
    classes: "mt-4",
    condition: (ctx) => !!ctx.db.translator,
    options: {
      selectOptions: [
        { value: "google", label: "Google" },
        { value: "deepl", label: "DeepL" },
        { value: "llm", label: "Ax. Model" },
        { value: "deeplX", label: "DeepL X" },
        { value: "bergamot", label: "Firefox" },
      ],
    },
  },

  // Translator Specific Configurations
  {
    id: "lang.deeplWebWarn",
    type: "header",
    labelKey: "webdeeplwarn",
    options: { level: "warning" },
    condition: (ctx) =>
      !!ctx.db.translator && ctx.db.translatorType === "deepl" && !isTauri,
  },

  {
    id: "lang.deeplKey",
    type: "text",
    labelKey: "deeplKey",
    bindKey: "deeplOptions",
    getValue: (ctx) => ctx.db.deeplOptions?.key,
    setValue: (ctx, value: unknown) => {
      if (typeof value === "string") {
        const current = ctx.db.deeplOptions ?? { key: "", freeApi: false };
        ctx.db.deeplOptions = { ...current, key: value };
      }
    },
    classes: "mt-4",
    condition: (ctx) =>
      !!ctx.db.translator && ctx.db.translatorType === "deepl",
  },

  {
    id: "lang.deeplFree",
    type: "check",
    labelKey: "deeplFreeKey",
    bindKey: "deeplOptions",
    getValue: (ctx) => ctx.db.deeplOptions?.freeApi,
    setValue: (ctx, value: unknown) => {
      if (typeof value === "boolean") {
        const current = ctx.db.deeplOptions ?? { key: "", freeApi: false };
        ctx.db.deeplOptions = { ...current, freeApi: value };
      }
    },
    classes: "mt-2",
    condition: (ctx) =>
      !!ctx.db.translator && ctx.db.translatorType === "deepl",
  },

  {
    id: "lang.deeplXUrl",
    type: "text",
    labelKey: "deeplXUrl",
    bindKey: "deeplXOptions",
    getValue: (ctx) => ctx.db.deeplXOptions?.url,
    setValue: (ctx, value: unknown) => {
      if (typeof value === "string") {
        const current = ctx.db.deeplXOptions ?? { url: "", token: "" };
        ctx.db.deeplXOptions = { ...current, url: value };
      }
    },
    classes: "mt-4",
    condition: (ctx) =>
      !!ctx.db.translator && ctx.db.translatorType === "deeplX",
  },

  {
    id: "lang.deeplXToken",
    type: "text",
    labelKey: "deeplXToken",
    bindKey: "deeplXOptions",
    getValue: (ctx) => ctx.db.deeplXOptions?.token,
    setValue: (ctx, value: unknown) => {
      if (typeof value === "string") {
        const current = ctx.db.deeplXOptions ?? { url: "", token: "" };
        ctx.db.deeplXOptions = { ...current, token: value };
      }
    },
    classes: "mt-4",
    condition: (ctx) =>
      !!ctx.db.translator && ctx.db.translatorType === "deeplX",
  },

  {
    id: "lang.llmPresets",
    type: "custom",
    componentId: "TranslatorPresetSettings",
    condition: (ctx) => !!ctx.db.translator && ctx.db.translatorType === "llm",
  },

  {
    id: "lang.googleSourceLang",
    type: "select",
    labelKey: "sourceLanguage",
    bindKey: "translatorInputLanguage",
    classes: "mt-4",
    condition: (ctx) =>
      !!ctx.db.translator && ctx.db.translatorType === "google",
    options: {
      selectOptions: [
        { value: "auto", label: "Auto" },
        { value: "en", label: "English" },
        { value: "zh", label: "Chinese" },
        { value: "ja", label: "Japanese" },
        { value: "ko", label: "Korean" },
        { value: "fr", label: "French" },
        { value: "es", label: "Spanish" },
        { value: "de", label: "German" },
        { value: "ru", label: "Russian" },
      ],
    },
  },

  {
    id: "lang.bergamotHtml",
    type: "check",
    labelKey: "htmlTranslation",
    bindKey: "htmlTranslation",
    classes: "mt-4",
    condition: (ctx) =>
      !!ctx.db.translator && ctx.db.translatorType === "bergamot",
  },

  // General Translation Options
  {
    id: "lang.autoTranslate",
    type: "check",
    labelKey: "autoTranslation",
    bindKey: "autoTranslate",
    classes: "mt-2",
    condition: (ctx) => !!ctx.db.translator,
  },

  {
    id: "lang.combineTranslation",
    type: "check",
    labelKey: "combineTranslation",
    bindKey: "combineTranslation",
    helpKey: "combineTranslation",
    classes: "mt-4",
    condition: (ctx) => !!ctx.db.translator,
  },

  {
    id: "lang.legacyTranslation",
    type: "check",
    labelKey: "legacyTranslation",
    bindKey: "legacyTranslation",
    helpKey: "legacyTranslation",
    classes: "mt-4",
    condition: (ctx) => !!ctx.db.translator,
  },

  {
    id: "lang.translateBeforeHTML",
    type: "check",
    labelKey: "translateBeforeHTMLFormatting",
    bindKey: "translateBeforeHTMLFormatting",
    helpKey: "translateBeforeHTMLFormatting",
    classes: "mt-4",
    condition: (ctx) => !!ctx.db.translator && ctx.db.translatorType === "llm",
  },

  {
    id: "lang.autoTranslateCachedOnly",
    type: "check",
    labelKey: "autoTranslateCachedOnly",
    bindKey: "autoTranslateCachedOnly",
    helpKey: "autoTranslateCachedOnly",
    classes: "mt-4",
    condition: (ctx) => !!ctx.db.translator && ctx.db.translatorType === "llm",
  },

  // Translation Cache
  {
    id: "lang.exportCache",
    type: "button",
    labelKey: "exportTranslationCache",
    classes: "mt-4",
    condition: (ctx) => !!ctx.db.translator && ctx.db.translatorType === "llm",
    options: {
      onClick: async () => {
        alertWait(m.loading());
        try {
          const cache = await exportLLMCacheAsJSON();
          const entries = Object.keys(cache).length;
          if (entries === 0) {
            alertNormal(m.exportTranslationCacheEmpty());
            return;
          }
          const json = JSON.stringify(cache, null, 2);
          await downloadFile(
            "translation_cache.json",
            new TextEncoder().encode(json),
          );
          alertNormal(m.exportTranslationCacheSuccess());
        } catch (e) {
          void alertError(caughtMessage(e));
        }
      },
    },
  },

  {
    id: "lang.importCache",
    type: "button",
    labelKey: "importTranslationCache",
    classes: "mt-2",
    condition: (ctx) => !!ctx.db.translator && ctx.db.translatorType === "llm",
    options: {
      onClick: () => {
        void importTranslationCache();
      },
    },
  },

  {
    id: "lang.clearCache",
    type: "button",
    labelKey: "clearTranslationCache",
    classes: "mt-2",
    condition: (ctx) => !!ctx.db.translator && ctx.db.translatorType === "llm",
    options: {
      onClick: async () => {
        try {
          const confirmed = await alertConfirm(
            m.clearTranslationCacheConfirm(),
          );
          if (!confirmed) return;
          alertWait(m.loading());
          await clearLLMCache();
          alertNormal(m.clearTranslationCacheSuccess());
        } catch (e) {
          void alertError(caughtMessage(e));
        }
      },
    },
  },
];
