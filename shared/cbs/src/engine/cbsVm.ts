import type { JsonValue } from "../json";
import { calcString } from "../calc";
import { substituteCalcVarsWithReader } from "../calcVars";
import type { matcherArg } from "../types";
import { makeArray } from "../utils";
import { resolveCbsCharacterName, type CbsRuntimeHost } from "./host";
import {
  evalCalcIr,
  evalCalcIrIsOne,
  evalCalcIrToArena,
  evalCalcIrToString,
} from "./cbsCalcIr";
import { compileCbsTemplate } from "./cbsCompiler";
import {
  OP_GET_TEMPVAR,
  OP_GET_TEMPVAR_DYN,
  OP_TEXT,
  type CompiledProgram,
  type EachMeta,
  type IrNode,
  type WhenMeta,
} from "./cbsIrTypes";
import {
  arenaCopySlot,
  arenaGetStr,
  arenaGetStrById,
  arenaSetNumById,
  arenaSetStrById,
  borrowTempVarArena,
  flushArenaToObject,
  getOrAllocArenaId,
  numToCbsString,
  parseCbsVarNum,
  releaseTempVarArena,
  resolveIntKeySlot,
  syncObjectToArena,
  type CbsTempVarArena,
} from "./cbsTempVarArena";
import {
  isTempVarIndependentTag,
  resolveArenaDynKeyId,
  trimBranchBlankLines,
  tryEvalArenaEquality,
} from "./cbsVmArenaOps";
import {
  appendToHotCharBuf,
  compiledBlockCache,
  decodeHotCharBuf,
  getHotCharLen,
  restoreHotCharLen,
} from "./cbsVmCache";
import {
  execCompiledEachBody,
  execEachOp,
  execEachOpToBuf,
  execSlotOnlyArray,
  type CbsEachHooks,
  type SlotOnlyCachedEntry,
} from "./cbsVmEach";
import { evalFastMatcher, parseEachArrayCached } from "./cbsFastPath";
import { blockStartMatcher, type CbsMatcherRuntime } from "./cbsMatcher";

export { numToCbsString } from "./cbsTempVarArena";
export { getOrPromoteHotTemplate } from "./cbsVmCache";

export type CbsVmContext = {
  host: CbsRuntimeHost;
  matcherRuntime: CbsMatcherRuntime;
  arena: CbsTempVarArena | null;
  tempVar: { [key: string]: string };
  numTempVar: { [key: string]: number | undefined };
  dirtyNumKeys: string[];
  hasDirtyNumTempVar: boolean;
  matcherObj: matcherArg;
  compiledBlocks: Map<string, CompiledProgram | null>;
  slotOnlyArrayCache: Map<string, SlotOnlyCachedEntry>;
  slots: { [key: string]: string };
  numSlots: { [key: string]: number | undefined };
  evalOpsFn: (ops: IrNode[]) => string;
  writeDynVarNumTo: (keyOps: IrNode[], target: Float64Array, idx: number) => void;
  fallbackParse: (text: string) => string;
};

/**
 * Evaluates a dynamic tempvar key expression `keyOps` directly into
 * `target[idx]` without boxing floats across return boundaries.
 * 반환 경계에서 실수를 박싱하지 않고 동적 임시 변수 키 식 `keyOps`의 숫자
 * 값을 `target[idx]`에 직접 기록함.
 *
 * @param keyOps - Compiled key expression ops. 컴파일된 키 수식 명령어.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @param target - Destination `Float64Array` stack. 대상 `Float64Array` 스택.
 * @param idx - Target slot index. 대상 슬롯 인덱스.
 */
export function writeVmDynVarNumTo(
  keyOps: IrNode[],
  ctx: CbsVmContext,
  target: Float64Array,
  idx: number,
): void {
  const arena = ctx.arena;
  if (arena !== null) {
    const id = resolveArenaDynKeyId(arena, keyOps, ctx.evalOpsFn);
    const sg = arena.slotGen[id];
    const g = arena.gen;
    if (sg === (g | 1)) {
      target[idx] = arena.numVals[id];
      return;
    }
    target[idx] = sg === g ? parseCbsVarNum(arena.strVals[id]) : 0;
    return;
  }
  const key = evalOps(keyOps, ctx);
  if (ctx.hasDirtyNumTempVar) {
    const nv = ctx.numTempVar[key];
    if (nv !== undefined) {
      target[idx] = nv;
      return;
    }
  }
  target[idx] = parseCbsVarNum(ctx.tempVar[key]);
}

