import type { JsonValue } from "../json";
import { calcString } from "../calc";
import { substituteCalcVarsWithReader } from "../calcVars";
import type { matcherArg } from "../types";
import { makeArray } from "../utils";
import { resolveCbsCharacterName, type CbsRuntimeHost } from "./host";
import { evalCalcIr } from "./cbsCalcIr";
import {
  compileCbsTemplate,
  OP_GET_TEMPVAR,
  OP_GET_TEMPVAR_DYN,
  type CompiledProgram,
  type EachMeta,
  type IrNode,
  type WhenMeta,
} from "./cbsCompiler";
import {
  evalFastMatcher,
  parseEachArrayCached,
  renderEachTemplate,
} from "./cbsFastPath";
import { blockStartMatcher, type CbsMatcherRuntime } from "./cbsMatcher";

type SlotOnlyCachedEntry = {
  singleProgram: CompiledProgram | null;
  singleFallback: string | null;
  multiEntries: readonly JsonValue[] | null;
};

const SMALL_INT_LIMIT = 4096;
const SMALL_INT_STRINGS: readonly string[] = Array.from(
  { length: SMALL_INT_LIMIT },
  (_, i) => i.toString(),
);

/**
 * Converts a finite or non-finite number to its CBS string form, reusing
 * pre-allocated strings for small non-negative integers (`0..1023`).
 * 숫자를 CBS 문자열로 변환하며, 작은 비음수 정수(`0..1023`)는 사전 할당된
 * 문자열을 재사용함.
 *
 * @param n - Numeric value. 숫자 값.
 * @returns String representation. 문자열 표현.
 */
export function numToCbsString(n: number): string {
  if (n >= 0 && n < SMALL_INT_LIMIT && (n | 0) === n) {
    return SMALL_INT_STRINGS[n];
  }
  return n.toString();
}

export type CbsVmContext = {
  host: CbsRuntimeHost;
  matcherRuntime: CbsMatcherRuntime;
  tempVar: { [key: string]: string };
  numTempVar: { [key: string]: number | undefined };
  dirtyNumKeys: string[];
  hasDirtyNumTempVar: boolean;
  matcherObj: matcherArg;
  compiledBlocks: Map<string, CompiledProgram | null>;
  slotOnlyArrayCache: Map<string, SlotOnlyCachedEntry>;
  slots: { [key: string]: string };
  numSlots: { [key: string]: number | undefined };
  fallbackParse: (text: string) => string;
};

/**
 * Records a numeric value in `ctx.numTempVar`, tracking newly dirtied keys
 * in `ctx.dirtyNumKeys` so flushing never allocates `for..in` enum caches.
 * `ctx.numTempVar`에 숫자 값을 기록하며, 플러시 시 `for..in` 열거 캐시를
 * 할당하지 않도록 새로 변경된 키를 `ctx.dirtyNumKeys`에 추적함.
 *
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @param key - Temporary variable name. 임시 변수 이름.
 * @param value - Numeric value. 숫자 값.
 */
function writeNumTempVar(ctx: CbsVmContext, key: string, value: number): void {
  if (ctx.numTempVar[key] === undefined) ctx.dirtyNumKeys.push(key);
  ctx.numTempVar[key] = value;
  ctx.hasDirtyNumTempVar = true;
}

/**
 * Writes a tempvar assignment `key = evalOps(valOps)` while preserving raw
 * numeric values (zero stringification) when `valOps` is a direct tempvar copy.
 * `valOps`가 직접 임시 변수 복사일 때 문자열 변환 없이 숫자 값을 그대로 유지하며
 * `key = evalOps(valOps)` 할당을 수행함.
 *
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @param key - Destination variable name. 대상 변수 이름.
 * @param valOps - Right-hand side ops. 우변 명령어 목록.
 */
function assignTempVarOps(
  ctx: CbsVmContext,
  key: string,
  valOps: IrNode[],
): void {
  if (ctx.hasDirtyNumTempVar && valOps.length === 1) {
    const src = valOps[0];
    if (src.op === OP_GET_TEMPVAR) {
      const nv = ctx.numTempVar[src.s1];
      if (nv !== undefined) {
        writeNumTempVar(ctx, key, nv);
        return;
      }
    } else if (src.op === OP_GET_TEMPVAR_DYN) {
      const srcKey = evalOps(src.a ?? [], ctx);
      const nv = ctx.numTempVar[srcKey];
      if (nv !== undefined) {
        writeNumTempVar(ctx, key, nv);
        return;
      }
      ctx.tempVar[key] = ctx.tempVar[srcKey] ?? "";
      ctx.numTempVar[key] = undefined;
      return;
    }
  }
  ctx.tempVar[key] = evalOps(valOps, ctx);
  if (ctx.hasDirtyNumTempVar) ctx.numTempVar[key] = undefined;
}

