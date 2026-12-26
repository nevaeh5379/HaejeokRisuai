import { calcCbsUntilClose, getLastCalcClosePos } from "../calc";
import type { JsonValue } from "../json";
import { numToCbsString } from "./cbsVm";

const OPEN_BRACE_CODE = 123; // '{'
const CLOSE_BRACE_CODE = 125; // '}'
const HASH_CODE = 35; // '#'

export type EachStreamFrame = {
  templateParts: string[] | null;
  rawBody: string;
  array: readonly JsonValue[];
  index: number;
  trimStartPending: boolean;
  trimEndLast: boolean;
};

/**
 * Renders one iteration of a streaming `#each` frame without allocating the
 * entire concatenated loop output up front.
 * 전체 루프 출력을 미리 이어 붙이지 않고 스트리밍 `#each` 프레임의 한 반복을 렌더링함.
 *
 * @param frame - Active `#each` stream frame. 활성 `#each` 스트림 프레임.
 * @returns Rendered chunk for the current entry. 현재 항목의 렌더링 청크.
 */
export function renderEachStreamChunk(frame: EachStreamFrame): string {
  const idx = frame.index;
  let chunk: string;
  if (frame.templateParts === null) {
    chunk = frame.rawBody;
  } else {
    const entry = frame.array[idx];
    const value = typeof entry === "string" ? entry : JSON.stringify(entry);
    const parts = frame.templateParts;
    chunk = parts.length === 2 ? parts[0] + value + parts[1] : parts.join(value);
  }
  if (frame.trimStartPending) {
    chunk = chunk.trimStart();
    if (chunk.length > 0) frame.trimStartPending = false;
  }
  if (idx === frame.array.length - 1 && frame.trimEndLast) {
    chunk = chunk.trimEnd();
  }
  return chunk;
}

/**
 * Finds the next `{` or `}` delimiter index in `da` starting at `start`.
 * `da`의 `start` 위치부터 다음 `{` 또는 `}` 구분자 인덱스를 찾음.
 *
 * @param da - Current input string. 현재 입력 문자열.
 * @param start - Starting offset. 시작 오프셋.
 * @returns Index of the next brace, or `-1`. 다음 중괄호 인덱스 또는 `-1`.
 */
export function findNextBrace(da: string, start: number): number {
  const len = da.length;
  for (let i = start; i < len; i++) {
    const code = da.charCodeAt(i);
    if (code === OPEN_BRACE_CODE || code === CLOSE_BRACE_CODE) return i;
  }
  return -1;
}

/**
 * Finds the next delimiter character index inside an open `{{...}}` or `{#...#}` tag.
 * 열린 `{{...}}` 또는 `{#...#}` 태그 안에서 다음 구분자 문자 인덱스를 찾음.
 *
 * @param da - Current input string. 현재 입력 문자열.
 * @param start - Starting offset. 시작 오프셋.
 * @param includeHash - Whether `#` should also be treated as a delimiter. `#`도 구분자로 볼지 여부.
 * @returns Index of the next delimiter, or `-1`. 다음 구분자 인덱스 또는 `-1`.
 */
export function findNextTagDelimiter(
  da: string,
  start: number,
  includeHash: boolean,
): number {
  if (!includeHash) return findNextBrace(da, start);
  const len = da.length;
  for (let i = start; i < len; i++) {
    const code = da.charCodeAt(i);
    if (
      code === OPEN_BRACE_CODE ||
      code === CLOSE_BRACE_CODE ||
      code === HASH_CODE
    ) {
      return i;
    }
  }
  return -1;
}

export type StreamFastSession = {
  da: string;
  pointer: number;
  legacyHashDepth: number;
  pureModeDepth: number;
  nested: string[];
  stackType: Uint8Array;
  tempVar: { [key: string]: string };
  numTempVar: { [key: string]: number | undefined } | null;
  hasDirtyNumTempVar: boolean;
};

/**
 * Checks whether a parent tag buffer `parent` is a `settempvar::KEY::` or
 * `settempvar:KEY:` prefix with a single key and no extra separator, returning
 * the extracted key name or `null`.
 * 상위 태그 버퍼 `parent`가 추가 구분자 없는 `settempvar::KEY::` 또는
 * `settempvar:KEY:` 접두사인지 확인해 키 이름을 반환하거나 `null`을 반환함.
 *
 * @param parent - Parent nested buffer string. 상위 중첩 버퍼 문자열.
 * @returns Key name, or `null`. 키 이름 또는 `null`.
 */