/**
 * Reads an arena slot as a number for `OP_FLOOR` / `OP_ABS` / `OP_FIXNUM`,
 * preserving `NaN` for non-numeric strings.
 * `OP_FLOOR`·`OP_ABS`·`OP_FIXNUM`을 위해 아레나 슬롯을 숫자로 읽되 비숫자
 * 문자열의 `NaN` 의미를 보존함.
 *
 * @param arena - Active tempvar arena. 활성 임시 변수 아레나.
 * @param id - Slot ID. 슬롯 ID.
 * @returns Numeric value or `NaN`. 숫자 값 또는 `NaN`.
 */
function readArenaNumericExact(arena: CbsTempVarArena, id: number): number {
  const sg = arena.slotGen[id];
  if (sg === (arena.gen | 1)) return arena.numVals[id];
  return sg === arena.gen ? Number(arena.strVals[id]) : 0;
}

/**
 * Evaluates the numeric argument of `OP_FLOOR`, `OP_ABS`, or `OP_FIXNUM`
 * directly from `arena.numVals` when possible, avoiding `toString()` + `Number()`.
 * `OP_FLOOR`, `OP_ABS`, `OP_FIXNUM`의 숫자 인자를 가능하면 `arena.numVals`에서
 * 직접 읽어 `toString()` + `Number()` 변환을 피함.
 *
 * @param item - Unary/binary numeric IR node. 숫자 IR 노드.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @returns Evaluated numeric value (preserving `NaN` for non-numeric strings). 평가된 숫자 값.
 */
function evalNumericArg(item: IrNode, ctx: CbsVmContext): number {
  if (item.calc !== null) return evalCalcIr(item.calc, ctx);
  const a = item.a;
  if (a === null || a.length === 0) return 0;
  const arena = ctx.arena;
  if (arena !== null && a.length === 1) {
    const first = a[0];
    if (first.op === OP_GET_TEMPVAR) {
      const id = arena.keyToId.get(first.s1);
      return id === undefined ? 0 : readArenaNumericExact(arena, id);
    }
    if (first.op === OP_GET_TEMPVAR_DYN) {
      return readArenaNumericExact(
        arena,
        resolveArenaDynKeyId(arena, first.a ?? [], ctx.evalOpsFn),
      );
    }
  }
  return Number(evalOps(a, ctx));
}

/**
 * Writes an evaluated numeric result into `arena` slot `dstId`, storing `"NaN"`
 * as a string if `val` is `NaN` to preserve exact CBS semantics.
 * 평가된 숫자 결과를 `arena`의 `dstId` 슬롯에 기록하며, 정확한 CBS 의미 보존을
 * 위해 `NaN`은 문자열 `"NaN"`으로 저장함.
 *
 * @param arena - Active tempvar arena. 활성 임시 변수 아레나.
 * @param dstId - Destination slot ID. 대상 슬롯 ID.
 * @param val - Computed numeric value. 계산된 숫자 값.
 */
function writeNumericOrNanToArena(
  arena: CbsTempVarArena,
  dstId: number,
  val: number,
): void {
  if (Number.isNaN(val)) arenaSetStrById(arena, dstId, "NaN");
  else arenaSetNumById(arena, dstId, val);
}

/**
 * Assigns a single-op numeric/branch RHS (`OP_CALC`, `OP_FLOOR`, `OP_ABS`,
 * inline `OP_WHEN`) into `arena` slot `dstId`.
 * 단일 명령어 숫자·분기 우변을 `arena`의 `dstId` 슬롯에 대입함.
 *
 * @param arena - Active tempvar arena. 활성 임시 변수 아레나.
 * @param dstId - Destination slot ID. 대상 슬롯 ID.
 * @param src - Single RHS op. 단일 우변 명령어.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @returns `true` if handled directly. 직접 처리되었으면 `true`.
 */
function tryAssignNumericOrWhenToArena(
  arena: CbsTempVarArena,
  dstId: number,
  src: IrNode,
  ctx: CbsVmContext,
): boolean {
  const op = src.op;
  if (op === 7 /* OP_CALC */ && src.calc !== null) {
    evalCalcIrToArena(src.calc, ctx, arena, dstId);
    return true;
  }
  if (op === 10 /* OP_FLOOR */) {
    writeNumericOrNanToArena(arena, dstId, Math.floor(evalNumericArg(src, ctx)));
    return true;
  }
  if (op === 23 /* OP_ABS */) {
    writeNumericOrNanToArena(arena, dstId, Math.abs(evalNumericArg(src, ctx)));
    return true;
  }
  if (op === 15 /* OP_WHEN */ && src.when !== null && !src.when.isMultiline) {
    assignWhenToArena(arena, dstId, src.when, ctx);
    return true;
  }
  return false;
}