/**
 * Flushes deferred numeric temporary variables into `ctx.tempVar` before
 * escaping to string-based matchers or fallback parsing.
 * 문자열 기반 매처나 폴백 파싱으로 넘어가기 전에 지연된 숫자 임시 변수를
 * `ctx.tempVar`에 반영함.
 *
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 */
export function flushNumTempVars(ctx: CbsVmContext): void {
  if (!ctx.hasDirtyNumTempVar) return;
  const keys = ctx.dirtyNumKeys;
  const nums = ctx.numTempVar;
  const str = ctx.tempVar;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const v = nums[key];
    if (v !== undefined) {
      str[key] = numToCbsString(v);
      nums[key] = undefined;
    }
  }
  keys.length = 0;
  ctx.hasDirtyNumTempVar = false;
}

export type CompiledEachRequest = {
  array: readonly JsonValue[];
  matchResult: string;
  slotName: string;
  keep: boolean;
};

/**
 * Checks whether a CBS condition string is truthy (`"1"` or `"true"`).
 * CBS 조건 문자열이 참(`"1"` 또는 `"true"`)인지 확인함.
 *
 * @param value - Evaluated condition string. 평가된 조건 문자열.
 * @returns `true` if truthy. 참이면 `true`.
 */
function isTruthy(value: string): boolean {
  return value === "1" || value === "true";
}

/**
 * Trims leading and trailing blank lines from a multi-line `#when` branch output.
 * 여러 줄 `#when` 분기 출력에서 앞뒤 빈 줄을 제거함.
 *
 * @param text - Rendered branch output. 렌더링된 분기 출력.
 * @returns Trimmed text. 앞뒤 빈 줄이 제거된 텍스트.
 */
function trimBranchBlankLines(text: string): string {
  if (!text.includes("\n")) return text;
  const lines = text.split("\n");
  let start = 0;
  while (start < lines.length && lines[start].trim() === "") start++;
  let end = lines.length - 1;
  while (end >= start && lines[end].trim() === "") end--;
  return start > end ? "" : lines.slice(start, end + 1).join("\n");
}

/**
 * Evaluates a `raw` `#when` condition via `blockStartMatcher`.
 * `blockStartMatcher`를 통해 `raw` `#when` 조건을 평가함.
 *
 * @param meta - Compiled `#when` metadata. 컴파일된 `#when` 메타데이터.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @returns Bitmask (`1` = truthy, `2` = keep mode). 비트마스크(`1` = 참, `2` = keep 모드).
 */
function evalWhenRawCondition(meta: WhenMeta, ctx: CbsVmContext): number {
  const block = blockStartMatcher(
    evalOps(meta.condA, ctx),
    ctx.matcherObj,
    ctx.host,
  );
  const truthyBit = block.type === "newif" || block.type === "parse" ? 1 : 0;
  return truthyBit | (block.type2 === "keep" ? 2 : 0);
}

/**
 * Evaluates a non-calc `#when` condition header without allocating tuples.
 * 수식이 아닌 `#when` 조건 헤더를 튜플 할당 없이 평가함.
 *
 * @param meta - Compiled `#when` metadata. 컴파일된 `#when` 메타데이터.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @returns Bitmask (`1` = truthy, `2` = keep mode). 비트마스크(`1` = 참, `2` = keep 모드).
 */
function evalWhenNonCalcCondition(meta: WhenMeta, ctx: CbsVmContext): number {
  const kind = meta.kind;
  if (kind === "truthy") return isTruthy(evalOps(meta.condA, ctx)) ? 1 : 0;
  if (kind === "not") return !isTruthy(evalOps(meta.condA, ctx)) ? 1 : 0;
  if (kind === "is" || kind === "isnot") {
    const eq = evalOps(meta.condA, ctx) === evalOps(meta.condB ?? [], ctx);
    return (kind === "is" ? eq : !eq) ? 1 : 0;
  }
  return evalWhenRawCondition(meta, ctx);
}

/**
 * Evaluates a compiled `#when` condition header without allocating tuples.
 * 튜플을 할당하지 않고 컴파일된 `#when` 조건 헤더를 평가함.
 *
 * @param meta - Compiled `#when` metadata. 컴파일된 `#when` 메타데이터.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @returns Bitmask (`1` = truthy, `2` = keep mode). 비트마스크(`1` = 참, `2` = keep 모드).
 */
