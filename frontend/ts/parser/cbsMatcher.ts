import { get } from "svelte/store";
import type { JsonObject, JsonValue } from "@risuai/protocol/json.ts";
import {
  parseJsonObject,
  parseJsonValue,
} from "@risuai/protocol/jsonValue.ts";
import { appVer } from "../core/appVersion";
import { isNodeServer, isTauri } from "src/ts/core/platform";
import { selectedCharID } from "../core/stores.svelte";
import { getModelInfo } from "../model/modellist";
import { pickHashRand } from "../util/util";
import {
  calcString,
  registerCBS,
  substituteCalcVars,
  type matcherArg,
  type RegisterCallback,
  type RegisterCallbackResult,
} from "../cbs";
import {
  currentCbsSettings,
  currentParserCharacter,
  currentParserModuleLorebooks,
  currentParserModules,
  currentParserPersonaPrompt,
  currentParserPreset,
  currentParserUserName,
  resolveActiveChatView,
} from "./parserState.svelte";
import { getChatVar, getGlobalChatVar, setChatVar } from "./chatVar.svelte";
import { risuEscape } from "./markdownRender";
import { risuChatParser } from "./risuChatParser";

let matcherInitialized = false;

const matcherMap = new Map<string, RegisterCallback>();

let cachedCharacterRef: ReturnType<typeof currentParserCharacter> = null;
let cachedCharacterList: NonNullable<ReturnType<typeof currentParserCharacter>>[] = [];
const EMPTY_CHARACTER_LIST: NonNullable<ReturnType<typeof currentParserCharacter>>[] = [];

function getCachedCharacters(): NonNullable<ReturnType<typeof currentParserCharacter>>[] {
  const char = currentParserCharacter();
  if (!char) return EMPTY_CHARACTER_LIST;
  if (char !== cachedCharacterRef) {
    cachedCharacterRef = char;
    cachedCharacterList = [char];
  }
  return cachedCharacterList;
}

function initMatcher(): void {
  if (matcherInitialized) return;
  registerCBS({
    registerFunction: (arg) => {
      const callback = arg.callback;
      if (callback === "doc_only") return;

      const names = [arg.name, ...arg.alias];
      for (const name of names) matcherMap.set(name, callback);
    },
    getSettings: () => currentCbsSettings(),
    getPresetSettings: () => currentParserPreset(),
    getCharacters: getCachedCharacters,
    getActiveChat: (target) => resolveActiveChatView(target),
    getUserName: () => currentParserUserName(),
    getPersonaPrompt: () => currentParserPersonaPrompt(),
    risuChatParser: risuChatParser,
    makeArray: makeArray,
    safeStructuredClone: safeStructuredClone,
    parseArray: parseArray,
    parseDict: parseDict,
    getChatVar: getChatVar,
    setChatVar: setChatVar,
    getGlobalChatVar: getGlobalChatVar,
    calcString: (str: string) => calcString(str),
    dateTimeFormat: dateTimeFormat,
    getModules: () => currentParserModules(),
    getModuleLorebooks: () => currentParserModuleLorebooks(),
    pickHashRand: pickHashRand,
    getSelectedCharID: () => get(selectedCharID),
    getModelInfo: getModelInfo,
    callInternalFunction: () => "",
    isTauri: isTauri,
    isNodeServer: isNodeServer,
    isMobile: false,
    appVer: appVer,
  });
  matcherInitialized = true;
}

/**
 * Resolves one `{{...}}` CBS expression through the registered callbacks.
 * 등록된 콜백을 통해 하나의 `{{...}}` CBS 식을 해결함.
 *
 * @param p1 - Raw expression content. 원본 식 내용.
 * @param matcherArg - Current matcher context. 현재 매처 컨텍스트.
 * @param vars - Parsed variables so far.지금까지 파싱된 변수.
 * @returns Replacement text/object, or `null` when unresolved. 치환 텍스트/객체이며 해결되지 않으면 `null`.
 */
const CBS_NAME_NORMALIZE_RE = /[\s_-]/g;