/**
 * Assigns a single-op RHS (`OP_TEXT`, `OP_GET_TEMPVAR`, `OP_GET_TEMPVAR_DYN`,
 * `OP_CALC`, `OP_FLOOR`, `OP_ABS`, or inline `OP_WHEN`) into `arena` slot
 * `dstId`, returning `true` if handled.
 * 단일 명령어 우변을 `arena`의 `dstId` 슬롯에 대입하고 처리했으면 `true`를 반환함.
 *
 * @param arena - Active tempvar arena. 활성 임시 변수 아레나.
 * @param dstId - Destination slot ID. 대상 슬롯 ID.
 * @param src - Single RHS op. 단일 우변 명령어.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @returns `true` if handled directly. 직접 처리되었으면 `true`.
 */
function tryAssignSingleOpToArena(
  arena: CbsTempVarArena,
  dstId: number,
  src: IrNode,
  ctx: CbsVmContext,
): boolean {
  const op = src.op;
  if (op === OP_TEXT) {
    if (!Number.isNaN(src.numVal)) arenaSetNumById(arena, dstId, src.numVal);
    else arenaSetStrById(arena, dstId, src.s1);
    return true;
  }
  if (op === OP_GET_TEMPVAR) {
    const srcId = arena.keyToId.get(src.s1);
    if (srcId !== undefined) arenaCopySlot(arena, dstId, srcId);
    else arenaSetStrById(arena, dstId, "");
    return true;
  }
  if (op === OP_GET_TEMPVAR_DYN) {
    arenaCopySlot(
      arena,
      dstId,
      resolveArenaDynKeyId(arena, src.a ?? [], ctx.evalOpsFn),
    );
    return true;
  }
  return tryAssignNumericOrWhenToArena(arena, dstId, src, ctx);
}

/**
 * Evaluates an inline `#when` RHS and assigns the taken branch into `dstId`.
 * 인라인 `#when` 우변을 평가해 선택된 분기를 `dstId`에 대입함.
 *
 * @param arena - Active tempvar arena. 활성 임시 변수 아레나.
 * @param dstId - Destination slot ID. 대상 슬롯 ID.
 * @param when - Compiled `#when` metadata. 컴파일된 `#when` 메타데이터.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 */
function assignWhenToArena(
  arena: CbsTempVarArena,
  dstId: number,
  when: WhenMeta,
  ctx: CbsVmContext,
): void {
  if ((evalWhenCondition(when, ctx) & 1) !== 0) {
    assignArenaSlotOps(arena, dstId, when.truthyOps, ctx);
    if (when.falsyHasSideEffect) evalOpsDiscard(when.falsyOps, ctx);
    return;
  }
  if (when.truthyHasSideEffect) evalOpsDiscard(when.truthyOps, ctx);
  assignArenaSlotOps(arena, dstId, when.falsyOps, ctx);
}

function assignArenaSlotOps(
  arena: CbsTempVarArena,
  dstId: number,
  valOps: IrNode[],
  ctx: CbsVmContext,
): void {
  const len = valOps.length;
  if (len === 1 && tryAssignSingleOpToArena(arena, dstId, valOps[0], ctx)) {
    return;
  }
  if (len === 2 && valOps[0].op === OP_TEXT && valOps[1].op === OP_GET_TEMPVAR) {
    const ptrId = resolveIntKeySlot(arena, valOps[0].s1, valOps[1].s1, "");
    if (ptrId !== -1) {
      arenaSetStrById(arena, dstId, arena.idToKey[ptrId]);
      return;
    }
  }
  arenaSetStrById(arena, dstId, evalOps(valOps, ctx));
}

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
  if (ctx.arena !== null) {
    flushArenaToObject(ctx.arena, ctx.tempVar);
    return;
  }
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
/**
 * Evaluates a boolean condition op list directly without `"1"`/`"0"` string
 * roundtrips for `OP_EQUAL`, `OP_NOTEQUAL`, `OP_AND`, and `OP_OR`.
 * `OP_EQUAL`, `OP_NOTEQUAL`, `OP_AND`, `OP_OR`에 대해 `"1"`/`"0"` 문자열
 * 왕복 없이 불리언 조건 명령어 목록을 직접 평가함.
 *
 * @param ops - Condition op list. 조건 명령어 목록.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @returns `true` when truthy. 참이면 `true`.
 */