function extractPendingSetTempVarKey(parent: string): string | null {
  if (parent.charCodeAt(0) !== 115 /* 's' */ || !parent.startsWith("settempvar:")) {
    return null;
  }
  const isDouble = parent.charCodeAt(11) === 58 /* ':' */;
  const sep = isDouble ? "::" : ":";
  const keyStart = isDouble ? 12 : 11;
  const keyEnd = parent.length - sep.length;
  if (keyEnd <= keyStart || !parent.endsWith(sep)) return null;
  if (parent.indexOf(sep, keyStart) !== keyEnd) return null;
  return parent.slice(keyStart, keyEnd);
}

/**
 * Writes `value` directly into `session.tempVar` when the enclosing tag on
 * `session.nested` is `settempvar::KEY::` and is immediately closed by `}}`,
 * avoiding ConsString flattening and copying of large values (e.g. `{{a::...}}`).
 * 상위 중첩 태그가 `settempvar::KEY::`이고 바로 `}}`로 닫힐 때 큰 값의
 * ConsString 평탄화·복사를 피하며 `session.tempVar`에 직접 기록함.
 *
 * @param session - Stream fast session. 스트림 패스트 세션.
 * @param value - Evaluated child tag value. 평가된 자식 태그 값.
 * @returns `true` if the enclosing `settempvar` was closed directly. 상위 `settempvar`를 직접 닫았으면 `true`.
 */
export function tryCommitEnclosingSetTempVar(
  session: StreamFastSession,
  value: string,
): boolean {
  const depth = session.nested.length;
  if (depth <= 1 || session.stackType[depth] !== 1) return false;
  const nextPos = session.pointer + 1;
  if (!isDoubleCloseAt(session.da, nextPos)) return false;
  const parent = session.nested[depth - 1];
  const key = extractPendingSetTempVarKey(parent);
  if (key === null) return false;
  const sep = parent.charCodeAt(11) === 58 ? "::" : ":";
  const extraSep = value.indexOf(sep);
  session.tempVar[key] = extraSep === -1 ? value : value.slice(0, extraSep);
  if (session.hasDirtyNumTempVar && session.numTempVar !== null) {
    session.numTempVar[key] = undefined;
  }
  session.nested.pop();
  session.pointer = nextPos + 1;
  return true;
}

/**
 * Flushes deferred numeric temporary variables on `session` into `session.tempVar`.
 * `session`에 지연 보관된 숫자 임시 변수를 `session.tempVar`에 반영함.
 *
 * @param session - Stream fast session. 스트림 패스트 세션.
 */
export function flushSessionNumTempVars(session: StreamFastSession): void {
  if (!session.hasDirtyNumTempVar || session.numTempVar === null) return;
  const nums = session.numTempVar;
  const str = session.tempVar;
  for (const key in nums) {
    const v = nums[key];
    if (v !== undefined) {
      str[key] = numToCbsString(v);
      nums[key] = undefined;
    }
  }
  session.hasDirtyNumTempVar = false;
}

/**
 * Checks whether a flat leaf tag starting with `t`, `g`, `c`, or `s` is pure.
 * `t`, `g`, `c`, `s`로 시작하는 단순 리프 태그가 순수 태그인지 확인함.
 *
 * @param da - Current input string. 현재 입력 문자열.
 * @param body - Tag body start offset. 태그 본문 시작 오프셋.
 * @param c0 - First character code. 첫 문자 코드.
 * @returns `true` if guaranteed pure. 부수효과가 없으면 `true`.
 */
function isPureNamedTag(da: string, body: number, c0: number): boolean {
  if (c0 === 116 /* 't' */) return da.startsWith("tempvar:", body);
  if (c0 === 99 /* 'c' */) return da.startsWith("calc:", body);
  if (c0 === 115 /* 's' */) return da.startsWith("slot::", body);
  if (c0 !== 103 /* 'g' */) return false;
  return (
    da.startsWith("gettempvar:", body) ||
    da.startsWith("getvar:", body) ||
    da.startsWith("getglobalvar:", body)
  );
}

