import { calcString } from "../calc";
import { substituteCalcVarsWithReader } from "../calcVars";
import { getDefaultCbsRegistry } from "../register";
import type { CbsRegistry } from "../registry";
import type {
  matcherArg,
  RegisterCallback,
  RegisterCallbackResult,
} from "../types";
import {
  dateTimeFormat,
  makeArray,
  parseArray,
  parseDict,
  pickHashRand,
  risuEscape,
  safeStructuredClone,
} from "../utils";
import type { CbsRuntimeHost } from "./host";

const CBS_NAME_NORMALIZE_RE = /[\s_-]/g;
const EMPTY_ARGS: string[] = [];

export type CbsMatcherRuntime = {
  match: (
    p1: string,
    matcherArg: matcherArg,
    vars?: { [key: string]: string } | null,
  ) => RegisterCallbackResult;
};

function populateMatcherMap(
  host: CbsRuntimeHost,
  parseNested: (text: string, arg: matcherArg) => string,
  registry: CbsRegistry,
  matcherMap: Map<string, RegisterCallback>,
): void {
  registry.registerAll({
    registerFunction: (arg) => {
      const callback = arg.callback;
      if (callback === "doc_only") return;
      const names = [arg.name, ...arg.alias];
      for (const name of names) matcherMap.set(name, callback);
    },
    getSettings: () => host.getSettings(),
    getPresetSettings: () => host.getPresetSettings(),
    getCharacters: () => host.getCharacters(),
    getActiveChat: (target) => host.getActiveChat(target),
    getUserName: (target) => host.getUserName(target),
    getPersonaPrompt: (target) => host.getPersonaPrompt(target),
    risuChatParser: parseNested,
    makeArray,
    safeStructuredClone,
    parseArray,
    parseDict,
    getChatVar: (key, target) => host.getChatVar(key, target),
    setChatVar: (key, value, target) => host.setChatVar(key, value, target),
    getGlobalChatVar: (key, target) => host.getGlobalChatVar(key, target),
    calcString: (str: string) => calcString(str),
    dateTimeFormat,
    getModules: (character) => host.getModules(character),
    getModuleLorebooks: (character, overrideIds, chat) =>
      host.getModuleLorebooks(character, overrideIds, chat),
    pickHashRand,
    getSelectedCharID: () => host.getSelectedCharID(),
    getModelInfo: (model) => host.getModelInfo(model),
    callInternalFunction: (args) => host.callInternalFunction(args),
    getTriggerId: () => host.getTriggerId(),
    getScreenWidth: () => host.getScreenWidth(),
    getScreenHeight: () => host.getScreenHeight(),
    getBrowserLanguage: () => host.getBrowserLanguage(),
    isTauri: host.isTauri,
    isNodeServer: host.isNodeServer,
    isMobile: host.isMobile,
    appVer: host.appVer,
  });
}

function splitMatcherInvocation(p1: string): { rawName: string; args: string[] } {
  const colonIndex = p1.indexOf(":");
  if (colonIndex === -1) return { rawName: p1, args: EMPTY_ARGS };
  if (p1.charCodeAt(colonIndex + 1) === 58 /* ':' */) {
    return {
      rawName: p1.slice(0, colonIndex),
      args: p1.slice(colonIndex + 2).split("::"),
    };
  }
  return {
    rawName: p1.slice(0, colonIndex),
    args: p1.slice(colonIndex + 1).split(":"),
  };
}

type MatcherState = {
  host: CbsRuntimeHost;
  matcherMap: Map<string, RegisterCallback>;
};

function evaluateMatcherTag(
  state: MatcherState,
  p1: string,
  matcherArg: matcherArg,
  vars: { [key: string]: string } | null,
): RegisterCallbackResult {
  try {
    if (p1.charCodeAt(0) === 63 /* '?' */ && p1.charCodeAt(1) === 32 /* ' ' */) {
      return calcString(
        substituteCalcVarsWithReader(p1.substring(2), {
          getChatVar: (name) =>
            state.host.getChatVar(name, matcherArg.chatTarget),
          getGlobalChatVar: (name) =>
            state.host.getGlobalChatVar(name, matcherArg.chatTarget),
        }),
      ).toString();
    }
    const { rawName, args } = splitMatcherInvocation(p1);
    let callback = state.matcherMap.get(rawName);
    if (!callback) {
      const normalized = rawName.toLowerCase().replace(CBS_NAME_NORMALIZE_RE, "");
      if (normalized !== rawName) callback = state.matcherMap.get(normalized);
    }
    if (callback) return callback(p1, matcherArg, args, vars);
  } catch {
    // Ignore malformed CBS expressions and treat them as unresolved.
  }
  return null;
}