/**
 * Evaluates a single boolean op (`OP_EQUAL`, `OP_NOTEQUAL`, `OP_AND`, `OP_OR`)
 * or falls back to `isTruthy(evalOps(...))`.
 * 단일 불리언 명령어를 직접 평가하거나 `isTruthy(evalOps(...))`로 폴백함.
 *
 * @param item - Single condition IR node. 단일 조건 IR 노드.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @returns `true` when truthy. 참이면 `true`.
 */
const EMPTY_OPS: IrNode[] = [];

function evalSingleBoolOp(item: IrNode, ctx: CbsVmContext): boolean {
  const a = item.a ?? EMPTY_OPS;
  const b = item.b ?? EMPTY_OPS;
  if (item.op === 8 /* OP_EQUAL */) return evalEqualityOps(a, b, ctx);
  if (item.op === 9 /* OP_NOTEQUAL */) return !evalEqualityOps(a, b, ctx);
  if (item.op === 12 /* OP_AND */) return evalBoolOps(a, ctx) && evalBoolOps(b, ctx);
  if (item.op === 13 /* OP_OR */) return evalBoolOps(a, ctx) || evalBoolOps(b, ctx);
  return isTruthy(OP_HANDLERS[item.op](item, ctx));
}

function evalBoolOps(ops: IrNode[], ctx: CbsVmContext): boolean {
  return ops.length === 1
    ? evalSingleBoolOp(ops[0], ctx)
    : isTruthy(evalOps(ops, ctx));
}