function matcher(
  p1: string,
  matcherArg: matcherArg,
  vars: { [key: string]: string } | null = null,
): RegisterCallbackResult {
  initMatcher();

  try {
    if (p1.startsWith("? ")) {
      const substring = p1.substring(2);
      return calcString(
        substituteCalcVars(substring, matcherArg.chatTarget),
      ).toString();
    }
    const colonIndex = p1.indexOf(":");
    let rawName: string;
    let args: string[];

    if (colonIndex === -1) {
      rawName = p1;
      args = [];
    } else if (p1[colonIndex + 1] === ":") {
      rawName = p1.slice(0, colonIndex);
      args = p1.slice(colonIndex + 2).split("::");
    } else {
      rawName = p1.slice(0, colonIndex);
      args = p1.slice(colonIndex + 1).split(":");
    }

    let callback = matcherMap.get(rawName);
    if (!callback) {
      const normalized = rawName
        .toLocaleLowerCase()
        .replace(CBS_NAME_NORMALIZE_RE, "");
      if (normalized !== rawName) {
        callback = matcherMap.get(normalized);
      }
    }
    if (callback) return callback(p1, matcherArg, args, vars);
  } catch {
    // Ignore malformed CBS expressions and treat them as unresolved.
  }

  return null;
}

const enMonthLongFormatter = new Intl.DateTimeFormat("en", { month: "long" });
const enMonthShortFormatter = new Intl.DateTimeFormat("en", { month: "short" });
const enWeekdayLongFormatter = new Intl.DateTimeFormat("en", {
  weekday: "long",
});
const enWeekdayShortFormatter = new Intl.DateTimeFormat("en", {
  weekday: "short",
});

/**
 * Formats a date according to a CBS date pattern string.
 * CBS 날짜 패턴 문자열에 따라 날짜를 서식함.
 *
 * @param main - Pattern string. 패턴 문자열.
 * @param time - Optional timestamp. 선택적 타임스탬프.
 * @returns Formatted date string. 서식된 날짜 문자열.
 */
const dateTimeFormat = (main: string, time = 0): string => {
  const date = time === 0 ? new Date() : new Date(time);
  if (!main) return "";

  let pattern = main;
  if (pattern.startsWith(":")) pattern = pattern.substring(1);

  if (pattern.length > 300) return "";

  return pattern
    .replace(/YYYY/g, () => date.getFullYear().toString())
    .replace(/YY/g, () => date.getFullYear().toString().substring(2))
    .replace(/MMMM/g, () => enMonthLongFormatter.format(date))
    .replace(/MMM/g, () => enMonthShortFormatter.format(date))
    .replace(/MM/g, () => (date.getMonth() + 1).toString().padStart(2, "0"))
    .replace(/DDDD/g, () =>
      Math.floor(
        (date.getTime() - new Date(date.getFullYear(), 0, 0).getTime()) /
          (1000 * 60 * 60 * 24),
      ).toString(),
    )
    .replace(/DD/g, () => date.getDate().toString().padStart(2, "0"))
    .replace(/dddd/g, () => enWeekdayLongFormatter.format(date))
    .replace(/ddd/g, () => enWeekdayShortFormatter.format(date))
    .replace(/HH/g, () => date.getHours().toString().padStart(2, "0"))
    .replace(/hh/g, () => (date.getHours() % 12 || 12).toString().padStart(2, "0"))
    .replace(/mm/g, () => date.getMinutes().toString().padStart(2, "0"))
    .replace(/ss/g, () => date.getSeconds().toString().padStart(2, "0"))
    .replace(/X/g, () => Math.floor(date.getTime() / 1000).toString())
    .replace(/x/g, () => date.getTime().toString())
    .replace(/A/g, () => (date.getHours() >= 12 ? "PM" : "AM"));
};

/**
 * Handles the deprecated `{#if ...#}` legacy block syntax.
 * 폐기된 `{#if ...#}` 레거시 블록 문법을 처리함.
 *
 * @param p1 - Raw block content. 원본 블록 내용.
 * @returns Processed content, or `null` when not a legacy block. 처리된 내용이며 레거시 블록이 아니면 `null`.
 */
export const legacyBlockMatcher = (p1: string): string | null => {
  const bn = p1.indexOf("\n");

  if (bn === -1) return null;

  const logic = p1.substring(0, bn);
  const content = p1.substring(bn + 1);
  const statement = logic.split(" ", 2);

  if (statement[0] === "if") {
    if (["", "0", "-1"].includes(statement[1])) return "";

    return content.trim();
  }

  return null;
};

export type blockMatch =
  | "ignore"
  | "parse"
  | "nothing"
  | "ifpure"
  | "pure"
  | "each"
  | "function"
  | "pure-display"
  | "normalize"
  | "escape"
  | "newif"
  | "newif-falsy";

