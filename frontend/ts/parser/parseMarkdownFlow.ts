import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { groupChat } from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import * as m from "src/paraglide/messages";
import { findCharacterbyId } from "../character/lookup";
import { getUserName, getPersonaPrompt } from "../util/util";
import { processScriptFull } from "../process/scripts/scripts";
import { getModules } from "../process/modules/modules";
import { parseAdditionalAssets, parseInlayAssets } from "./assetParse";
import {
  encodeStyle,
  onboardingPurifyConfig,
  renderHighlightableMarkdown,
  trimMarkdown,
} from "./markdownRender";
import { risuChatParser } from "./risuChatParser";
import {
  loadParserSettings,
  withParserContext,
  withParserSettings,
  type CbsConditions,
  type ParserSettingsView,
  type simpleCharacterArgument,
} from "./parserState.svelte";

type ParseMarkdownChar =
  | CharacterFields
  | character
  | simpleCharacterArgument
  | groupChat
  | null;

type ParseMarkdownPipelineOptions = {
  data: string;
  char: ParseMarkdownChar;
  mode: "normal" | "back" | "pretranslate" | "notrim";
  chatID: number;
  cbsConditions: CbsConditions;
  chatTarget?: ChatExecutionTarget;
  settings: ParserSettingsView;
  additionalAssetMode: "normal" | "back";
};

/**
 * Scans a `<Thoughts>` block and returns its end position.
 * `<Thoughts>` 블록을 스캔하고 끝 위치를 반환합니다.
 *
 * @param data - Full text. 전체 텍스트입니다.
 * @param start - Block start index. 블록 시작 인덱스입니다.
 * @returns End position, or `null` when unterminated. 끝 위치이며 종료되지 않으면 `null`입니다.
 */
function scanThoughtsBlock(
  data: string,
  start: number,
): { end: number } | null {
  let j = start + 10;
  let depth = 1;
  while (j < data.length && depth > 0) {
    if (data.slice(j, j + 10) === "<Thoughts>") depth++;
    if (data.slice(j, j + 11) === "</Thoughts>") depth--;
    j++;
  }

  if (depth !== 0) return null;
  return { end: j };
}

/**
 * Replaces `<tool_call>` markers with their display markup.
 * `<tool_call>` 마커를 표시 마크업으로 대체합니다.
 *
 * @param result - Text with tool call markers. tool call 마커가 들어간 텍스트입니다.
 * @returns Text with rendered tool call divs. 렌더링된 tool call div가 들어간 텍스트입니다.
 */
function replaceToolCalls(result: string): string {
  return result.replace(
    /<tool_call>(.+?)<\/tool_call>/gms,
    (full: string, txt: string) => {
      const parts = txt.split("\uf100");
      const toolName = parts.length > 1 ? parts[1] : "unknown";
      return `<div class="x-risu-tool-call">🛠️ ${m.toolCalled().replace("{{tool}}", toolName)}</div>\n\n`;
    },
  );
}

/**
 * Converts `<Thoughts>` blocks into collapsible details and tool calls.
 * `<Thoughts>` 블록을 접을 수 있는 details와 tool call로 변환합니다.
 *
 * @param data - Markup source. 마크업 원본입니다.
 * @returns Processed text. 처리된 텍스트입니다.
 */
function parseThoughtsAndTools(data: string): string {
  let result = "";
  let i = 0;
  while (i < data.length) {
    if (data.slice(i, i + 10) === "<Thoughts>") {
      const scanned = scanThoughtsBlock(data, i);
      if (scanned) {
        result += `<details><summary>${m.cot()}</summary>${data.substring(i + 10, scanned.end - 1)}</details>`;
        i = scanned.end + 10;
        continue;
      }
    }
    result += data[i++];
  }

  return replaceToolCalls(result);
}

/**
 * Runs the post-asset markdown pipeline: scripts, inlays, styles, rendering.
 * 에셋 후 마크다운 파이프라인 실행: 스크립트, 인레이, 스타일, 렌더링.
 *
 * @param options - Pipeline options. 파이프라인 옵션입니다.
 * @returns Final HTML. 최종 HTML입니다.
 */