function evalWhenNonCalcCondition(meta: WhenMeta, ctx: CbsVmContext): number {
  const kind = meta.kind;
  if (kind === "truthy") return evalBoolOps(meta.condA, ctx) ? 1 : 0;
  if (kind === "not") return !evalBoolOps(meta.condA, ctx) ? 1 : 0;
  if (kind === "is" || kind === "isnot") {
    const eq = evalEqualityOps(meta.condA, meta.condB ?? [], ctx);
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
  const isOne = evalCalcIrIsOne(meta.condCalc, ctx);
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
/**
 * Evaluates a non-taken `#when` branch solely for its side effects, discarding
 * all textual output without allocating concatenated strings.
 * 선택되지 않은 `#when` 분기를 부수효과만 실행하도록 평가하며, 결합 문자열을
 * 할당하지 않고 모든 텍스트 출력을 버림.
 *
 * @param ops - Branch op list. 분기 명령어 목록.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 */
/**
 * Checks whether an opcode is guaranteed to have no side effects when
 * evaluating a discarded non-taken `#when` branch.
 * 선택되지 않은 `#when` 분기를 버릴 때 부수효과가 없음이 보장되는 연산 코드인지 확인함.
 *
 * @param op - Opcode number. 연산 코드 번호.
 * @returns `true` if pure/skippable. 생략 가능하면 `true`.
 */
function isPureDiscardableOp(op: number): boolean {
  return op === OP_TEXT || op === 1 || op === 2 || op === 18 || op === 19;
}

function evalOpsDiscard(ops: IrNode[], ctx: CbsVmContext): void {
  const len = ops.length;
  for (let i = 0; i < len; i++) {
    const item = ops[i];
    const op = item.op;
    if (isPureDiscardableOp(op)) continue;
    if (op === 15 /* OP_WHEN */ && item.when !== null) {
      const w = item.when;
      if (w.truthyHasSideEffect) evalOpsDiscard(w.truthyOps, ctx);
      if (w.falsyHasSideEffect) evalOpsDiscard(w.falsyOps, ctx);
      continue;
    }
    OP_HANDLERS[op](item, ctx);
  }
}

function execWhenOp(meta: WhenMeta, ctx: CbsVmContext): string {
  const flags = evalWhenCondition(meta, ctx);
  const truthy = (flags & 1) !== 0;
  const keep = meta.keep || (flags & 2) !== 0;
  let out: string;
  if (truthy) {
    out = evalOps(meta.truthyOps, ctx);
    if (meta.falsyHasSideEffect) evalOpsDiscard(meta.falsyOps, ctx);
  } else {
    if (meta.truthyHasSideEffect) evalOpsDiscard(meta.truthyOps, ctx);
    out = evalOps(meta.falsyOps, ctx);
  }
  return meta.isMultiline && !keep ? trimBranchBlankLines(out) : out;
}

const VM_EACH_HOOKS: CbsEachHooks<CbsVmContext> = {
  evalOps: (ops, ctx) => evalOps(ops, ctx),
  evalOpsToBuf: (ops, ctx) => evalOpsToBuf(ops, ctx),
  flushNumTempVars: (ctx) => flushNumTempVars(ctx),
};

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
  const needsSync = !isTempVarIndependentTag(dat);
  if (needsSync) flushNumTempVars(ctx);
  const fast = evalFastMatcher(ctx.host, ctx.tempVar, ctx.matcherObj, dat);
  if (fast !== null) return fast;
  const mc = ctx.matcherRuntime.match(dat, ctx.matcherObj, ctx.tempVar);
  if (!mc && mc !== "") return `{{${dat}}}`;
  if (typeof mc === "string") return mc;
  ctx.tempVar = mc.var;
  if (needsSync && ctx.arena !== null) syncObjectToArena(ctx.arena, mc.var);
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
/**
 * Evaluates `OP_EQUAL` / `OP_NOTEQUAL` with a zero-allocation fast path when
 * comparing a single arena tempvar against a static string (e.g. `""`, `"0"`, `"false"`).
 * 단일 아레나 임시 변수를 정적 문자열(예: `""`, `"0"`, `"false"`)과 비교할 때
 * 할당 없는 패스트패스로 `OP_EQUAL` / `OP_NOTEQUAL`을 평가함.
 *
 * @param a - Left operand ops. 좌변 명령어 목록.
 * @param b - Right operand ops. 우변 명령어 목록.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @returns `true` if equal. 같으면 `true`.
 */
function evalEqualityOps(a: IrNode[], b: IrNode[], ctx: CbsVmContext): boolean {
  if (ctx.arena !== null) {
    const fast = tryEvalArenaEquality(ctx.arena, a, b, ctx.evalOpsFn);
    if (fast !== null) return fast;
  }
  return evalOps(a, ctx) === evalOps(b, ctx);
}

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
    if (ctx.arena !== null) return arenaGetStr(ctx.arena, item.s1);
    if (ctx.hasDirtyNumTempVar) {
      const nv = ctx.numTempVar[item.s1];
      if (nv !== undefined) return numToCbsString(nv);
    }
    return ctx.tempVar[item.s1] ?? "";
  },
  // 3: OP_GET_TEMPVAR_DYN
  (item, ctx) => {
    if (ctx.arena !== null) {
      const id = resolveArenaDynKeyId(ctx.arena, item.a ?? [], ctx.evalOpsFn);
      return arenaGetStrById(ctx.arena, id);
    }
    const k = evalOps(item.a ?? [], ctx);
    if (ctx.hasDirtyNumTempVar) {
      const nv = ctx.numTempVar[k];
      if (nv !== undefined) return numToCbsString(nv);
    }
    return ctx.tempVar[k] ?? "";
  },
  // 4: OP_SET_TEMPVAR_CONST
  (item, ctx) => {
    if (ctx.arena !== null) {
      const id = getOrAllocArenaId(ctx.arena, item.s1);
      if (!Number.isNaN(item.numVal)) {
        ctx.arena.numVals[id] = item.numVal;
        ctx.arena.slotGen[id] = ctx.arena.gen | 1;
      } else {
        arenaSetStrById(ctx.arena, id, item.s2);
      }
      return "";
    }
    ctx.tempVar[item.s1] = item.s2;
    if (ctx.hasDirtyNumTempVar) ctx.numTempVar[item.s1] = undefined;
    return "";
  },
  // 5: OP_SET_TEMPVAR
  (item, ctx) => {
    if (ctx.arena !== null) {
      assignArenaSlotOps(
        ctx.arena,
        getOrAllocArenaId(ctx.arena, item.s1),
        item.a ?? [],
        ctx,
      );
      return "";
    }
    assignTempVarOps(ctx, item.s1, item.a ?? []);
    return "";
  },
  // 6: OP_SET_TEMPVAR_DYN
  (item, ctx) => {
    if (ctx.arena !== null) {
      const dstId = resolveArenaDynKeyId(ctx.arena, item.a ?? [], ctx.evalOpsFn);
      if (item.calc !== null) {
        evalCalcIrToArena(item.calc, ctx, ctx.arena, dstId);
      } else {
        assignArenaSlotOps(ctx.arena, dstId, item.b ?? [], ctx);
      }
      return "";
    }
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
      ? evalCalcIrToString(item.calc, ctx)
      : evalDynamicCalc(evalOps(item.a ?? [], ctx), ctx),
  // 8: OP_EQUAL
  (item, ctx) => (evalEqualityOps(item.a ?? [], item.b ?? [], ctx) ? "1" : "0"),
  // 9: OP_NOTEQUAL
  (item, ctx) => (evalEqualityOps(item.a ?? [], item.b ?? [], ctx) ? "0" : "1"),
  // 10: OP_FLOOR
  (item, ctx) => numToCbsString(Math.floor(evalNumericArg(item, ctx))),
  // 11: OP_FIXNUM
  (item, ctx) =>
    evalNumericArg(item, ctx).toFixed(Number(evalOps(item.b ?? [], ctx))),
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
  (item, ctx) => (item.each !== null ? execEachOp(item.each, ctx, VM_EACH_HOOKS) : ""),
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
      if (ctx.arena !== null) {
        evalCalcIrToArena(
          item.calc,
          ctx,
          ctx.arena,
          getOrAllocArenaId(ctx.arena, item.s1),
        );
      } else {
        writeNumTempVar(ctx, item.s1, evalCalcIr(item.calc, ctx));
      }
    }
    return "";
  },
  // 23: OP_ABS
  (item, ctx) => numToCbsString(Math.abs(evalNumericArg(item, ctx))),
  // 24: OP_GETVAR
  (item, ctx) => {
    const key = item.a !== null ? evalOps(item.a, ctx) : item.s1;
    return ctx.host.getChatVar(key, ctx.matcherObj.chatTarget);
  },
  // 25: OP_SETVAR
  (item, ctx) => {
    const key = item.b !== null ? evalOps(item.a ?? [], ctx) : item.s1;
    const val = evalOps((item.b ?? item.a) ?? [], ctx);
    if (ctx.matcherObj.runVar) {
      ctx.host.setChatVar(key, val, ctx.matcherObj.chatTarget);
      return "";
    }
    return ctx.matcherObj.rmVar ? "" : `{{setvar::${key}::${val}}}`;
  },
];