function evalWhenCondition(meta: WhenMeta, ctx: CbsVmContext): number {
  if (meta.condCalc === null) return evalWhenNonCalcCondition(meta, ctx);
  const isOne = evalCalcIr(meta.condCalc, ctx) === 1;
  return (meta.kind === "not" ? !isOne : isOne) ? 1 : 0;
}

/**
 * Executes a compiled `OP_WHEN` instruction while preserving side effects in
 * non-taken branches for 100% CBS compatibility.
 * 100% CBS 호환성을 위해 선택되지 않은 분기의 부수효과까지 보존하며
 * 컴파일된 `OP_WHEN` 명령어를 실행함.
 *
 * @param meta - Compiled `#when` metadata. 컴파일된 `#when` 메타데이터.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @returns Branch output text. 분기 출력 텍스트.
 */
function execWhenOp(meta: WhenMeta, ctx: CbsVmContext): string {
  const flags = evalWhenCondition(meta, ctx);
  const truthy = (flags & 1) !== 0;
  const keep = meta.keep || (flags & 2) !== 0;
  let out: string;
  if (truthy) {
    out = evalOps(meta.truthyOps, ctx);
    if (meta.falsyHasSideEffect) evalOps(meta.falsyOps, ctx);
  } else {
    if (meta.truthyHasSideEffect) evalOps(meta.truthyOps, ctx);
    out = evalOps(meta.falsyOps, ctx);
  }
  return meta.isMultiline && !keep ? trimBranchBlankLines(out) : out;
}

/**
 * Runs one slot-only code string through the session's `compiledBlocks` cache
 * and the bounded 2-hit hot block cache.
 * 슬롯 전용 코드 문자열 하나를 세션의 `compiledBlocks` 캐시와 크기 제한 2회 히트
 * 핫 블록 캐시를 통해 실행함.
 *
 * @param code - Trimmed CBS code string. 공백 정리된 CBS 코드 문자열.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @returns Rendered output. 렌더링된 출력.
 */
function runCachedBlockCode(code: string, ctx: CbsVmContext): string {
  const prog = getOrCompileBlock(code, ctx.compiledBlocks);
  if (prog !== null) return evalOps(prog.ops, ctx);
  flushNumTempVars(ctx);
  return ctx.fallbackParse(code);
}

/**
 * Executes a `{{slot::x}}`-only `#each` array using `compiledBlocks`.
 * `compiledBlocks` 캐시를 사용해 `{{slot::x}}` 전용 `#each` 배열을 실행함.
 *
 * @param array - Parsed array entries. 파싱된 배열 항목.
 * @param keep - Whether `::keep` mode is active. `::keep` 모드 여부.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @returns Concatenated output. 이어 붙인 출력 문자열.
 */
function execSlotOnlyArray(
  array: readonly JsonValue[],
  keep: boolean,
  ctx: CbsVmContext,
): string {
  let out = "";
  for (let i = 0; i < array.length; i++) {
    const entry = array[i];
    const raw = typeof entry === "string" ? entry : JSON.stringify(entry);
    const code = keep ? raw : raw.trim();
    if (code.length === 0) continue;
    const piece = runCachedBlockCode(code, ctx);
    if (piece.length > 0) out = out.length === 0 ? piece : out + piece;
  }
  return out;
}

/**
 * Executes a previously cached `SlotOnlyCachedEntry`.
 * 이전에 캐시된 `SlotOnlyCachedEntry`를 실행함.
 *
 * @param entry - Cached dispatch entry. 캐시된 디스패치 항목.
 * @param keep - Whether `::keep` mode is active. `::keep` 모드 여부.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @returns Rendered output. 렌더링된 출력.
 */
function runSlotOnlyCachedEntry(
  entry: SlotOnlyCachedEntry,
  keep: boolean,
  ctx: CbsVmContext,
): string {
  if (entry.singleProgram !== null) return evalOps(entry.singleProgram.ops, ctx);
  if (entry.singleFallback !== null) {
    flushNumTempVars(ctx);
    return ctx.fallbackParse(entry.singleFallback);
  }
  if (entry.multiEntries !== null) {
    return execSlotOnlyArray(entry.multiEntries, keep, ctx);
  }
  return "";
}