/**
 * Checks whether a flat leaf tag `da[body..end)` is guaranteed to be free of
 * side effects so a falsy `#when` body containing only such tags can be skipped.
 * 단순 리프 태그 `da[body..end)`가 부수효과가 전혀 없음을 보장할 수 있는지
 * 확인해 거짓 `#when` 본문을 안전하게 건너뛸 수 있게 함.
 *
 * @param da - Current input string. 현재 입력 문자열.
 * @param body - Tag body start offset. 태그 본문 시작 오프셋.
 * @param end - Exclusive tag body end offset. 태그 본문 끝 오프셋.
 * @returns `true` if guaranteed pure. 부수효과 없음이 보장되면 `true`.
 */
function isGuaranteedPureTagSlice(
  da: string,
  body: number,
  end: number,
): boolean {
  const c0 = da.charCodeAt(body);
  if (isPureNamedTag(da, body, c0)) return true;
  if (c0 === 63 /* '?' */ && da.charCodeAt(body + 1) === 32 /* ' ' */) {
    return true;
  }
  if (c0 === 47 /* '/' */ && da.charCodeAt(body + 1) === 47 /* '/' */) {
    return true;
  }
  const tagLen = end - body;
  if (tagLen === 4) {
    return da.startsWith("user", body) || da.startsWith("char", body);
  }
  return tagLen === 3 && da.startsWith("bot", body);
}

/**
 * Checks whether `da[idx..idx+2)` is a closing `}}` delimiter.
 * `da[idx..idx+2)`가 닫는 `}}` 구분자인지 확인함.
 *
 * @param da - Current input string. 현재 입력 문자열.
 * @param idx - Candidate offset. 후보 오프셋.
 * @returns `true` when `idx` points to `}}`. `idx`가 `}}`를 가리키면 `true`.
 */
function isDoubleCloseAt(da: string, idx: number): boolean {
  return (
    idx !== -1 &&
    da.charCodeAt(idx) === CLOSE_BRACE_CODE &&
    da.charCodeAt(idx + 1) === CLOSE_BRACE_CODE
  );
}

/**
 * Advances one `{{...}}` tag encountered inside `trySkipPureFalsyWhenBody`.
 * `trySkipPureFalsyWhenBody` 내부에서 만난 `{{...}}` 태그 하나를 처리함.
 *
 * @param da - Current input string. 현재 입력 문자열.
 * @param body - Offset right after `{{`. `{{` 직후 오프셋.
 * @returns Negative end offset `-(close+2)` when closing tag matched, positive next offset to continue, or `0` to abort.
 */
function stepFalsyWhenTag(da: string, body: number): number {
  const c0 = da.charCodeAt(body);
  if (c0 === 47 /* '/' */ && da.charCodeAt(body + 1) !== 47) {
    const close = findNextBrace(da, body + 1);
    return isDoubleCloseAt(da, close) ? -(close + 2) : 0;
  }
  if (c0 === HASH_CODE || c0 === 58 /* ':' */) return 0;
  const close = findNextBrace(da, body);
  if (!isDoubleCloseAt(da, close)) return 0;
  return isGuaranteedPureTagSlice(da, body, close) ? close + 2 : 0;
}

/**
 * Scans a falsy `#when` block body starting at `start` to find its closing tag
 * without allocating any strings, returning the offset immediately after `}}`
 * only when the body has no `{{:else}}`, no nested blocks, and no side effects.
 * 문자열 할당 없이 `start`부터 거짓 `#when` 블록 본문을 스캔해 `{{:else}}`,
 * 중첩 블록, 부수효과가 전혀 없을 때만 닫기 태그 직후 오프셋을 반환함.
 *
 * @param da - Current input string. 현재 입력 문자열.
 * @param start - Offset immediately after opening `{{#when...}}`. 여는 `{{#when...}}` 직후 오프셋.
 * @returns Offset immediately after `{{/when}}`, or `-1` to evaluate normally. 닫기 태그 직후 오프셋 또는 `-1`.
 */
export function trySkipPureFalsyWhenBody(da: string, start: number): number {
  let pos = start;
  const len = da.length;
  while (pos < len) {
    const open = da.indexOf("{", pos);
    if (open === -1) return -1;
    const next = da.charCodeAt(open + 1);
    if (next === HASH_CODE) return -1;
    if (next !== OPEN_BRACE_CODE) {
      pos = open + 1;
      continue;
    }
    const step = stepFalsyWhenTag(da, open + 2);
    if (step === 0) return -1;
    if (step < 0) return -step;
    pos = step;
  }
  return -1;
}