/**
 * Evaluates a compiled op sequence and returns its concatenated string output.
 * 컴파일된 명령어 시퀀스를 평가해 이어 붙인 출력 문자열을 반환함.
 *
 * @param ops - Compiled op list. 컴파일된 명령어 목록.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @returns Concatenated output string. 이어 붙인 출력 문자열.
 */
function execWhenOpToBuf(meta: WhenMeta, ctx: CbsVmContext): void {
  const flags = evalWhenCondition(meta, ctx);
  const truthy = (flags & 1) !== 0;
  const keep = meta.keep || (flags & 2) !== 0;
  if (meta.isMultiline && !keep) {
    appendToHotCharBuf(execWhenOp(meta, ctx));
    return;
  }
  if (truthy) {
    evalOpsToBuf(meta.truthyOps, ctx);
    if (meta.falsyHasSideEffect) evalOpsDiscard(meta.falsyOps, ctx);
  } else {
    if (meta.truthyHasSideEffect) evalOpsDiscard(meta.truthyOps, ctx);
    evalOpsToBuf(meta.falsyOps, ctx);
  }
}

/**
 * Executes a single arena `settempvar` op (`4`, `5`, `6`, `22`) without going
 * through `OP_HANDLERS` or `appendToHotCharBuf`.
 * `OP_HANDLERS`나 `appendToHotCharBuf`를 거치지 않고 단일 아레나
 * `settempvar` 명령어(`4`, `5`, `6`, `22`)를 직접 실행함.
 *
 * @param item - IR instruction node. IR 명령어 노드.
 * @param arena - Active tempvar arena. 활성 임시 변수 아레나.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 */
