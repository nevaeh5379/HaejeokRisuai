import type {
  ColorPalette,
  LogExporterSettings,
  LogMessageData,
  ThemeInfo,
} from "./types";
import { THEMES, COLORS } from "./constants";
import { htmlToText } from "./chatData.svelte";
import { applyRulesToString } from "./messageRenderer";

/**
 * Markdown / plain-text log generators.
 * The themed HTML export path lives in htmlGenerator.ts (offscreen render).
 */

export interface GeneratorContext {
  settings: LogExporterSettings;
}

function resolveMessageText(
  msg: LogMessageData,
  settings: LogExporterSettings,
): string {
  const rules = settings.replacementRules;
  const hasActiveRules =
    !!rules && rules.some((rule) => rule.isEnabled !== false && !!rule.pattern);

  if (!hasActiveRules) {
    return msg.text;
  }

  if (msg.html) {
    return htmlToText(applyRulesToString(msg.html, rules));
  }

  return applyRulesToString(msg.text, rules);
}

/** Generates a formatted markdown chat log. */
export function generateMarkdownLog(
  messages: LogMessageData[],
  settings: LogExporterSettings,
): string {
  return messages
    .map((msg) => {
      const text = resolveMessageText(msg, settings);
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
      const text = resolveMessageText(msg, settings);
      const time = msg.time ? ` [${new Date(msg.time).toLocaleString()}]` : "";
      return `${msg.name}${time}: ${text}\n\n`;
    })
    .join("");
}

/** Resolves the palette used by the simple HTML fallback export. */
export function resolveSimplePalette(
  settings: LogExporterSettings,
): ColorPalette {
  if (settings.theme === "basic" || settings.theme === "custom") {
    return COLORS[settings.color] || COLORS.dark;
  }
  const theme: ThemeInfo | undefined =
    THEMES[settings.theme as keyof typeof THEMES];
  return theme?.color || COLORS.dark;
}