/**
 * Resolves and caches a `{{slot::x}}`-only `#each` array text in one Map lookup.
 * `{{slot::x}}` 전용 `#each` 배열 문자열을 1회 Map 조회로 해결·캐싱함.
 *
 * @param arrText - Raw array text. 원본 배열 텍스트.
 * @param keep - Whether `::keep` mode is active. `::keep` 모드 여부.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @returns Concatenated output. 이어 붙인 출력 문자열.
 */
/**
 * Builds a `SlotOnlyCachedEntry` from a freshly parsed `#each` array.
 * 새로 파싱된 `#each` 배열에서 `SlotOnlyCachedEntry`를 생성함.
 *
 * @param array - Parsed array entries. 파싱된 배열 항목.
 * @param keep - Whether `::keep` mode is active. `::keep` 모드 여부.
 * @returns Cache entry. 캐시 항목.
 */
function buildSlotOnlyCacheEntry(
  array: readonly JsonValue[],
  keep: boolean,
  sessionBlocks: Map<string, CompiledProgram | null>,
): SlotOnlyCachedEntry {
  if (array.length === 0) {
    return { singleProgram: null, singleFallback: null, multiEntries: null };
  }
  if (array.length > 1) {
    return { singleProgram: null, singleFallback: null, multiEntries: array };
  }
  const first = array[0];
  const raw = typeof first === "string" ? first : JSON.stringify(first);
  const code = keep ? raw : raw.trim();
  const prog = code.length > 0 ? getOrCompileBlock(code, sessionBlocks) : null;
  return {
    singleProgram: prog,
    singleFallback: prog === null && code.length > 0 ? code : null,
    multiEntries: null,
  };
}

function execSlotOnlyByText(
  arrText: string,
  keep: boolean,
  ctx: CbsVmContext,
): string {
  const cached = ctx.slotOnlyArrayCache.get(arrText);
  if (cached !== undefined) return runSlotOnlyCachedEntry(cached, keep, ctx);

  const entry = buildSlotOnlyCacheEntry(
    parseEachArrayCached(arrText),
    keep,
    ctx.compiledBlocks,
  );
  ctx.slotOnlyArrayCache.set(arrText, entry);
  return runSlotOnlyCachedEntry(entry, keep, ctx);
}

/**
 * Executes a compiled `#each` body that does not reference its slot variable.
 * 슬롯 변수를 참조하지 않는 컴파일된 `#each` 본문을 실행함.
 *
 * @param count - Number of iterations. 반복 횟수.
 * @param ops - Compiled body ops. 컴파일된 본문 명령어.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @returns Concatenated output. 이어 붙인 출력.
 */
function execSlotlessEachLoop(
  count: number,
  ops: IrNode[],
  ctx: CbsVmContext,
): string {
  let out = "";
  for (let i = 0; i < count; i++) {
    const piece = evalOps(ops, ctx);
    if (piece.length > 0) out = out.length === 0 ? piece : out + piece;
  }
  return out;
}

/**
 * Executes a compiled `#each` body across `array`, binding `ctx.slots[slotName]`
 * directly when entries do not inject CBS braces.
 * 항목에 CBS 중괄호가 주입되지 않을 때 `ctx.slots[slotName]`을 직접 바인딩하여
 * 컴파일된 `#each` 본문을 `array` 전체에 실행함.
 *
 * @param array - Parsed array entries. 파싱된 배열 항목.
 * @param meta - Compiled `#each` metadata. 컴파일된 `#each` 메타데이터.
 * @param body - Compiled body program. 컴파일된 본문 프로그램.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @returns Concatenated output. 이어 붙인 출력 문자열.
 */
/**
 * Evaluates one iteration of a slotted `#each` body for a stringified value.
 * 문자열화된 항목 값 하나에 대해 슬롯 `#each` 본문 1회 반복을 평가함.
 *
 * @param val - Stringified array entry. 문자열화된 배열 항목.
 * @param meta - Compiled `#each` metadata. 컴파일된 `#each` 메타데이터.
 * @param body - Compiled body program. 컴파일된 본문 프로그램.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @returns Rendered iteration output. 렌더링된 1회 반복 출력.
 */
function execSlottedEachItem(
  val: string,
  meta: EachMeta,
  body: CompiledProgram,
  ctx: CbsVmContext,
): string {
  if (val.includes("{")) {
    flushNumTempVars(ctx);
    return ctx.fallbackParse(
      meta.rawBody.replaceAll(`{{slot::${meta.slotName}}}`, val),
    );
  }
  ctx.slots[meta.slotName] = val;
  ctx.numSlots[meta.slotName] = undefined;
  return evalOps(body.ops, ctx);
}