function execArenaSetOp(
  item: IrNode,
  arena: CbsTempVarArena,
  ctx: CbsVmContext,
): void {
  const op = item.op;
  if (op === 4 /* OP_SET_TEMPVAR_CONST */) {
    const id = getOrAllocArenaId(arena, item.s1);
    if (!Number.isNaN(item.numVal)) {
      arena.numVals[id] = item.numVal;
      arena.slotGen[id] = arena.gen | 1;
    } else {
      arenaSetStrById(arena, id, item.s2);
    }
    return;
  }
  if (op === 22 /* OP_SET_TEMPVAR_CALC */) {
    if (item.calc !== null) {
      evalCalcIrToArena(item.calc, ctx, arena, getOrAllocArenaId(arena, item.s1));
    }
    return;
  }
  if (op === 5 /* OP_SET_TEMPVAR */) {
    assignArenaSlotOps(arena, getOrAllocArenaId(arena, item.s1), item.a ?? [], ctx);
    return;
  }
  const dstId = resolveArenaDynKeyId(arena, item.a ?? [], ctx.evalOpsFn);
  if (item.calc !== null) evalCalcIrToArena(item.calc, ctx, arena, dstId);
  else assignArenaSlotOps(arena, dstId, item.b ?? [], ctx);
}

/**
 * Checks whether `op` is one of the arena-accelerated `settempvar` opcodes.
 * `op`가 아레나 가속 대상 `settempvar` 연산 코드인지 확인함.
 *
 * @param op - Opcode number. 연산 코드 번호.
 * @returns `true` for `4`, `5`, `6`, `22`. `4`, `5`, `6`, `22`이면 `true`.
 */
function isArenaSetOp(op: number): boolean {
  return op === 4 || op === 5 || op === 6 || op === 22;
}

/**
 * Executes one IR node inside `evalOpsToBuf`, dispatching control flow, arena
 * `settempvar` ops, and text/handler outputs directly into `hotCharBuf`.
 * `evalOpsToBuf` 내부에서 IR 노드 하나를 실행해 제어 흐름, 아레나 `settempvar`,
 * 텍스트·핸들러 출력을 `hotCharBuf`로 직접 처리함.
 *
 * @param item - IR instruction node. IR 명령어 노드.
 * @param arena - Active arena or `null`. 활성 아레나 또는 `null`.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 */
function stepOpToBuf(
  item: IrNode,
  arena: CbsTempVarArena | null,
  ctx: CbsVmContext,
): void {
  const op = item.op;
  if (op === OP_TEXT) {
    appendToHotCharBuf(item.s1);
    return;
  }
  if (op === 15 /* OP_WHEN */ && item.when !== null) {
    execWhenOpToBuf(item.when, ctx);
    return;
  }
  if (op === 16 /* OP_EACH */ && item.each !== null) {
    execEachOpToBuf(item.each, ctx, VM_EACH_HOOKS);
    return;
  }
  if (arena !== null && isArenaSetOp(op)) {
    execArenaSetOp(item, arena, ctx);
    return;
  }
  appendToHotCharBuf(OP_HANDLERS[op](item, ctx));
}

function evalOpsToBuf(ops: IrNode[], ctx: CbsVmContext): void {
  const len = ops.length;
  const arena = ctx.arena;
  for (let i = 0; i < len; i++) {
    stepOpToBuf(ops[i], arena, ctx);
  }
}

/**
 * Evaluates a 2-op sequence without loop overhead or unnecessary empty `+`.
 * 루프 오버헤드와 불필요한 빈 문자열 `+` 없이 2개 명령어 시퀀스를 평가함.
 *
 * @param op0 - First IR node. 첫 번째 IR 노드.
 * @param op1 - Second IR node. 두 번째 IR 노드.
 * @param ctx - Active VM context. 활성 VM 컨텍스트.
 * @returns Concatenated string. 합쳐진 문자열.
 */
function evalTwoOps(op0: IrNode, op1: IrNode, ctx: CbsVmContext): string {
  const p0 = OP_HANDLERS[op0.op](op0, ctx);
  const p1 = OP_HANDLERS[op1.op](op1, ctx);
  if (p0.length === 0) return p1;
  if (p1.length === 0) return p0;
  return p0 + p1;
}

export function evalOps(ops: IrNode[], ctx: CbsVmContext): string {
  const len = ops.length;
  if (len === 0) return "";
  if (len === 1) return OP_HANDLERS[ops[0].op](ops[0], ctx);
  if (len === 2) return evalTwoOps(ops[0], ops[1], ctx);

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
    const res = execSlotOnlyArray(req.array, req.keep, ctx, VM_EACH_HOOKS);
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
  const res = execCompiledEachBody(req.array, meta, ctx, VM_EACH_HOOKS);
  flushNumTempVars(ctx);
  return res;
}