/**
 * Creates a host-bound CBS matcher instance backed by the provided registry.
 * 제공된 레지스트리를 사용하는 호스트 결합형 CBS 매처 인스턴스를 생성함.
 *
 * @param host - Active CBS runtime host. 활성 CBS 런타임 호스트.
 * @param parseNested - Nested CBS parser callback. 중첩 CBS 파서 콜백.
 * @param registry - Optional CBS function registry; defaults to built-in registry. 선택적 CBS 함수 레지스트리(기본값은 내장 레지스트리).
 * @returns Matcher runtime instance. 매처 런타임 인스턴스.
 */
export function createCbsMatcher(
  host: CbsRuntimeHost,
  parseNested: (text: string, arg: matcherArg) => string,
  registry: CbsRegistry = getDefaultCbsRegistry(),
): CbsMatcherRuntime {
  const matcherMap = new Map<string, RegisterCallback>();
  populateMatcherMap(host, parseNested, registry, matcherMap);
  const state: MatcherState = { host, matcherMap };
  return {
    match: (p1, matcherArg, vars = null) =>
      evaluateMatcherTag(state, p1, matcherArg, vars),
  };
}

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
 * Checks whether a block type suspends inner CBS evaluation (pure mode).
 * 블록 유형이 내부 CBS 평가를 중단하는 순수 모드인지 확인함.
 *
 * @param type - Block match type. 블록 매칭 유형.
 * @returns `true` when the block runs in pure mode. 순수 모드 블록이면 `true`.
 */