async function runParseMarkdownPipeline(
  options: ParseMarkdownPipelineOptions,
): Promise<string> {
  let data = options.data;
  const char = options.char;
  let firstParsed = "";

  if (char && char.type !== "group") {
    data = await parseAdditionalAssets(data, {
      char,
      mode: options.additionalAssetMode,
      chatId: options.chatID,
      settings: options.settings,
    });
    firstParsed = data;
  }

  if (char) {
    data = (
      await processScriptFull(
        char,
        data,
        "editdisplay",
        options.chatID,
        options.cbsConditions,
        options.chatTarget,
      )
    ).data;
  }

  if (firstParsed !== data && char && char.type !== "group") {
    data = await parseAdditionalAssets(data, {
      char,
      mode: options.additionalAssetMode,
      chatId: options.chatID,
      settings: options.settings,
    });
  }

  data = await parseInlayAssets(data, options.settings);

  data = parseThoughtsAndTools(data);

  data = encodeStyle(data);
  if (options.mode === "normal" || options.mode === "notrim") {
    data = await withParserSettings(options.settings, () =>
      renderHighlightableMarkdown(data),
    );

    if (options.mode === "notrim") return data;
  }
  return trimMarkdown(data, undefined, options.settings);
}

/**
 * Parses markdown message data into display HTML: assets, CBS scripts,
 * inlays, thoughts, styles, and highlighting.
 * 마크다운 메시지 데이터를 표시 HTML로 파싱: 에셋, CBS 스크립트, 인레이,
 * 사고, 스타일, 하이라이트.
 *
 * @param args - Tuple of data, character, mode, chat id, conditions, target.
 * 데이터, 캐릭터, 모드, 채팅 ID, 조건, 대상의 튜플입니다.
 * @returns Rendered HTML. 렌더링된 HTML입니다.
 */
export async function ParseMarkdown(
  ...args: [
    data: string,
    charArg?: CharacterFields | character | simpleCharacterArgument | groupChat | string | null,
    mode?: "normal" | "back" | "pretranslate" | "notrim",
    chatID?: number,
    cbsConditions?: CbsConditions,
    chatTarget?: ChatExecutionTarget
  ]
): Promise<string> {
  const [
    data,
    charArg = null,
    mode = "normal",
    chatID = -1,
    cbsConditions = {},
    chatTarget,
  ] = args;

  const settings = await loadParserSettings();
  const additionalAssetMode = mode === "back" ? "back" : "normal";
  const char =
    typeof charArg === "string" ? await findCharacterbyId(charArg) : charArg;
  const moduleCharacter =
    char && char.type !== "simple" ? char : undefined;
  const [userName, personaPrompt, modules] = await Promise.all([
    getUserName(chatTarget),
    getPersonaPrompt(chatTarget),
    getModules(moduleCharacter),
  ]);
  const moduleLorebooks = modules.flatMap((module) => module.lorebook ?? []);

  return withParserContext(
    { userName, personaPrompt, modules, moduleLorebooks },
    () =>
      runParseMarkdownPipeline({
        data,
        char,
        mode,
        chatID,
        cbsConditions,
        chatTarget,
        settings,
        additionalAssetMode,
      }),
  );
}

/**
 * Renders a character's onboarding HTML: assets and CBS are resolved, then it
 * goes through the same DOMPurify + <style> scoping as chat messages.
 * Scoped styles are prefixed with `.chattext`, so the caller must render the
 * result inside a `.chattext` element.
 */
export async function parseOnboardingHTML(
  data: string,
  char: character,
  chatTarget?: ChatExecutionTarget,
): Promise<string> {
  const settings = await loadParserSettings();
  const [userName, personaPrompt, modules] = await Promise.all([
    getUserName(chatTarget),
    getPersonaPrompt(chatTarget),
    getModules(char),
  ]);
  const moduleLorebooks = modules.flatMap((module) => module.lorebook ?? []);
  return withParserContext(
    { userName, personaPrompt, modules, moduleLorebooks },
    async () => {
      let parsed = await parseAdditionalAssets(data, {
        char,
        mode: "normal",
        chatId: -1,
        settings,
      });
      parsed = risuChatParser(parsed, { chara: char, chatTarget, db: settings });
      parsed = await parseInlayAssets(parsed, settings);
      parsed = encodeStyle(parsed);
      return trimMarkdown(parsed, onboardingPurifyConfig, settings);
    },
  );
}