function execCompiledEachBody(
  array: readonly JsonValue[],
  meta: EachMeta,
  body: CompiledProgram,
  ctx: CbsVmContext,
): string {
  if (!meta.usesSlot) {
    return execSlotlessEachLoop(array.length, body.ops, ctx);
  }
  const slotName = meta.slotName;
  const hasPrev = Object.prototype.hasOwnProperty.call(ctx.slots, slotName);
  const prevSlot = ctx.slots[slotName];
  const prevNumSlot = ctx.numSlots[slotName];
  let out = "";
  for (let i = 0; i < array.length; i++) {
    const entry = array[i];
    const val = typeof entry === "string" ? entry : JSON.stringify(entry);
    const piece = execSlottedEachItem(val, meta, body, ctx);
    if (piece.length > 0) out = out.length === 0 ? piece : out + piece;
  }
  if (hasPrev) {
    ctx.slots[slotName] = prevSlot;
    ctx.numSlots[slotName] = prevNumSlot;
  } else {
    delete ctx.slots[slotName];
    ctx.numSlots[slotName] = undefined;
  }
  return out;
}

/**
 * Executes a compiled `OP_EACH` instruction.
 * 컴파일된 `OP_EACH` 명령어를 실행함.
 *
 * @param meta - Compiled `#each` metadata. 컴파일된 `#each` 메타데이터.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @returns Loop output text. 루프 출력 텍스트.
 */
function execEachOp(meta: EachMeta, ctx: CbsVmContext): string {
  const arrText = evalOps(meta.arrayOps, ctx);
  if (meta.isSlotOnly) return execSlotOnlyByText(arrText, meta.keep, ctx);
  const array = parseEachArrayCached(arrText);
  if (array.length === 0) return "";
  if (meta.compiledBody !== null) {
    return execCompiledEachBody(array, meta, meta.compiledBody, ctx);
  }
  const expanded = renderEachTemplate(
    meta.rawBody,
    `{{slot::${meta.slotName}}}`,
    array,
  );
  flushNumTempVars(ctx);
  return ctx.fallbackParse(meta.keep ? expanded : expanded.trim());
}

/**
 * Evaluates a generic `OP_TAG` through the fast matcher and full `matcher`.
 * 일반 `OP_TAG`를 패스트 매처 및 전체 `matcher`로 평가함.
 *
 * @param tagOps - Compiled ops inside the tag. 태그 내부 명령어.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @returns Replacement string. 치환 문자열.
 */
function execGenericTag(tagOps: IrNode[], ctx: CbsVmContext): string {
  const dat = evalOps(tagOps, ctx);
  flushNumTempVars(ctx);
  const fast = evalFastMatcher(ctx.host, ctx.tempVar, ctx.matcherObj, dat);
  if (fast !== null) return fast;
  const mc = ctx.matcherRuntime.match(dat, ctx.matcherObj, ctx.tempVar);
  if (!mc && mc !== "") return `{{${dat}}}`;
  if (typeof mc === "string") return mc;
  ctx.tempVar = mc.var;
  return mc.text;
}

type OpHandler = (item: IrNode, ctx: CbsVmContext) => string;

/**
 * Resolves `{{char}}` / `{{bot}}` dynamically for the active VM context.
 * 활성 VM 컨텍스트에 대해 `{{char}}` / `{{bot}}`을 동적으로 결정함.
 *
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @returns Character name or `"botname"`. 캐릭터 이름 또는 `"botname"`.
 */
function resolveVmCharName(ctx: CbsVmContext): string {
  const m = ctx.matcherObj;
  return resolveCbsCharacterName(ctx.host, m.consistantChar, m.chara);
}

/**
 * Evaluates an uncompiled `OP_CALC` expression string, skipping variable
 * substitution closures when no `$` or `@` sigil is present.
 * `$` 또는 `@` 기호가 없으면 변수 치환 클로저 생성을 건너뛰고 미컴파일
 * `OP_CALC` 수식 문자열을 평가함.
 *
 * @param expr - Evaluated expression string. 평가된 수식 문자열.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @returns Stringified numeric result. 문자열화된 숫자 결과.
 */
function evalDynamicCalc(expr: string, ctx: CbsVmContext): string {
  const resolved =
    expr.includes("$") || expr.includes("@")
      ? substituteCalcVarsWithReader(expr, {
          getChatVar: (name) =>
            ctx.host.getChatVar(name, ctx.matcherObj.chatTarget),
          getGlobalChatVar: (name) =>
            ctx.host.getGlobalChatVar(name, ctx.matcherObj.chatTarget),
        })
      : expr;
  return numToCbsString(calcString(resolved));
}