export function isPureBlockType(type: blockMatch): boolean {
  return (
    type === "ignore" ||
    type === "pure" ||
    type === "each" ||
    type === "function" ||
    type === "pure-display" ||
    type === "escape"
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
  host: CbsRuntimeHost;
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
      const variable = ctx.host.getChatVar(condition, ctx.matcherArg.chatTarget);
      pushBool(statement, isTruthyState(variable));
    },
  ],
  [
    "toggle",
    (statement, condition, ctx) => {
      const variable = ctx.host.getGlobalChatVar(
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
      const variable = ctx.host.getChatVar(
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
      const variable = ctx.host.getChatVar(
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
      const variable = ctx.host.getGlobalChatVar(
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
      const variable = ctx.host.getGlobalChatVar(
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

export const BLOCK_NEWIF: BlockStartResult = { type: "newif" };
export const BLOCK_NEWIF_FALSY: BlockStartResult = { type: "newif-falsy" };
const BLOCK_NEWIF_KEEP: BlockStartResult = { type: "newif", type2: "keep" };
const BLOCK_NEWIF_KEEP_FALSY: BlockStartResult = {
  type: "newif-falsy",
  type2: "keep",
};
const BLOCK_PARSE: BlockStartResult = { type: "parse" };
const BLOCK_IGNORE: BlockStartResult = { type: "ignore" };
const BLOCK_NOTHING: BlockStartResult = { type: "nothing" };
const BLOCK_PURE: BlockStartResult = { type: "pure" };
const BLOCK_PURE_DISPLAY: BlockStartResult = { type: "pure-display" };
const BLOCK_NORMALIZE: BlockStartResult = { type: "normalize" };
const BLOCK_IFPURE: BlockStartResult = { type: "ifpure" };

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
    if (mode === "keep") return BLOCK_NEWIF_KEEP;
    if (mode === "legacy") return BLOCK_PARSE;
    return BLOCK_NEWIF;
  }

  if (mode === "keep") return BLOCK_NEWIF_KEEP_FALSY;
  if (mode === "legacy") return BLOCK_IGNORE;
  return BLOCK_NEWIF_FALSY;
}

/**
 * Evaluates a 2-token `#when::op::cond` expression without allocating arrays.
 * 2토큰 `#when::op::cond` 식을 배열 할당 없이 평가함.
 *
 * @param op - Operator token. 연산자 토큰.
 * @param cond - Condition token. 조건 토큰.
 * @param matcherArg - Current matcher context. 현재 매처 컨텍스트.
 * @returns Block result when handled, or `null` to fall back. 처리되면 블록 결과, 폴백이 필요하면 `null`.
 */
function parseWhenTwoPart(
  op: string,
  cond: string,
  matcherArg: matcherArg,
  host: CbsRuntimeHost,
): BlockStartResult | null {
  if (op === "not") {
    return isTruthyState(cond) ? BLOCK_NEWIF_FALSY : BLOCK_NEWIF;
  }
  if (op === "var") {
    return isTruthyState(host.getChatVar(cond, matcherArg.chatTarget))
      ? BLOCK_NEWIF
      : BLOCK_NEWIF_FALSY;
  }
  if (op === "toggle") {
    return isTruthyState(
      host.getGlobalChatVar("toggle_" + cond, matcherArg.chatTarget),
    )
      ? BLOCK_NEWIF
      : BLOCK_NEWIF_FALSY;
  }
  return null;
}

/**
 * Evaluates a 3-token `#when::lhs::op::rhs` expression without allocating arrays.
 * 3토큰 `#when::lhs::op::rhs` 식을 배열 할당 없이 평가함.
 *
 * @param p1 - Full `#when::...` string. 전체 `#when::...` 문자열.
 * @param firstSep - Offset of first `::` after `#when::`. `#when::` 뒤 첫 `::` 오프셋.
 * @param secondSep - Offset of second `::`. 두 번째 `::` 오프셋.
 * @returns Block result when handled, or `null` to fall back. 처리되면 블록 결과, 폴백이 필요하면 `null`.
 */
function parseWhenThreePart(
  p1: string,
  firstSep: number,
  secondSep: number,
): BlockStartResult | null {
  const op = p1.slice(firstSep + 2, secondSep);
  if (op === "is") {
    return p1.slice(7, firstSep) === p1.slice(secondSep + 2)
      ? BLOCK_NEWIF
      : BLOCK_NEWIF_FALSY;
  }
  if (op === "isnot") {
    return p1.slice(7, firstSep) !== p1.slice(secondSep + 2)
      ? BLOCK_NEWIF
      : BLOCK_NEWIF_FALSY;
  }
  return null;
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
  host: CbsRuntimeHost,
): BlockStartResult {
  const firstSep = p1.indexOf("::", 7);
  if (firstSep === -1) {
    return isTruthyState(p1.slice(7)) ? BLOCK_NEWIF : BLOCK_NEWIF_FALSY;
  }

  const secondSep = p1.indexOf("::", firstSep + 2);
  if (secondSep === -1) {
    const fast = parseWhenTwoPart(
      p1.slice(7, firstSep),
      p1.slice(firstSep + 2),
      matcherArg,
      host,
    );
    if (fast !== null) return fast;
  } else if (p1.indexOf("::", secondSep + 2) === -1) {
    const fast = parseWhenThreePart(p1, firstSep, secondSep);
    if (fast !== null) return fast;
  }

  const statement = p1.slice(7).split("::");
  const ctx: WhenContext = { host, matcherArg, mode: "normal" };
  const truthy = evaluateWhenOperators(statement, ctx);
  return finalizeWhenResult(truthy, ctx.mode);
}

/**
 * Parses a `#when` block into a new-if result.
 * `#when` 블록을 new-if 결과로 파싱함.
 *
 * @param p1 - Raw block text. 원본 블록 텍스트.
 * @param matcherArg - Current matcher context. 현재 매처 컨텍스트.
 * @param host - Active CBS runtime host. 활성 CBS 런타임 호스트.
 * @returns Block start result. 블록 시작 결과.
 */
function parseWhenBlock(
  p1: string,
  matcherArg: matcherArg,
  host: CbsRuntimeHost,
): BlockStartResult {
  if (p1.startsWith("#when::")) {
    return parseWhenExpression(p1, matcherArg, host);
  }
  if (p1.startsWith("#when ")) {
    const spaceIdx = p1.indexOf(" ", 6);
    const token = spaceIdx === -1 ? p1.slice(6) : p1.slice(6, spaceIdx);
    return isTruthyState(token) ? BLOCK_NEWIF : BLOCK_NEWIF_FALSY;
  }

  return BLOCK_NEWIF_FALSY;
}

/**
 * Parses an `#if`/`#if_pure` block.
 * `#if`/`#if_pure` 블록을 파싱함.
 *
 * @param p1 - Raw block text. 원본 블록 텍스트.
 * @returns Block start result. 블록 시작 결과.
 */
function parseIfBlock(p1: string): BlockStartResult {
  const firstSpace = p1.indexOf(" ");
  if (firstSpace === -1) return BLOCK_IGNORE;
  const secondSpace = p1.indexOf(" ", firstSpace + 1);
  const state =
    secondSpace === -1
      ? p1.slice(firstSpace + 1)
      : p1.slice(firstSpace + 1, secondSpace);
  if (isTruthyState(state)) {
    return p1.startsWith("#if_pure") ? BLOCK_IFPURE : BLOCK_PARSE;
  }

  return BLOCK_IGNORE;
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
  host: CbsRuntimeHost,
): BlockStartResult {
  if (p1.startsWith("#when")) {
    return parseWhenBlock(p1, matcherArg, host);
  }

  if (p1.startsWith("#if") || p1.startsWith("#if_pure ")) {
    return parseIfBlock(p1);
  }

  if (p1 === "#pure") return BLOCK_PURE;

  if (p1 === "#pure_display" || p1 === "#puredisplay") {
    return BLOCK_PURE_DISPLAY;
  }

  if (p1 === "#code") return BLOCK_NORMALIZE;

  const simple = parseSimpleBlock(p1);
  if (simple) return simple;

  return BLOCK_NOTHING;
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

function trimLines(p1: string): string {
  if (!p1.includes("\n")) return p1.trim();
  return p1
    .split("\n")
    .map((v) => v.trimStart())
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
 * Checks whether `text[start..end)` consists solely of whitespace characters.
 * `text[start..end)` 구간이 공백 문자로만 이루어져 있는지 확인함.
 *
 * @param text - Source text. 원본 문자열.
 * @param start - Inclusive start offset. 포함 시작 오프셋.
 * @param end - Exclusive end offset. 미포함 끝 오프셋.
 * @returns `true` if the slice is blank. 공백뿐이면 `true`.
 */
function isSliceBlank(text: string, start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    const c = text.charCodeAt(i);
    if (c > 32) return false;
    if (c !== 32 && c !== 9 && c !== 13 && c !== 10 && c !== 12 && c !== 11) {
      return false;
    }
  }
  return true;
}

/**
 * Finds the line boundaries `[lineStart, lineEnd]` of the first line whose
 * trimmed content equals `{{:else}}`, or `null` when absent.
 * 공백 제거 후 내용이 `{{:else}}`와 정확히 일치하는 첫 줄의 경계
 * `[lineStart, lineEnd]`를 찾으며, 없으면 `null`을 반환함.
 *
 * @param text - Multi-line block body. 여러 줄 블록 본문.
 * @param firstHit - Initial `indexOf("{{:else}}")` offset. 첫 `{{:else}}` 오프셋.
 * @returns Tuple `[lineStart, lineEnd]` or `null`. `[줄 시작, 줄 끝]` 튜플 또는 `null`.
 */
function findElseLineBounds(
  text: string,
  firstHit: number,
): [number, number] | null {
  let pos = firstHit;
  while (pos !== -1) {
    const prevNl = text.lastIndexOf("\n", pos);
    const lineStart = prevNl === -1 ? 0 : prevNl + 1;
    const nextNl = text.indexOf("\n", pos + 9);
    const lineEnd = nextNl === -1 ? text.length : nextNl;
    if (isSliceBlank(text, lineStart, pos) && isSliceBlank(text, pos + 9, lineEnd)) {
      return [lineStart, lineEnd];
    }
    pos = text.indexOf("{{:else}}", pos + 9);
  }
  return null;
}

/**
 * Advances `start` past any leading blank lines within `text[start..end)`.
 * `text[start..end)` 범위에서 앞쪽의 빈 줄을 건너뛴 시작 오프셋을 반환함.
 *
 * @param text - Source text. 원본 문자열.
 * @param start - Inclusive start offset. 포함 시작 오프셋.
 * @param end - Exclusive end offset. 미포함 끝 오프셋.
 * @returns First non-blank line start offset. 첫 비어 있지 않은 줄의 시작 오프셋.
 */
function skipLeadingBlankLines(
  text: string,
  start: number,
  end: number,
): number {
  let s = start;
  while (s < end) {
    const nl = text.indexOf("\n", s);
    const lineEnd = nl === -1 || nl > end ? end : nl;
    if (!isSliceBlank(text, s, lineEnd)) break;
    s = lineEnd + 1;
  }
  return s;
}

/**
 * Rewinds `end` past any trailing blank lines within `text[start..end)`.
 * `text[start..end)` 범위에서 뒤쪽의 빈 줄을 건너뛴 끝 오프셋을 반환함.
 *
 * @param text - Source text. 원본 문자열.
 * @param start - Inclusive start offset. 포함 시작 오프셋.
 * @param end - Exclusive end offset. 미포함 끝 오프셋.
 * @returns End offset of the last non-blank line. 마지막 비어 있지 않은 줄의 끝 오프셋.
 */
function skipTrailingBlankLines(
  text: string,
  start: number,
  end: number,
): number {
  let e = end;
  while (e > start) {
    const prevNl = text.lastIndexOf("\n", e - 1);
    const lineStart = prevNl < start ? start : prevNl + 1;
    if (!isSliceBlank(text, lineStart, e)) break;
    e = prevNl < start ? start : prevNl;
  }
  return e;
}

/**
 * Trims leading and trailing blank lines from `text[start..end)` without
 * splitting the string into a line array.
 * 문자열을 줄 배열로 분할하지 않고 `text[start..end)`의 앞뒤 빈 줄을 제거함.
 *
 * @param text - Source text. 원본 문자열.
 * @param start - Inclusive start offset. 포함 시작 오프셋.
 * @param end - Exclusive end offset. 미포함 끝 오프셋.
 * @param keep - When `true`, preserves edge blank lines. `true`이면 앞뒤 빈 줄을 유지함.
 * @returns Sliced result. 잘라낸 결과 문자열.
 */
function sliceTrimEdgeBlankLines(
  text: string,
  start: number,
  end: number,
  keep: boolean,
): string {
  if (start >= end) return "";
  if (keep) return text.slice(start, end);

  const s = skipLeadingBlankLines(text, start, end);
  if (s >= end) return "";
  const e = skipTrailingBlankLines(text, s, end);
  return s >= e ? "" : text.slice(s, e);
}

/**
 * Finishes a multi-line new-if block by slicing around the `{{:else}}` line.
 * `{{:else}}` 줄을 기준으로 잘라내어 여러 줄 new-if 블록을 마무리함.
 *
 * @param p1 - Multi-line block body. 여러 줄 블록 본문.
 * @param elseIndex - First `indexOf("{{:else}}")` offset. 첫 `{{:else}}` 오프셋.
 * @param isTruthyBlock - Whether the block is truthy. 참 블록 여부.
 * @param keep - Whether to preserve edge blank lines. 앞뒤 빈 줄 유지 여부.
 * @returns Processed block body. 처리된 블록 본문.
 */
function finishMultiLineNewIf(
  p1: string,
  elseIndex: number,
  isTruthyBlock: boolean,
  keep: boolean,
): string {
  if (elseIndex === -1) {
    return sliceTrimEdgeBlankLines(p1, 0, p1.length, keep);
  }
  const bounds = findElseLineBounds(p1, elseIndex);
  if (bounds === null) {
    return isTruthyBlock ? sliceTrimEdgeBlankLines(p1, 0, p1.length, keep) : "";
  }
  if (isTruthyBlock) {
    return sliceTrimEdgeBlankLines(p1, 0, bounds[0] > 0 ? bounds[0] - 1 : 0, keep);
  }
  const start = bounds[1] < p1.length ? bounds[1] + 1 : p1.length;
  return sliceTrimEdgeBlankLines(p1, start, p1.length, keep);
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
    if (elseIndex === -1) return isTruthyBlock ? p1 : "";
    return isTruthyBlock
      ? p1.substring(0, elseIndex)
      : p1.substring(elseIndex + 9);
  }

  return finishMultiLineNewIf(p1, elseIndex, isTruthyBlock, type.type2 === "keep");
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