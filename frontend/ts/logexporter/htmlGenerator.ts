import { mount, unmount } from "svelte";
import type {
  ColorPalette,
  ExportFormat,
  LogExportData,
  LogExporterSettings,
  LogMessageData,
  ReplacementRule,
} from "./types";
import { generateMarkdownLog, generateTextLog } from "./logGenerator";
import { escapeHtml } from "./chatData.svelte";
import { applyRulesToString, imageUrlToDataUrl } from "./messageRenderer";
import Chats from "src/lib/ChatScreens/Chats.svelte";
import { selectedCharID } from "src/ts/core/stores.svelte";
import { get } from "svelte/store";
import { getUserIcon, getUserName } from "src/ts/util/util";
import {
  findCharacterbyId,
  getCharacterListItemByIndex,
} from "src/ts/character/lookup";
import type { groupChat, Message } from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";

/**
 * Standalone HTML / Markdown / Text export generation.
 * HTML export renders Chats.svelte offscreen (with hideButtons: true) so it
 * produces an identical visual representation to DefaultChatScreen.svelte.
 */

const DEFAULT_RENDER_TIMEOUT_MS = 15000;
const DEFAULT_STANDALONE_BG = "#282a36";

export interface StandaloneHtmlOptions {
  title?: string;
  language?: string;
  customStyles?: string;
  backgroundColor?: string;
  previewWidth?: number;
}

/** Collects cssText from one stylesheet, tolerating cross-origin restrictions. */
function collectSheetRules(sheet: CSSStyleSheet): string[] {
  const rules: string[] = [];
  try {
    for (let j = 0; j < sheet.cssRules.length; j++) {
      rules.push(sheet.cssRules[j].cssText);
    }
  } catch {
    // Cross-origin stylesheet security restriction (ignore)
  }
  return rules;
}

/** Extracts all available CSS rules from active document stylesheets. */
export function extractAppStyles(): string {
  if (typeof document === "undefined") return "";
  const collected: string[] = [];
  try {
    for (let i = 0; i < document.styleSheets.length; i++) {
      collected.push(...collectSheetRules(document.styleSheets[i]));
    }
  } catch (e) {
    console.warn("[logexporter] Failed to read stylesheets:", e);
  }
  return collected.join("\n");
}

const ROOT_CSS_VARIABLE_NAMES = [
  "--risu-theme-bgcolor",
  "--risu-theme-darkbg",
  "--risu-theme-borderc",
  "--risu-theme-selected",
  "--risu-theme-draculared",
  "--risu-theme-textcolor",
  "--risu-theme-textcolor2",
  "--risu-theme-darkborderc",
  "--risu-theme-darkbutton",
  "--risu-font-family",
  "--FontColorStandard",
  "--FontColorBold",
  "--FontColorItalic",
  "--FontColorItalicBold",
  "--FontColorQuote1",
  "--FontColorQuote2",
] as const;

/** Pushes a CSS variable line unless the variable was already collected. */
function pushCssVariable(vars: string[], name: string, value: string): void {
  if (value && !vars.some((v) => v.includes(name))) {
    vars.push(`  ${name}: ${value};`);
  }
}

/** Serializes current CSS custom properties from :root. */
export function getRootCssVariables(colorPalette?: ColorPalette): string {
  const vars: string[] = [];
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    const computed = window.getComputedStyle(root);
    for (const name of ROOT_CSS_VARIABLE_NAMES) {
      const val =
        computed.getPropertyValue(name) || root.style.getPropertyValue(name);
      if (val) vars.push(`  ${name}: ${val.trim()};`);
    }
  }

  // Fallbacks if not present
  if (colorPalette?.background) {
    pushCssVariable(vars, "--risu-theme-bgcolor", colorPalette.background);
  }
  if (colorPalette?.text) {
    pushCssVariable(vars, "--risu-theme-textcolor", colorPalette.text);
  }

  return `:root {\n${vars.join("\n")}\n}`;
}

export function buildStandaloneHtmlDocument(
  bodyContent: string,
  options: StandaloneHtmlOptions = {},
): string {
  const {
    title = "Chat Log",
    language = "ko",
    customStyles = "",
    backgroundColor = DEFAULT_STANDALONE_BG,
    previewWidth = 800,
  } = options;

  const rootCss = getRootCssVariables();
  const appStyles = extractAppStyles();

  return `<!DOCTYPE html>
<html lang="${language}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
  <style>
    *, *::before, *::after {
      box-sizing: border-box;
    }
    ${rootCss}
    ${appStyles}
    html, body {
      margin: 0;
      padding: 0;
      min-height: 100%;
      background-color: var(--risu-theme-bgcolor, ${backgroundColor});
      color: var(--risu-theme-textcolor, #f5f5f5);
      font-family: var(--risu-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
    }
    body {
      padding: 20px 10px;
      display: flex;
      justify-content: center;
      align-items: flex-start;
      overflow-y: auto;
    }
    .risu-html-export-container {
      width: 100%;
      max-width: ${previewWidth}px;
    }
    img, video {
      max-width: 100%;
      height: auto;
    }
    ${customStyles.trim() ? `\n    ${customStyles.trim()}` : ""}
  </style>
</head>
<body>
  <div class="risu-html-export-container">
    ${bodyContent}
  </div>
</body>
</html>`;
}

