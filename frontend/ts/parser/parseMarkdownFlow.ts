import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { CharacterRuntimeFields } from "../character/characterParseFields";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import * as m from "src/paraglide/messages";
import { findCharacterbyId } from "../character/lookup";
import { checkPersonaBinded, getUserName, getPersonaPrompt } from "../util/util";
import { readNote } from "../chat/authorNote";
import { activeSelection } from "../storage/sql/activeSelection.svelte";
import { SqlReadCache } from "../storage/sql/sqlReadCache";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import { onStorageChanged } from "../storage/sql/storageEvents.svelte";
import {
  processScriptFull,
  type ScriptExecutionContext,
} from "../process/scripts/scripts";
import {
  collectModuleAssets,
  collectModuleRegexScripts,
  getModules,
} from "../process/modules/modules";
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
  resolveActiveChatView,
  withParserContext,
  withParserSettings,
  type CbsConditions,
  type ParserSettingsView,
} from "./parserState.svelte";

type ParseMarkdownChar = CharacterRuntimeFields | null;

type ParseMarkdownPipelineOptions = {
  data: string;
  char: ParseMarkdownChar;
  mode: "normal" | "back" | "pretranslate" | "notrim";
  chatID: number;
  cbsConditions: CbsConditions;
  chatTarget?: ChatExecutionTarget;
  settings: ParserSettingsView;
  additionalAssetMode: "normal" | "back";
  scriptContext?: ScriptExecutionContext;
};

type ParserPersonaIdentity = {
  userName: string;
  personaPrompt: string;
};

const personaIdentityCache = new SqlReadCache<string, ParserPersonaIdentity>({
  maxEntries: 4,
});
const authorNoteCache = new SqlReadCache<string, string>({
  maxEntries: 4,
});

onStorageChanged("chat", () => {
  personaIdentityCache.invalidatePrefix("chat:");
  authorNoteCache.invalidatePrefix("chat:");
});
onStorageChanged("persona", () => {
  personaIdentityCache.invalidatePrefix("persona:");
});
onStorageChanged("authorNote", () => {
  authorNoteCache.invalidatePrefix("authorNote:");
});

/**
 * Loads the active or bound persona identity once for concurrent parser calls.
 * 동시 파서 호출에 대해 활성 또는 바인딩된 페르소나 정보를 한 번만 불러온다.
 *
 * @param chatTarget - Optional chat execution target. 선택적 채팅 실행 대상.
 * @returns User display name and persona prompt. 사용자 표시 이름과 페르소나 프롬프트.
 */
async function loadParserPersonaIdentity(
  chatTarget?: ChatExecutionTarget,
): Promise<ParserPersonaIdentity> {
  const key = chatTarget?.chatId ?? activeSelection.chatId ?? "<active>";
  return personaIdentityCache.get(key, {
    tags: [`chat:${key}`, "persona:identity"],
    load: async () => {
      const binded = await checkPersonaBinded(chatTarget);
      if (binded) {
        return {
          userName: binded.name,
          personaPrompt: binded.personaPrompt,
        };
      }
      const sql = await getSqlStorage();
      const active = await sql.persona.active.get();
      if (active) {
        const fields = await active.get();
        return {
          userName: fields.name,
          personaPrompt: fields.personaPrompt,
        };
      }
      const first = await sql.persona.list(
        { offset: 0, limit: 1 },
        "name",
        "personaPrompt",
      );
      const persona = first.at(0);
      return {
        userName: persona?.name ?? "User",
        personaPrompt: persona?.personaPrompt ?? "",
      };
    },
  });
}

/**
 * Resolves the author note content for the active chat using singleflight
 * coalescing when the caller did not supply it explicitly.
 * 호출자가 작가의 노트를 명시하지 않았을 때 단일 비행(singleflight) 병합으로
 * 활성 채팅의 작가의 노트 내용을 조회한다.
 *
 * @param chatTarget - Optional chat execution target. 선택적 채팅 실행 대상.
 * @returns Author note content or `undefined` when unavailable. 작가의 노트 내용 또는 사용할 수 없으면 `undefined`.
 */
async function loadParserAuthorNote(
  chatTarget?: ChatExecutionTarget,
): Promise<string | undefined> {
  if (chatTarget?.authorNoteContent !== undefined) {
    return chatTarget.authorNoteContent;
  }
  const selectedChatId = activeSelection.chatId;
  if (!selectedChatId) return undefined;
  if (chatTarget && chatTarget.chatId !== selectedChatId) return undefined;
  return authorNoteCache.get(selectedChatId, {
    tags: [`chat:${selectedChatId}`, `authorNote:${selectedChatId}`],
    load: async () => {
      const sql = await getSqlStorage();
      const noteChat = await sql.chat
        .read(selectedChatId, "id", "note", "globalAuthorNoteId")
        .catch(() => null);
      if (!noteChat) return "";
      return readNote(noteChat);
    },
  });
}