/**
 * Checks whether `da[delimIdx..delimIdx+4)` starts a `{{? ` calc tag.
 * `da[delimIdx..delimIdx+4)`가 `{{? ` 수식 태그로 시작하는지 확인함.
 *
 * @param da - Current input string. 현재 입력 문자열.
 * @param delimIdx - Offset of nested `{{`. 중첩 `{{` 오프셋.
 * @returns `true` if `{{? ` starts at `delimIdx`. `{{? `로 시작하면 `true`.
 */
function isNestedCalcStart(da: string, delimIdx: number): boolean {
  return (
    da.charCodeAt(delimIdx + 2) === 63 /* '?' */ &&
    da.charCodeAt(delimIdx + 3) === 32 /* ' ' */
  );
}

/**
 * Evaluates a nested `{{? EXPR}}}}` (inner calc closed immediately by outer
 * `}}`), returning the numeric value or `NaN` on bailout.
 * 바깥 `}}`로 즉시 닫히는 중첩 `{{? EXPR}}}}`를 평가해 숫자 값 또는 폴백
 * 신호 `NaN`을 반환함.
 *
 * @param session - Stream fast session. 스트림 패스트 세션.
 * @param da - Current input string. 현재 입력 문자열.
 * @param delimIdx - Offset of inner `{{? `. 안쪽 `{{? ` 오프셋.
 * @returns Finite number, or `NaN` on bailout. 숫자 또는 `NaN`.
 */
function evalInnerCalcBeforeOuterClose(
  session: StreamFastSession,
  da: string,
  delimIdx: number,
): number {
  if (!isNestedCalcStart(da, delimIdx)) return Number.NaN;
  const val = calcCbsUntilClose(
    da,
    delimIdx + 4,
    session.tempVar,
    session.hasDirtyNumTempVar ? session.numTempVar : null,
  );
  if (Number.isNaN(val)) return Number.NaN;
  return isDoubleCloseAt(da, getLastCalcClosePos() + 2) ? val : Number.NaN;
}

/**
 * Evaluates a nested `{{settempvar::KEY::{{? EXPR}}}}` tag directly into
 * `session.numTempVar` without allocating intermediate strings or stack frames.
 * 중첩 `{{settempvar::KEY::{{? EXPR}}}}` 태그를 중간 문자열이나 스택 프레임
 * 할당 없이 `session.numTempVar`에 직접 평가함.
 *
 * @param session - Stream fast session. 스트림 패스트 세션.
 * @param da - Current input string. 현재 입력 문자열.
 * @param bodyStart - Offset immediately after outer `{{`. 바깥 `{{` 직후 오프셋.
 * @param delimIdx - Offset of the nested `{{`. 중첩 `{{` 오프셋.
 * @returns `true` if handled directly. 직접 처리되었으면 `true`.
 */
function tryEvalNestedSetTempVarCalc(
  session: StreamFastSession,
  da: string,
  bodyStart: number,
  delimIdx: number,
): boolean {
  const isDouble = da.charCodeAt(bodyStart + 11) === 58 /* ':' */;
  const keyStart = bodyStart + (isDouble ? 12 : 11);
  const sep = isDouble ? "::" : ":";
  const keyEnd = delimIdx - sep.length;
  if (keyEnd <= keyStart || da.indexOf(sep, keyStart) !== keyEnd) {
    return false;
  }
  const val = evalInnerCalcBeforeOuterClose(session, da, delimIdx);
  if (Number.isNaN(val)) return false;
  const key = da.slice(keyStart, keyEnd);
  session.numTempVar ??= {};
  session.numTempVar[key] = val;
  session.hasDirtyNumTempVar = true;
  session.pointer = getLastCalcClosePos() + 4;
  return true;
}

export const NESTED_NONE = 0;
export const NESTED_HANDLED = 1;
export const NESTED_CHUNK = 2;
export const NESTED_WHEN_TRUE = 3;
export const NESTED_WHEN_FALSE = 4;

let lastNestedChunk = "";

/**
 * Returns the string chunk produced by the most recent `NESTED_CHUNK` result.
 * 직전 `NESTED_CHUNK` 결과가 생성한 문자열 청크를 반환함.
 *
 * @returns Evaluated chunk text. 평가된 청크 텍스트.
 */
export function getLastNestedChunk(): string {
  return lastNestedChunk;
}