/** Resolves the exportable text of a single log message. */
function resolveMessageText(
  m: LogMessageData,
  rules: ReplacementRule[] | undefined,
): string {
  const base = m.rawMessage?.data ?? m.text;
  if (rules && rules.length > 0) return applyRulesToString(base, rules);
  return base;
}

/**
 * Converts one {@link LogMessageData} entry into a domain {@link Message}.
 * 하나의 {@link LogMessageData} 항목을 도메인 {@link Message}로 변환함.
 *
 * @param m - Export log message entry. 내보내기 로그 메시지 항목.
 * @param idx - Zero-based message index used as fallback id. 대체 id로 사용할 0 기반 메시지 인덱스.
 * @param rules - Optional text replacement rules. 선택적 텍스트 치환 규칙.
 * @returns Domain message ready for `Chats.svelte`. `Chats.svelte`에 전달할 도메인 메시지.
 */
function toExportMessage(
  m: LogMessageData,
  idx: number,
  rules?: ReplacementRule[],
): Message {
  const data = resolveMessageText(m, rules);
  const raw = m.rawMessage;
  if (raw) {
    return {
      id: raw.id,
      role: m.role,
      data,
      name: m.name,
      time: m.time,
      saying: raw.saying,
      otherUser: raw.otherUser,
      disabled: raw.disabled,
      isComment: raw.isComment,
      generationInfo: raw.generationInfo,
    };
  }
  return {
    id: `log-msg-${idx}`,
    role: m.role,
    data,
    name: m.name,
    time: m.time,
    otherUser: false,
    disabled: false,
    isComment: false,
  };
}

/** Converts LogExportData messages into Message[] array for Chats.svelte. */
export function convertLogDataToMessages(
  data: LogExportData,
  rules?: ReplacementRule[],
): Message[] {
  return data.messages.map((m, idx) => toExportMessage(m, idx, rules));
}

/** Embeds one <img> src into a Base64 Data URL when possible. */
async function embedImageSrc(img: HTMLImageElement): Promise<void> {
  const src = img.getAttribute("src");
  if (!src || src.startsWith("data:")) return;
  try {
    const dataUrl = await imageUrlToDataUrl(src);
    if (dataUrl.startsWith("data:")) {
      img.setAttribute("src", dataUrl);
    }
  } catch (e) {
    console.warn("[logexporter] Failed to embed img src:", src, e);
  }
}