const OP_HANDLERS: readonly OpHandler[] = [
  // 0: OP_TEXT
  (item) => item.s1,
  // 1: OP_SLOT
  (item, ctx) => ctx.slots[item.s1] ?? "",
  // 2: OP_GET_TEMPVAR
  (item, ctx) => {
    if (ctx.hasDirtyNumTempVar) {
      const nv = ctx.numTempVar[item.s1];
      if (nv !== undefined) return numToCbsString(nv);
    }
    return ctx.tempVar[item.s1] ?? "";
  },
  // 3: OP_GET_TEMPVAR_DYN
  (item, ctx) => {
    const k = evalOps(item.a ?? [], ctx);
    if (ctx.hasDirtyNumTempVar) {
      const nv = ctx.numTempVar[k];
      if (nv !== undefined) return numToCbsString(nv);
    }
    return ctx.tempVar[k] ?? "";
  },
  // 4: OP_SET_TEMPVAR_CONST
  (item, ctx) => {
    ctx.tempVar[item.s1] = item.s2;
    if (ctx.hasDirtyNumTempVar) ctx.numTempVar[item.s1] = undefined;
    return "";
  },
  // 5: OP_SET_TEMPVAR
  (item, ctx) => {
    assignTempVarOps(ctx, item.s1, item.a ?? []);
    return "";
  },
  // 6: OP_SET_TEMPVAR_DYN
  (item, ctx) => {
    const k = evalOps(item.a ?? [], ctx);
    if (item.calc !== null) {
      writeNumTempVar(ctx, k, evalCalcIr(item.calc, ctx));
      return "";
    }
    assignTempVarOps(ctx, k, item.b ?? []);
    return "";
  },
  // 7: OP_CALC
  (item, ctx) =>
    item.calc !== null
      ? numToCbsString(evalCalcIr(item.calc, ctx))
      : evalDynamicCalc(evalOps(item.a ?? [], ctx), ctx),
  // 8: OP_EQUAL
  (item, ctx) =>
    evalOps(item.a ?? [], ctx) === evalOps(item.b ?? [], ctx) ? "1" : "0",
  // 9: OP_NOTEQUAL
  (item, ctx) =>
    evalOps(item.a ?? [], ctx) !== evalOps(item.b ?? [], ctx) ? "1" : "0",
  // 10: OP_FLOOR
  (item, ctx) =>
    numToCbsString(
      Math.floor(
        item.calc !== null
          ? evalCalcIr(item.calc, ctx)
          : Number(evalOps(item.a ?? [], ctx)),
      ),
    ),
  // 11: OP_FIXNUM
  (item, ctx) =>
    (item.calc !== null
      ? evalCalcIr(item.calc, ctx)
      : Number(evalOps(item.a ?? [], ctx))
    ).toFixed(Number(evalOps(item.b ?? [], ctx))),
  // 12: OP_AND
  (item, ctx) =>
    evalOps(item.a ?? [], ctx) === "1" && evalOps(item.b ?? [], ctx) === "1"
      ? "1"
      : "0",
  // 13: OP_OR
  (item, ctx) =>
    evalOps(item.a ?? [], ctx) === "1" || evalOps(item.b ?? [], ctx) === "1"
      ? "1"
      : "0",
  // 14: OP_MAKE_ARRAY
  (item, ctx) => {
    const items = item.items ?? [];
    const vals = new Array<string>(items.length);
    for (let i = 0; i < items.length; i++) vals[i] = evalOps(items[i], ctx);
    return makeArray(vals);
  },
  // 15: OP_WHEN
  (item, ctx) => (item.when !== null ? execWhenOp(item.when, ctx) : ""),
  // 16: OP_EACH
  (item, ctx) => (item.each !== null ? execEachOp(item.each, ctx) : ""),
  // 17: OP_TAG
  (item, ctx) => (item.a !== null ? execGenericTag(item.a, ctx) : ""),
  // 18: OP_USER
  (_item, ctx) =>
    ctx.matcherObj.consistantChar
      ? "username"
      : ctx.host.getUserName(ctx.matcherObj.chatTarget),
  // 19: OP_CHAR
  (_item, ctx) => resolveVmCharName(ctx),
  // 20: OP_JOIN
  (item, ctx) =>
    parseEachArrayCached(evalOps(item.a ?? [], ctx)).join(
      evalOps(item.b ?? [], ctx),
    ),
  // 21: OP_ARRAY_ELEMENT
  (item, ctx) => {
    const el =
      parseEachArrayCached(evalOps(item.a ?? [], ctx)).at(
        Number(evalOps(item.b ?? [], ctx)),
      ) ?? "null";
    return typeof el === "object" ? JSON.stringify(el) : String(el);
  },
  // 22: OP_SET_TEMPVAR_CALC
  (item, ctx) => {
    if (item.calc !== null) {
      writeNumTempVar(ctx, item.s1, evalCalcIr(item.calc, ctx));
    }
    return "";
  },
  // 23: OP_ABS
  (item, ctx) =>
    numToCbsString(
      Math.abs(
        item.calc !== null
          ? evalCalcIr(item.calc, ctx)
          : Number(evalOps(item.a ?? [], ctx)),
      ),
    ),
];