const THOUGHTS_OPEN = "<Thoughts>";
const THOUGHTS_CLOSE = "</Thoughts>";

/**
 * Scans a nested `<Thoughts>` block using `indexOf` jumps and returns its
 * inner content end and next scan index.
 * `indexOf` 점프를 사용해 중첩된 `<Thoughts>` 블록을 스캔하고 내부 끝 위치와
 * 다음 스캔 인덱스를 반환함.
 *
 * @param data - Full text. 전체 텍스트.
 * @param start - Block start index. 블록 시작 인덱스.
 * @returns Content end and next scan index, or `null` when unterminated. 내용 끝 위치와 다음 인덱스, 종료되지 않으면 `null`.
 */
function scanThoughtsBlock(
  data: string,
  start: number,
): { contentEnd: number; nextIndex: number } | null {
  let cursor = start + THOUGHTS_OPEN.length;
  let depth = 1;
  while (depth > 0) {
    const nextClose = data.indexOf(THOUGHTS_CLOSE, cursor);
    if (nextClose === -1) return null;
    const nextOpen = data.indexOf(THOUGHTS_OPEN, cursor);
    if (nextOpen !== -1 && nextOpen < nextClose) {
      depth += 1;
      cursor = nextOpen + THOUGHTS_OPEN.length;
    } else {
      depth -= 1;
      if (depth === 0) {
        return {
          contentEnd: nextClose,
          nextIndex: nextClose + THOUGHTS_CLOSE.length,
        };
      }
      cursor = nextClose + THOUGHTS_CLOSE.length;
    }
  }
  return null;
}

/**
 * Replaces `<tool_call>` markers with their display markup.
 * `<tool_call>` 마커를 표시 마크업으로 대체함.
 *
 * @param result - Text with tool call markers. tool call 마커가 들어간 텍스트.
 * @returns Text with rendered tool call divs. 렌더링된 tool call div가 들어간 텍스트.
 */