/** Embeds an inline style background-image into a Data URL when possible. */
async function embedBackgroundImage(el: HTMLElement): Promise<void> {
  const style = el.getAttribute("style") || "";
  const urlMatch = style.match(/url\(['"]?(.*?)['"]?\)/);
  const originalUrl = urlMatch?.[1];
  if (!originalUrl || originalUrl.startsWith("data:")) return;
  try {
    const dataUrl = await imageUrlToDataUrl(originalUrl);
    if (dataUrl.startsWith("data:")) {
      el.style.backgroundImage = `url("${dataUrl}")`;
    }
  } catch (e) {
    console.warn("[logexporter] Failed to embed bg image:", originalUrl, e);
  }
}

/** Embeds all images in the container into Base64 Data URLs. */
async function embedContainerImages(container: HTMLElement): Promise<void> {
  const imgs = container.querySelectorAll<HTMLImageElement>("img");
  for (const img of imgs) {
    await embedImageSrc(img);
  }

  const bgElements = container.querySelectorAll<HTMLElement>(
    '[style*="background-image"], [style*="background"]',
  );
  for (const el of bgElements) {
    await embedBackgroundImage(el);
  }
}

/** Reports whether every expected chat text has rendered content. */
function allChatTextsRendered(
  container: HTMLElement,
  expectedCount: number,
): boolean {
  if (expectedCount === 0) return true;
  const chatTexts = container.querySelectorAll(".chattext");
  return (
    chatTexts.length > 0 &&
    Array.from(chatTexts).every(
      (el) => (el.textContent || "").trim().length > 0,
    )
  );
}

/** Waits for offscreen Chats component to complete parsing and rendering. */
function waitForChatsRenderReady(
  container: HTMLElement,
  expectedCount: number,
): Promise<void> {
  return new Promise((resolve) => {
    const started = Date.now();
    const check = async () => {
      if (Date.now() - started > DEFAULT_RENDER_TIMEOUT_MS) {
        // If timeout reached, proceed anyway with whatever rendered
        resolve();
        return;
      }

      const mountedContainers = container.querySelectorAll(
        ".chat-message-container",
      );
      const rendered =
        mountedContainers.length >= expectedCount &&
        allChatTextsRendered(container, expectedCount);

      if (rendered || Date.now() - started > 2000) {
        try {
          // Wait for document fonts if available
          await document.fonts.ready;
        } catch {
          // fonts API unavailable — proceed without waiting
        }
        // Short RAF tick to allow DOM layout to settle
        setTimeout(() => resolve(), 50);
        return;
      }
      setTimeout(() => {
        void check();
      }, 30);
    };
    setTimeout(() => {
      void check();
    }, 30);
  });
}

/** Builds a minimal placeholder character when none could be resolved. */
function buildFallbackCharacter(data: LogExportData): character {
  return {
    name: data.charInfo.name || "AI",
    image: data.charInfo.avatarUrl || "",
    chats: [{ message: [], note: "", name: "", localLore: [] }],
    chatPage: 0,
    firstMessage: "",
    alternateGreetings: [],
    largePortrait: false,
    type: "character",
    desc: "",
    notes: "",
    chatFolders: [],
    viewScreen: "none",
    bias: [],
    emotionImages: [],
    globalLore: [],
    chaId: data.characterId ?? "",
    sdData: [],
    customscript: [],
    triggerscript: [],
    utilityBot: false,
    exampleMessage: "",
    creatorNotes: "",
    systemPrompt: "",
    postHistoryInstructions: "",
    replaceGlobalNote: "",
    additionalText: "",
    tags: [],
    creator: "",
    characterVersion: "",
    personality: "",
    scenario: "",
    firstMsgIndex: 0,
  };
}

/** Resolves the character object used for rendering the exported chat. */
async function resolveRenderCharacter(
  data: LogExportData,
  selItem: { chaId: string } | null,
): Promise<character | groupChat> {
  let resolvedChar: character | groupChat | null = data.character ?? null;
  if (!resolvedChar && data.characterId) {
    resolvedChar = await findCharacterbyId(data.characterId);
  }
  if (!resolvedChar && selItem) {
    resolvedChar = await findCharacterbyId(selItem.chaId);
  }
  return resolvedChar ?? buildFallbackCharacter(data);
}

/** Renders Chats.svelte offscreen (with hideButtons: true) and returns its serialized HTML. */
export async function renderLogHtml(
  data: LogExportData,
  settings: LogExporterSettings,
): Promise<string> {
  const container = document.createElement("div");
  container.style.position = "fixed";
  container.style.left = "-10000px";
  container.style.top = "0";
  container.style.zIndex = "-1000";
  container.style.width = `${settings.previewWidth || 800}px`;
  document.body.appendChild(container);

  const selId = get(selectedCharID);
  const selItem = selId >= 0 ? await getCharacterListItemByIndex(selId) : null;
  const currentChar = await resolveRenderCharacter(data, selItem);

  const chatMessages = convertLogDataToMessages(
    data,
    settings.replacementRules,
  );
  const userIcon = await getUserIcon();
  const currentUsername = await getUserName();
  const largePortrait =
    currentChar.type === "character"
      ? currentChar.largePortrait ?? false
      : false;

  const app = mount(Chats, {
    target: container,
    props: {
      messages: chatMessages,
      currentCharacter: currentChar,
      currentUsername: currentUsername,
      userIcon: userIcon,
      loadPages: chatMessages.length,
      userIconPortrait: largePortrait,
      hideButtons: true,
    },
  });

  try {
    await waitForChatsRenderReady(container, chatMessages.length);
    if (settings.embedImages !== false) await embedContainerImages(container);

    return container.innerHTML;
  } finally {
    try {
      await unmount(app);
    } catch {
      // unmount failures must not block container cleanup
    }
    container.remove();
  }
}

export interface GenerateExportResult {
  format: ExportFormat;
  content: string;
  extension: string;
  mime: string;
}

/** Generates export content in the requested format. */
export async function generateExport(
  data: LogExportData,
  settings: LogExporterSettings,
  colorPalette: ColorPalette,
): Promise<GenerateExportResult> {
  switch (settings.format) {
    case "markdown":
      return {
        format: "markdown",
        content: generateMarkdownLog(data.messages, settings),
        extension: "md",
        mime: "text/markdown;charset=utf-8",
      };
    case "text":
      return {
        format: "text",
        content: generateTextLog(data.messages, settings),
        extension: "txt",
        mime: "text/plain;charset=utf-8",
      };
    case "html": {
      const raw = await renderLogHtml(data, settings);
      const doc = buildStandaloneHtmlDocument(raw, {
        title: data.charInfo.name
          ? `${data.charInfo.name}${data.charInfo.chatName ? ` - ${data.charInfo.chatName}` : ""}`
          : "Chat Log",
        customStyles: settings.customCss,
        backgroundColor: colorPalette.background || DEFAULT_STANDALONE_BG,
        previewWidth: settings.previewWidth || 800,
      });
      return {
        format: "html",
        content: doc,
        extension: "html",
        mime: "text/html;charset=utf-8",
      };
    }
    case "basic":
    default:
      throw new Error("Use saveAsImage for the basic (image) format");
  }
}