/**
 * Evaluates a compiled op sequence and returns its concatenated string output.
 * 컴파일된 명령어 시퀀스를 평가해 이어 붙인 출력 문자열을 반환함.
 *
 * @param ops - Compiled op list. 컴파일된 명령어 목록.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @returns Concatenated output string. 이어 붙인 출력 문자열.
 */
export function evalOps(ops: IrNode[], ctx: CbsVmContext): string {
  const len = ops.length;
  if (len === 0) return "";
  if (len === 1) return OP_HANDLERS[ops[0].op](ops[0], ctx);
  if (len === 2) {
    return (
      OP_HANDLERS[ops[0].op](ops[0], ctx) +
      OP_HANDLERS[ops[1].op](ops[1], ctx)
    );
  }

  let out = "";
  for (let i = 0; i < len; i++) {
    const item = ops[i];
    const piece = OP_HANDLERS[item.op](item, ctx);
    if (piece.length > 0) out = out.length === 0 ? piece : out + piece;
  }
  return out;
}

/**
 * Attempts to execute a top-level `#each` block through the per-session IR
 * compiler and VM, returning the rendered output or `null` to fall back.
 * 최상위 `#each` 블록을 세션별 IR 컴파일러·VM으로 실행을 시도하며, 성공 시
 * 렌더링 출력을 반환하고 폴백이 필요하면 `null`을 반환함.
 *
 * @param req - `#each` execution parameters. `#each` 실행 매개변수.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @returns Rendered output, or `null` when unsupported. 렌더링 출력 또는 `null`.
 */
export function tryExecCompiledEach(
  req: CompiledEachRequest,
  ctx: CbsVmContext,
): string | null {
  const slotToken = `{{slot::${req.slotName}}}`;
  if (req.matchResult === slotToken) {
    const res = execSlotOnlyArray(req.array, req.keep, ctx);
    flushNumTempVars(ctx);
    return res;
  }
  const body = compileCbsTemplate(req.matchResult, req.slotName);
  if (body === null) return null;

  const meta: EachMeta = {
    arrayOps: [],
    slotName: req.slotName,
    keep: req.keep,
    isSlotOnly: false,
    usesSlot: body.usesSlot,
    rawBody: req.matchResult,
    compiledBody: body,
  };
  const res = execCompiledEachBody(req.array, meta, body, ctx);
  flushNumTempVars(ctx);
  return res;
}

const HOT_TEMPLATE_MAX_LEN = 65536;
const HOT_SEEN_MAX_ENTRIES = 64;
const HOT_COMPILED_MAX_ENTRIES = 32;
const seenHotTemplates = new Set<string>();
const compiledTemplateCache = new Map<string, CompiledProgram | null>();

const HOT_BLOCK_MAX_LEN = 16384;
const HOT_BLOCK_SEEN_MAX = 512;
const HOT_BLOCK_MAX_TOTAL_BYTES = 262144;
const seenHotBlocks = new Set<string>();
const compiledBlockCache = new Map<string, CompiledProgram | null>();
let compiledBlockCacheBytes = 0;

/**
 * Inserts a compiled block into the byte-bounded global hot block cache,
 * evicting the oldest entries when `HOT_BLOCK_MAX_TOTAL_BYTES` would be exceeded.
 * `HOT_BLOCK_MAX_TOTAL_BYTES`를 초과하면 가장 오래된 항목을 제거하며
 * 컴파일된 블록을 바이트 제한 전역 핫 블록 캐시에 저장함.
 *
 * @param code - Block source string. 블록 소스 문자열.
 * @param prog - Compiled program or `null`. 컴파일된 프로그램 또는 `null`.
 */
