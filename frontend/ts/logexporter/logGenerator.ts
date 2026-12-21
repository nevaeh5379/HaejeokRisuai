import type {
  ColorPalette,
  LogExporterSettings,
  LogMessageData,
  ReplacementRule,
  ThemeInfo,
} from "./types";
import { THEMES, COLORS } from "./constants";

/**
 * Markdown / plain-text log generators.
 * The themed HTML export path lives in htmlGenerator.ts (offscreen render).
 */

export interface GeneratorContext {
  settings: LogExporterSettings;
}

function applyRegexRule(text: string, rule: ReplacementRule): string {
  let flags = rule.flags ?? "g";
  if (!flags.includes("g")) flags += "g";
  return text.replace(new RegExp(rule.pattern, flags), rule.replacement);
}

function applyLiteralRule(text: string, rule: ReplacementRule): string {
  return text.split(rule.pattern).join(rule.replacement);
}

function applyRulesToText(text: string, settings: LogExporterSettings): string {
  let result = text;
  for (const rule of settings.replacementRules) {
    if (rule.isEnabled === false || !rule.pattern) continue;
    try {
      result = rule.isRegex
        ? applyRegexRule(result, rule)
        : applyLiteralRule(result, rule);
    } catch {
      // invalid pattern — skip
    }
  }
  return result;
}

/** Generates a formatted markdown chat log. */
export function generateMarkdownLog(
  messages: LogMessageData[],
  settings: LogExporterSettings,
): string {
  return messages
    .map((msg) => {
      const text = applyRulesToText(msg.text, settings);
      const time = msg.time
        ? ` \`${new Date(msg.time).toLocaleString()}\``
        : "";
      return `**${msg.name}**${time}\n\n${text}\n\n---\n\n`;
    })
    .join("");
}

/** Generates a plain-text chat log. */
export function generateTextLog(
  messages: LogMessageData[],
  settings: LogExporterSettings,
): string {
  return messages
    .map((msg) => {
      const text = applyRulesToText(msg.text, settings);
      const time = msg.time ? ` [${new Date(msg.time).toLocaleString()}]` : "";
      return `${msg.name}${time}: ${text}\n\n`;
    })
    .join("");
}

/**
 * Theme lookup map for the simple HTML fallback export.
 * 단순 HTML 대체 내보내기에 사용하는 테마 조회 맵.
 */
const THEME_LOOKUP: ReadonlyMap<string, ThemeInfo> = new Map(
  Object.entries(THEMES),
);

/** Resolves the palette used by the simple HTML fallback export. */
export function resolveSimplePalette(
  settings: LogExporterSettings,
): ColorPalette {
  if (settings.theme === "basic" || settings.theme === "custom") {
    return COLORS[settings.color];
  }

  const theme = THEME_LOOKUP.get(settings.theme);
  return theme?.color || COLORS.dark;
}