export type BlockStartResult = {
  type: blockMatch;
  type2?: string;
  funcArg?: string[];
  mode?: string;
};

/**
 * Parses a `§`-separated or JSON list into JSON values.
 * `§` 구분 또는 JSON 목록을 JSON 값으로 파싱함.
 *
 * @param p1 - Raw list text. 원본 목록 텍스트.
 * @returns Parsed JSON values. 파싱된 JSON 값들.
 */
export function parseArray(p1: string): JsonValue[] {
  if (p1.trimStart().startsWith("[")) {
    try {
      const raw: unknown = JSON.parse(p1);
      const parsed = parseJsonValue(raw);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // Fall back to `§`-separated parsing for invalid JSON input.
    }
  }

  return p1.split("§");
}

/**
 * Parses a JSON object string, falling back to an empty object.
 * JSON 객체 문자열을 파싱하며 실패 시 빈 객체를 반환함.
 *
 * @param p1 - Raw object text. 원본 객체 텍스트.
 * @returns Parsed JSON object. 파싱된 JSON 객체.
 */
export function parseDict(p1: string): JsonObject {
  if (p1.trimStart().startsWith("{")) {
    try {
      const raw: unknown = JSON.parse(p1);
      return parseJsonObject(raw) ?? {};
    } catch {
      return {};
    }
  }

  return {};
}

/**
 * Serializes values back into a CBS array literal, escaping `::`.
 * 값을 CBS 배열 리터럴로 직렬화하며 `::`를 이스케이프함.
 *
 * @param p1 - Values to serialize. 직렬화할 값들.
 * @returns JSON string. JSON 문자열.
 */
export function makeArray(p1: JsonValue[]): string {
  return JSON.stringify(
    p1.map((f) => {
      if (typeof f === "string") return f.replace(/::/g, "\\u003A\\u003A");

      return f;
    }),
  );
}

/**
 * Checks whether a CBS state token is truthy.
 * CBS 상태 토큰이 참인지 확인함.
 *
 * @param s - State token. 상태 토큰.
 * @returns `true` for `true`/`1`. `true`/`1`이면 `true`.
 */
function isTruthyState(s: string): boolean {
  return s === "true" || s === "1";
}

type WhenMode = "normal" | "keep" | "legacy";

type WhenContext = {
  matcherArg: matcherArg;
  mode: WhenMode;
};

type WhenOperatorHandler = (
  statement: string[],
  condition: string,
  ctx: WhenContext,
) => void;

/**
 * Pushes a boolean result onto the statement stack.
 * 불리언 결과를 스택에 푸시함.
 *
 * @param statement - Statement stack. 스택.
 * @param value - Boolean result. 불리언 결과.
 */
function pushBool(statement: string[], value: boolean): void {
  statement.push(value ? "1" : "0");
}