function storeHotBlock(code: string, prog: CompiledProgram | null): void {
  const cost = code.length;
  while (
    compiledBlockCache.size > 0 &&
    compiledBlockCacheBytes + cost > HOT_BLOCK_MAX_TOTAL_BYTES
  ) {
    const oldest = compiledBlockCache.keys().next().value;
    if (oldest === undefined) break;
    compiledBlockCache.delete(oldest);
    compiledBlockCacheBytes -= oldest.length;
  }
  compiledBlockCache.set(code, prog);
  compiledBlockCacheBytes += cost;
}

/**
 * Records a first-seen block source in `seenHotBlocks` (evicting the oldest
 * entry at capacity) or promotes a second-seen block into `compiledBlockCache`.
 * 처음 본 블록 소스를 `seenHotBlocks`에 기록(용량 초과 시 가장 오래된 항목 제거)
 * 하거나 두 번째 본 블록을 `compiledBlockCache`로 승격함.
 *
 * @param code - Block source string. 블록 소스 문자열.
 * @param prog - Compiled program or `null`. 컴파일된 프로그램 또는 `null`.
 */
function promoteOrRecordHotBlock(
  code: string,
  prog: CompiledProgram | null,
): void {
  if (seenHotBlocks.has(code)) {
    storeHotBlock(code, prog);
    return;
  }
  if (seenHotBlocks.size >= HOT_BLOCK_SEEN_MAX) {
    const oldest = seenHotBlocks.values().next().value;
    if (oldest !== undefined) seenHotBlocks.delete(oldest);
  }
  seenHotBlocks.add(code);
}

/**
 * Resolves a compiled program for a dynamically executed `#each` code block,
 * using the session map first and promoting repeatedly executed blocks into
 * the byte-bounded 2-hit global cache.
 * 동적으로 실행되는 `#each` 코드 블록의 컴파일된 프로그램을 세션 맵에서 먼저
 * 조회하고, 반복 실행되는 블록은 바이트 제한 2회 히트 전역 캐시로 승격함.
 *
 * @param code - Trimmed CBS code block string. 공백 정리된 CBS 코드 블록 문자열.
 * @param sessionBlocks - Per-session block compilation cache. 세션별 블록 컴파일 캐시.
 * @returns Compiled program or `null`. 컴파일된 프로그램 또는 `null`.
 */
function getOrCompileBlock(
  code: string,
  sessionBlocks: Map<string, CompiledProgram | null>,
): CompiledProgram | null {
  const sessionHit = sessionBlocks.get(code);
  if (sessionHit !== undefined) return sessionHit;

  const isCacheable = code.length <= HOT_BLOCK_MAX_LEN;
  if (isCacheable) {
    const globalHit = compiledBlockCache.get(code);
    if (globalHit !== undefined) {
      sessionBlocks.set(code, globalHit);
      return globalHit;
    }
  }

  const prog = compileCbsTemplate(code, null);
  sessionBlocks.set(code, prog);
  if (isCacheable) promoteOrRecordHotBlock(code, prog);
  return prog;
}

/**
 * Looks up or promotes a repeatedly rendered CBS template (2-hit promotion,
 * bounded to small templates) into a compiled IR program. Never caches outputs;
 * every render still evaluates all variables and dynamic state fresh.
 * 반복 렌더링되는 CBS 템플릿을 2회 히트 시 컴파일된 IR 프로그램으로 승격함
 * (크기·개수 엄격 제한). 출력은 절대 캐싱하지 않으며 매 실행마다 모든 변수와
 * 동적 상태를 새로 평가함.
 *
 * @param da - Raw template string. 원본 템플릿 문자열.
 * @returns Compiled IR program, or `null` to use the streaming scanner. 컴파일된 IR 프로그램 또는 `null`.
 */
export function getOrPromoteHotTemplate(da: string): CompiledProgram | null {
  if (da.length > HOT_TEMPLATE_MAX_LEN) return null;
  const cached = compiledTemplateCache.get(da);
  if (cached !== undefined) return cached;
  if (!seenHotTemplates.has(da)) {
    if (seenHotTemplates.size >= HOT_SEEN_MAX_ENTRIES) {
      const oldest = seenHotTemplates.values().next().value;
      if (oldest !== undefined) seenHotTemplates.delete(oldest);
    }
    seenHotTemplates.add(da);
    return null;
  }
  const prog = compileCbsTemplate(da, null);
  if (compiledTemplateCache.size >= HOT_COMPILED_MAX_ENTRIES) {
    const oldest = compiledTemplateCache.keys().next().value;
    if (oldest !== undefined) compiledTemplateCache.delete(oldest);
  }
  compiledTemplateCache.set(da, prog);
  return prog;
}