function replaceToolCalls(result: string): string {
  if (!result.includes("<tool_call>")) return result;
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
 * `<Thoughts>` 블록을 접을 수 있는 details와 tool call로 변환함.
 *
 * @param data - Markup source. 마크업 원본.
 * @returns Processed text. 처리된 텍스트.
 */
function parseThoughtsAndTools(data: string): string {
  if (!data.includes(THOUGHTS_OPEN)) return replaceToolCalls(data);

  const chunks: string[] = [];
  let cursor = 0;
  while (cursor < data.length) {
    const openIndex = data.indexOf(THOUGHTS_OPEN, cursor);
    if (openIndex === -1) {
      chunks.push(data.slice(cursor));
      break;
    }
    if (openIndex > cursor) {
      chunks.push(data.slice(cursor, openIndex));
    }
    const scanned = scanThoughtsBlock(data, openIndex);
    if (scanned) {
      chunks.push(
        `<details><summary>${m.cot()}</summary>${data.slice(openIndex + THOUGHTS_OPEN.length, scanned.contentEnd)}</details>`,
      );
      cursor = scanned.nextIndex;
    } else {
      chunks.push(THOUGHTS_OPEN);
      cursor = openIndex + THOUGHTS_OPEN.length;
    }
  }

  return replaceToolCalls(chunks.join(""));
}

/**
 * Runs the post-asset markdown pipeline: scripts, inlays, styles, rendering.
 * 에셋 후 마크다운 파이프라인 실행: 스크립트, 인레이, 스타일, 렌더링.
 *
 * @param options - Pipeline options. 파이프라인 옵션.
 * @returns Final HTML. 최종 HTML.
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
        options.scriptContext,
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
 * 데이터, 캐릭터, 모드, 채팅 ID, 조건, 대상의 튜플.
 * @returns Rendered HTML. 렌더링된 HTML.
 */
/**
 * Builds a reusable script execution context from modules already fetched
 * for markdown parsing.
 * 마크다운 파싱을 위해 이미 조회한 모듈로 재사용 가능한 스크립트 실행
 * 컨텍스트를 구성한다.
 *
 * @param char - Active parsed character or `null`. 활성 캐릭터 또는 `null`.
 * @param modules - Preloaded active modules. 사전 로드된 활성 모듈 목록.
 * @param authorNoteContent - Optional resolved author note content. 선택적 해석된 작가의 노트 내용.
 * @returns Script execution context, or `undefined` without a character. 스크립트 실행 컨텍스트, 캐릭터가 없으면 `undefined`.
 */
type ModuleProjections = {
  lorebooks: ReturnType<typeof collectModuleLorebooks>;
  regexScripts: ReturnType<typeof collectModuleRegexScripts>;
  assets: ReturnType<typeof collectModuleAssets>;
};

function collectModuleLorebooks(
  modules: Awaited<ReturnType<typeof getModules>>,
) {
  return modules.flatMap((module) => module.lorebook ?? []);
}

const moduleProjectionsCache = new WeakMap<
  Awaited<ReturnType<typeof getModules>>,
  ModuleProjections
>();

/**
 * Memoizes derived lorebooks, regex scripts, and assets per loaded module array
 * so rendering N visible messages does not rebuild module projections N times.
 * 로드된 모듈 배열별로 로어북·정규식 스크립트·에셋 투영을 메모이제이션하여
 * N개의 메시지를 렌더링할 때 모듈 투영이 N번 반복 생성되는 것을 방지함.
 *
 * @param modules - Preloaded active modules. 사전 로드된 활성 모듈 목록.
 * @returns Cached module projections. 캐시된 모듈 투영.
 */
function getModuleProjections(
  modules: Awaited<ReturnType<typeof getModules>>,
): ModuleProjections {
  const cached = moduleProjectionsCache.get(modules);
  if (cached) return cached;
  const projections: ModuleProjections = {
    lorebooks: collectModuleLorebooks(modules),
    regexScripts: collectModuleRegexScripts(modules),
    assets: collectModuleAssets(modules),
  };
  moduleProjectionsCache.set(modules, projections);
  return projections;
}

function buildParserScriptContext(input: {
  char: ParseMarkdownChar;
  modules: Awaited<ReturnType<typeof getModules>>;
  projections: ModuleProjections;
  authorNoteContent: string | undefined;
  chatTarget?: ChatExecutionTarget;
  parserContext: {
    userName: string;
    personaPrompt: string;
    modules: Awaited<ReturnType<typeof getModules>>;
    moduleLorebooks: ModuleProjections["lorebooks"];
  };
}): ScriptExecutionContext | undefined {
  const {
    char,
    modules,
    projections,
    authorNoteContent,
    chatTarget,
    parserContext,
  } = input;
  if (!char) return undefined;
  const activeChat = resolveActiveChatView(chatTarget);
  return {
    authorNoteContent,
    moduleCharacter: char.type !== "group" ? char : undefined,
    moduleChat: activeChat
      ? {
          modules: activeChat.modules,
          bindedPersona: activeChat.bindedPersona,
        }
      : undefined,
    preloadedModules: modules,
    moduleRegexScripts: projections.regexScripts,
    moduleAssets: projections.assets,
    parserContext,
  };
}

function resolveModuleCharacter(
  char: ParseMarkdownChar,
): Pick<CharacterFields, "modules"> | character | undefined {
  if (!char || char.type === "group" || !("utilityBot" in char)) {
    return undefined;
  }
  return char;
}

export async function ParseMarkdown(
  ...args: [
    data: string,
    charArg?: CharacterRuntimeFields | string | null,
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
  const moduleCharacter = resolveModuleCharacter(char);
  const activeChat = resolveActiveChatView(chatTarget);
  const [identity, modules, authorNoteContent] = await Promise.all([
    loadParserPersonaIdentity(chatTarget),
    getModules(moduleCharacter, undefined, activeChat),
    char ? loadParserAuthorNote(chatTarget) : Promise.resolve(undefined),
  ]);
  const projections = getModuleProjections(modules);
  const parserContext = {
    userName: identity.userName,
    personaPrompt: identity.personaPrompt,
    modules,
    moduleLorebooks: projections.lorebooks,
  };
  const scriptContext = buildParserScriptContext({
    char,
    modules,
    projections,
    authorNoteContent,
    chatTarget,
    parserContext,
  });

  return withParserContext(
    parserContext,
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
        scriptContext,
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
  const context = { userName, personaPrompt, modules, moduleLorebooks };
  return withParserContext(
    context,
    async () => {
      let parsed = await parseAdditionalAssets(data, {
        char,
        mode: "normal",
        chatId: -1,
        settings,
      });
      parsed = risuChatParser(parsed, {
        chara: char,
        chatTarget,
        db: settings,
        ...context,
      });
      parsed = await parseInlayAssets(parsed, settings);
      parsed = encodeStyle(parsed);
      return trimMarkdown(parsed, onboardingPurifyConfig, settings);
    },
  );
}