const whenOperatorHandlers = new Map<string, WhenOperatorHandler>([
  [
    "not",
    (statement, condition) => pushBool(statement, !isTruthyState(condition)),
  ],
  [
    "keep",
    (statement, condition, ctx) => {
      ctx.mode = "keep";
      statement.push(condition);
    },
  ],
  [
    "legacy",
    (statement, condition, ctx) => {
      ctx.mode = "legacy";
      statement.push(condition);
    },
  ],
  [
    "and",
    (statement, condition) => {
      const condition2 = statement.pop() ?? "";
      pushBool(
        statement,
        isTruthyState(condition) && isTruthyState(condition2),
      );
    },
  ],
  [
    "or",
    (statement, condition) => {
      const condition2 = statement.pop() ?? "";
      pushBool(statement, isTruthyState(condition) || isTruthyState(condition2));
    },
  ],
  [
    "is",
    (statement, condition) => {
      const condition2 = statement.pop() ?? "";
      pushBool(statement, condition === condition2);
    },
  ],
  [
    "isnot",
    (statement, condition) => {
      const condition2 = statement.pop() ?? "";
      pushBool(statement, condition !== condition2);
    },
  ],
  [
    "var",
    (statement, condition, ctx) => {
      const variable = getChatVar(condition, ctx.matcherArg.chatTarget);
      pushBool(statement, isTruthyState(variable));
    },
  ],
  [
    "toggle",
    (statement, condition, ctx) => {
      const variable = getGlobalChatVar(
        "toggle_" + condition,
        ctx.matcherArg.chatTarget,
      );
      pushBool(statement, isTruthyState(variable));
    },
  ],
  [
    "vis",
    (statement, condition, ctx) => {
      //vis = variable is
      const variable = getChatVar(
        statement.pop() ?? "",
        ctx.matcherArg.chatTarget,
      );
      pushBool(statement, variable === condition);
    },
  ],
  [
    "visnot",
    (statement, condition, ctx) => {
      //visnot = variable is not
      const variable = getChatVar(
        statement.pop() ?? "",
        ctx.matcherArg.chatTarget,
      );
      pushBool(statement, variable !== condition);
    },
  ],
  [
    "tis",
    (statement, condition, ctx) => {
      //tis = toggle is
      const variable = getGlobalChatVar(
        "toggle_" + (statement.pop() ?? ""),
        ctx.matcherArg.chatTarget,
      );
      pushBool(statement, variable === condition);
    },
  ],
  [
    "tisnot",
    (statement, condition, ctx) => {
      //tisnot = toggle is not
      const variable = getGlobalChatVar(
        "toggle_" + (statement.pop() ?? ""),
        ctx.matcherArg.chatTarget,
      );
      pushBool(statement, variable !== condition);
    },
  ],
  [
    ">",
    (statement, condition) => {
      const condition2 = statement.pop() ?? "";
      pushBool(statement, Number.parseFloat(condition2) > Number.parseFloat(condition));
    },
  ],
  [
    "<",
    (statement, condition) => {
      const condition2 = statement.pop() ?? "";
      pushBool(statement, Number.parseFloat(condition2) < Number.parseFloat(condition));
    },
  ],
  [
    ">=",
    (statement, condition) => {
      const condition2 = statement.pop() ?? "";
      pushBool(statement, Number.parseFloat(condition2) >= Number.parseFloat(condition));
    },
  ],
  [
    "<=",
    (statement, condition) => {
      const condition2 = statement.pop() ?? "";
      pushBool(statement, Number.parseFloat(condition2) <= Number.parseFloat(condition));
    },
  ],
]);

/**
 * Reduces a `#when::` operator stack to its final truthiness.
 * `#when::` 연산자 스택을 최종 참/거짓으로 환원함.
 *
 * @param statement - Operator statement stack. 연산자 스택.
 * @param ctx - When evaluation context. 평가 컨텍스트.
 * @returns Final truthiness. 최종 참 여부.
 */
function evaluateWhenOperators(
  statement: string[],
  ctx: WhenContext,
): boolean {
  while (statement.length > 1) {
    const condition = statement.pop() ?? "";
    const operator = statement.pop();
    const handler =
      operator === undefined ? undefined : whenOperatorHandlers.get(operator);
    if (handler) handler(statement, condition, ctx);
    else pushBool(statement, isTruthyState(condition));
  }

  return isTruthyState(statement[0]);
}

/**
 * Maps the final truthiness and mode to a `#when::` block result.
 * 최종 참 여부와 모드를 `#when::` 블록 결과로 매핑함.
 *
 * @param truthy - Final truthiness. 최종 참 여부.
 * @param mode - Resolved mode. 확정된 모드.
 * @returns Block start result. 블록 시작 결과.
 */
function finalizeWhenResult(truthy: boolean, mode: WhenMode): BlockStartResult {
  if (truthy) {
    if (mode === "keep") return { type: "newif", type2: "keep" };
    if (mode === "legacy") return { type: "parse" };
    return { type: "newif" };
  }

  if (mode === "keep") return { type: "newif-falsy", type2: "keep" };
  if (mode === "legacy") return { type: "ignore" };
  return { type: "newif-falsy" };
}

/**
 * Parses a `#when::` expression block.
 * `#when::` 식 블록을 파싱함.
 *
 * @param p1 - Raw block text. 원본 블록 텍스트.
 * @param matcherArg - Current matcher context. 현재 매처 컨텍스트.
 * @returns Block start result. 블록 시작 결과.
 */
function parseWhenExpression(
  p1: string,
  matcherArg: matcherArg,
): BlockStartResult {
  const statement = p1.split("::").slice(1);
  if (statement.length === 1) {
    return { type: isTruthyState(statement[0]) ? "newif" : "newif-falsy" };
  }

  const ctx: WhenContext = { matcherArg, mode: "normal" };
  const truthy = evaluateWhenOperators(statement, ctx);
  return finalizeWhenResult(truthy, ctx.mode);
}