const SHARED_EMPTY_NUM_TEMPVAR: { [key: string]: number | undefined } = {};
const SHARED_EMPTY_DIRTY_KEYS: string[] = [];
const sharedSlotOnlyCache = new Map<string, SlotOnlyCachedEntry>();
const SLOT_ONLY_CACHE_MAX = 512;
const sharedHotSlots: { [key: string]: string } = {};
const sharedHotNumSlots: { [key: string]: number | undefined } = {};
let sharedHotVmCtx: CbsVmContext | null = null;
let sharedHotVmCtxInUse = false;

export type HotExecRequest = {
  prog: CompiledProgram;
  host: CbsRuntimeHost;
  matcherRuntime: CbsMatcherRuntime;
  matcherObj: matcherArg;
  fallbackParse: (text: string) => string;
};

/**
 * Obtains a reusable or freshly allocated `CbsVmContext` bound to `req` and `arena`.
 * `req`와 `arena`에 바인딩된 재사용 또는 신규 `CbsVmContext`를 반환함.
 *
 * @param req - Hot execution request. 핫 실행 요청.
 * @param arena - Borrowed tempvar arena. 대여한 임시 변수 아레나.
 * @param reuse - Whether the shared hot context can be reused. 공유 컨텍스트 재사용 가능 여부.
 * @returns Bound `CbsVmContext`. 바인딩된 `CbsVmContext`.
 */
function acquireHotVmCtx(
  req: HotExecRequest,
  arena: CbsTempVarArena,
  reuse: boolean,
): CbsVmContext {
  if (reuse && sharedHotVmCtx !== null) {
    sharedHotVmCtxInUse = true;
    const ctx = sharedHotVmCtx;
    ctx.host = req.host;
    ctx.matcherRuntime = req.matcherRuntime;
    ctx.arena = arena;
    ctx.matcherObj = req.matcherObj;
    ctx.fallbackParse = req.fallbackParse;
    return ctx;
  }
  const ctx: CbsVmContext = {
    host: req.host,
    matcherRuntime: req.matcherRuntime,
    arena,
    tempVar: {},
    numTempVar: SHARED_EMPTY_NUM_TEMPVAR,
    dirtyNumKeys: SHARED_EMPTY_DIRTY_KEYS,
    hasDirtyNumTempVar: false,
    matcherObj: req.matcherObj,
    compiledBlocks: compiledBlockCache,
    slotOnlyArrayCache: sharedSlotOnlyCache,
    slots: reuse ? sharedHotSlots : {},
    numSlots: reuse ? sharedHotNumSlots : {},
    evalOpsFn: (ops) => evalOps(ops, ctx),
    writeDynVarNumTo: (keyOps, target, idx) =>
      writeVmDynVarNumTo(keyOps, ctx, target, idx),
    fallbackParse: req.fallbackParse,
  };
  if (reuse) {
    sharedHotVmCtx = ctx;
    sharedHotVmCtxInUse = true;
  }
  return ctx;
}

/**
 * Reuses a single `CbsVmContext` for top-level hot template renders (falling
 * back to a fresh context on re-entrancy) to eliminate per-call object, Map,
 * and closure allocations.
 * 최상위 핫 템플릿 렌더에서 단일 `CbsVmContext`를 재사용(재진입 시 새 컨텍스트
 * 생성)해 호출당 객체·Map·클로저 할당을 제거함.
 *
 * @param req - Hot execution request. 핫 실행 요청.
 * @returns Rendered output string. 렌더링된 출력 문자열.
 */
export function execHotProgramDirect(req: HotExecRequest): string {
  const arena = borrowTempVarArena();
  if (sharedSlotOnlyCache.size >= SLOT_ONLY_CACHE_MAX) {
    sharedSlotOnlyCache.clear();
  }
  const reuse = !sharedHotVmCtxInUse;
  const ctx = acquireHotVmCtx(req, arena, reuse);
  const base = getHotCharLen();
  try {
    if (!req.prog.hasLoop) return evalOps(req.prog.ops, ctx);
    evalOpsToBuf(req.prog.ops, ctx);
    return decodeHotCharBuf(base);
  } finally {
    restoreHotCharLen(base);
    ctx.arena = null;
    if (reuse) sharedHotVmCtxInUse = false;
    releaseTempVarArena(arena);
  }
}