/**
 * Evaluates a nested `{{#when::{{? EXPR}}}}` header directly and skips the
 * body immediately when falsy and provably side-effect-free.
 * 중첩 `{{#when::{{? EXPR}}}}` 헤더를 직접 평가하며, 거짓이고 부수효과가
 * 없음이 보장되면 본문을 즉시 건너뜀.
 *
 * @param session - Stream fast session. 스트림 패스트 세션.
 * @param da - Current input string. 현재 입력 문자열.
 * @param bodyStart - Offset immediately after outer `{{`. 바깥 `{{` 직후 오프셋.
 * @param delimIdx - Offset of the nested `{{`. 중첩 `{{` 오프셋.
 * @returns Dispatch status code (`NESTED_*`). 디스패치 상태 코드(`NESTED_*`).
 */
function tryEvalNestedWhenCalc(
  session: StreamFastSession,
  da: string,
  bodyStart: number,
  delimIdx: number,
): number {
  if (delimIdx !== bodyStart + 7) return NESTED_NONE;
  const val = evalInnerCalcBeforeOuterClose(session, da, delimIdx);
  if (Number.isNaN(val)) return NESTED_NONE;
  const afterHeader = getLastCalcClosePos() + 4;
  if (val !== 1) {
    const skipEnd = trySkipPureFalsyWhenBody(da, afterHeader);
    if (skipEnd !== -1) {
      session.pointer = skipEnd;
      return NESTED_HANDLED;
    }
  }
  session.pointer = afterHeader;
  return val === 1 ? NESTED_WHEN_TRUE : NESTED_WHEN_FALSE;
}

/**
 * Evaluates a nested `{{? EXPR}}` tag directly via `calcCbsUntilClose`.
 * `calcCbsUntilClose`를 통해 중첩 `{{? EXPR}}` 태그를 직접 평가함.
 *
 * @param session - Stream fast session. 스트림 패스트 세션.
 * @param da - Current input string. 현재 입력 문자열.
 * @param bodyStart - Offset right after `{{`. `{{` 직후 오프셋.
 * @returns Dispatch status code (`NESTED_*`). 디스패치 상태 코드(`NESTED_*`).
 */
function tryEvalNestedCalcTag(
  session: StreamFastSession,
  da: string,
  bodyStart: number,
): number {
  if (da.charCodeAt(bodyStart + 1) !== 32 /* ' ' */) return NESTED_NONE;
  const val = calcCbsUntilClose(
    da,
    bodyStart + 2,
    session.tempVar,
    session.hasDirtyNumTempVar ? session.numTempVar : null,
  );
  if (Number.isNaN(val)) return NESTED_NONE;
  session.pointer = getLastCalcClosePos() + 2;
  lastNestedChunk = numToCbsString(val);
  return NESTED_CHUNK;
}

/**
 * Attempts direct zero-copy evaluation of hot nested `{{...}}` constructs
 * (`{{? ...}}`, `{{settempvar::k::{{? ...}}}}`, `{{#when::{{? ...}}}}`).
 * 고빈도 중첩 `{{...}}` 구문(`{{? ...}}`, `{{settempvar::k::{{? ...}}}}`,
 * `{{#when::{{? ...}}}}`)의 제로카피 직접 평가를 시도함.
 *
 * @param session - Stream fast session. 스트림 패스트 세션.
 * @param da - Current input string. 현재 입력 문자열.
 * @param bodyStart - Offset immediately after outer `{{`. 바깥 `{{` 직후 오프셋.
 * @param delimIdx - Offset of the nested `{{`. 중첩 `{{` 오프셋.
 * @returns Dispatch status code (`NESTED_*`). 디스패치 상태 코드(`NESTED_*`).
 */
export function tryEvalNestedDoubleCurly(
  session: StreamFastSession,
  da: string,
  bodyStart: number,
  delimIdx: number,
): number {
  if (session.pureModeDepth > 0 || session.legacyHashDepth > 0) {
    return NESTED_NONE;
  }
  const c0 = da.charCodeAt(bodyStart);
  if (c0 === 115 /* 's' */ && da.startsWith("settempvar:", bodyStart)) {
    return tryEvalNestedSetTempVarCalc(session, da, bodyStart, delimIdx)
      ? NESTED_HANDLED
      : NESTED_NONE;
  }
  if (c0 === HASH_CODE && da.startsWith("#when::", bodyStart)) {
    return tryEvalNestedWhenCalc(session, da, bodyStart, delimIdx);
  }
  if (c0 === 63 /* '?' */) return tryEvalNestedCalcTag(session, da, bodyStart);
  return NESTED_NONE;
}