/**
 * Parses a `#when` block into a new-if result.
 * `#when` 블록을 new-if 결과로 파싱함.
 *
 * @param p1 - Raw block text. 원본 블록 텍스트.
 * @param matcherArg - Current matcher context. 현재 매처 컨텍스트.
 * @returns Block start result. 블록 시작 결과.
 */
function parseWhenBlock(p1: string, matcherArg: matcherArg): BlockStartResult {
  if (p1.startsWith("#when ")) {
    const statement = p1.split(" ", 2);
    return {
      type: isTruthyState(statement[1]) ? "newif" : "newif-falsy",
    };
  }
  if (p1.startsWith("#when::")) {
    return parseWhenExpression(p1, matcherArg);
  }

  return { type: "newif-falsy" };
}

/**
 * Parses an `#if`/`#if_pure` block.
 * `#if`/`#if_pure` 블록을 파싱함.
 *
 * @param p1 - Raw block text. 원본 블록 텍스트.
 * @returns Block start result. 블록 시작 결과.
 */
function parseIfBlock(p1: string): BlockStartResult {
  const statement = p1.split(" ", 2);
  const state = statement[1];
  if (isTruthyState(state)) {
    return {
      type: p1.startsWith("#if_pure") ? "ifpure" : "parse",
    };
  }

  return { type: "ignore" };
}

/**
 * Parses an `#each` block into its loop variable and mode.
 * `#each` 블록을 루프 변수와 모드로 파싱함.
 *
 * @param p1 - Raw block text. 원본 블록 텍스트.
 * @returns Block start result. 블록 시작 결과.
 */
function parseEachBlock(p1: string): BlockStartResult {
  let t2 = p1.substring(5).trim();
  let mode: string | undefined;
  if (t2.startsWith("::keep ")) {
    mode = "keep";
    t2 = t2.substring(7).trim();
  }
  if (t2.startsWith("as ")) t2 = t2.substring(3).trim();

  return { type: "each", type2: t2, mode };
}

/**
 * Classifies a `{{#...}}` block statement into a block match result.
 * `{{#...}}` 블록 문을 블록 매칭 결과로 분류함.
 *
 * @param p1 - Raw block statement. 원본 블록 문.
 * @param matcherArg - Current matcher context. 현재 매처 컨텍스트.
 * @returns Block start result. 블록 시작 결과.
 */
export function blockStartMatcher(
  p1: string,
  matcherArg: matcherArg,
): BlockStartResult {
  if (p1.startsWith("#if") || p1.startsWith("#if_pure ")) {
    return parseIfBlock(p1);
  }

  if (p1.startsWith("#when")) {
    return parseWhenBlock(p1, matcherArg);
  }

  if (p1 === "#pure") return { type: "pure" };

  if (p1 === "#pure_display" || p1 === "#puredisplay") {
    return { type: "pure-display" };
  }

  if (p1 === "#code") return { type: "normalize" };

  const simple = parseSimpleBlock(p1);
  if (simple) return simple;

  return { type: "nothing" };
}

/**
 * Parses the escape/each/function block prefixes.
 * escape/each/function 블록 접두사를 파싱함.
 *
 * @param p1 - Raw block statement. 원본 블록 문.
 * @returns Block result, or `null` when the prefix is absent. 블록 결과이며 접두사가 없으면 `null`.
 */
function parseSimpleBlock(p1: string): BlockStartResult | null {
  if (p1.startsWith("#escape")) {
    const t2 = p1.substring(7).trim();
    const mode = t2 === "::keep" ? "keep" : undefined;
    return { type: "escape", mode };
  }
  if (p1.startsWith("#each")) {
    return parseEachBlock(p1);
  }
  if (p1.startsWith("#func")) {
    const statement = p1.split(" ");
    if (statement.length > 1) {
      return { type: "function", funcArg: statement.slice(1) };
    }
  }

  return null;
}

function trimLines(p1: string) {
  return p1
    .split("\n")
    .map((v) => {
      return v.trimStart();
    })
    .join("\n")
    .trim();
}

const NORMALIZE_ESCAPES: Record<string, string> = {
  n: "\n",
  r: "\r",
  t: "\t",
  b: "\b",
  f: "\f",
  v: "\v",
  a: "a",
  x: "\x00",
};

/**
 * Unescapes and collapses whitespace inside a normalized block.
 * 정규화된 블록 내부의 이스케이프를 풀고 공백을 정리함.
 *
 * @param content - Trimmed block content. 잘라낸 블록 내용.
 * @returns Normalized text. 정규화된 텍스트.
 */
function normalizeBlockContent(content: string): string {
  return content
    .trim()
    .replaceAll("\n", "")
    .replaceAll("\t", "")
    .replaceAll(/\\u([0-9A-Fa-f]{4})/g, (match: string, hex: string) => {
      return String.fromCharCode(Number.parseInt(hex, 16));
    })
    .replaceAll(/\\(.)/g, (match: string, escaped: string) => {
      return NORMALIZE_ESCAPES[escaped] ?? escaped;
    });
}

/**
 * Finishes a multi-line new-if block by splicing around `{{:else}}`.
 * `{{:else}}` 주변을 잘라내어 여러 행 new-if 블록을 마무리함.
 *
 * @param lines - Block lines. 블록 행들.
 * @param isTruthyBlock - Whether the block is a truthy new-if. 참 new-if이면 `true`.
 * @param type2 - Optional keep mode. 선택적 keep 모드.
 * @returns Joined remaining lines. 남은 행들을 조인한 텍스트.
 */
function trimEdgeBlankLines(
  lines: string[],
  type2: string | undefined,
): string {
  if (type2 !== "keep") {
    while (lines.length > 0 && lines[0].trim() === "") lines.shift();

    while (lines.length > 0 && lines[lines.length - 1].trim() === "") {
      lines.pop();
    }
  }

  return lines.join("\n");
}

function spliceNewIfLines(
  lines: string[],
  isTruthyBlock: boolean,
  type2: string | undefined,
): string {
  const elseLine = lines.findIndex((v) => {
    return v.trim() === "{{:else}}";
  });

  if (elseLine !== -1) {
    //else line and everything after it is removed
    if (isTruthyBlock) lines.splice(elseLine);
    else lines.splice(0, elseLine + 1); //everything before else line is removed
  } else if (!isTruthyBlock) {
    return "";
  }

  return trimEdgeBlankLines(lines, type2);
}

/**
 * Processes a new-if block body including its `{{:else}}` handling.
 * new-if 블록 본문과 `{{:else}}` 처리를 함께 수행함.
 *
 * @param p1 - Raw block body. 원본 블록 본문.
 * @param type - Block start result. 블록 시작 결과.
 * @returns Processed content. 처리된 내용.
 */
function finishNewIf(p1: string, type: BlockStartResult): string {
  const isTruthyBlock = type.type === "newif";
  const elseIndex = p1.indexOf("{{:else}}");
  if (!isTruthyBlock && elseIndex === -1) {
    return "";
  }

  if (!p1.includes("\n")) {
    if (elseIndex !== -1) {
      return isTruthyBlock
        ? p1.substring(0, elseIndex)
        : p1.substring(elseIndex + 9);
    }

    return isTruthyBlock ? p1 : "";
  }

  return spliceNewIfLines(p1.split("\n"), isTruthyBlock, type.type2);
}

/**
 * Processes the content of a closed block according to its type.
 * 닫힌 블록의 내용을 유형에 따라 처리함.
 *
 * @param p1 - Raw block body. 원본 블록 본문.
 * @param type - Block start result. 블록 시작 결과.
 * @returns Processed content. 처리된 내용.
 */
function finishClosedBlock(
  p1: string,
  type: BlockStartResult,
): string {
  switch (type.type) {
    case "newif":
    case "newif-falsy": {
      return finishNewIf(p1, type);
    }
    case "normalize": {
      return normalizeBlockContent(p1.trim());
    }
    case "escape": {
      return risuEscape(type.mode === "keep" ? p1 : p1.trim());
    }
    default: {
      return "";
    }
  }
}

/**
 * Processes the content of a closed block according to its type.
 * 닫힌 블록의 내용을 유형에 따라 처리함.
 *
 * @param p1 - Raw block body. 원본 블록 본문.
 * @param type - Block start result. 블록 시작 결과.
 * @returns Processed content. 처리된 내용.
 */
export function blockEndMatcher(p1: string, type: BlockStartResult): string {
  if (type.type === "ifpure") return p1;
  if (
    type.type === "pure" ||
    type.type === "pure-display" ||
    type.type === "function"
  ) {
    return p1.trim();
  }
  if (type.type === "parse" || type.type === "each") {
    if (type.type === "each" && type.mode === "keep") return p1;

    return trimLines(p1.trim());
  }

  return finishClosedBlock(p1, type);
}

export { matcher };