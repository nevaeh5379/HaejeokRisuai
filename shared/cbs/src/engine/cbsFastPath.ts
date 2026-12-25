import type { JsonValue } from "../json";
import { calcString, calcStringRange } from "../calc";
import { substituteCalcVarsWithReader } from "../calcVars";
import type { matcherArg } from "../types";
import { makeArray, parseArray } from "../utils";
import { numToCbsString } from "./cbsVm";
import { resolveCbsCharacterName, type CbsRuntimeHost } from "./host";

const EACH_ARRAY_CACHE_MAX_ENTRIES = 256;
const EACH_ARRAY_CACHE_MAX_LEN = 16384;
const EACH_ARRAY_CACHE_MAX_BYTES = 262144;
const eachArrayCache = new Map<string, readonly JsonValue[]>();
let eachArrayCacheBytes = 0;

/**
 * Minimal session interface required by CBS fast-path evaluators.
 * CBS 패스트패스 평가기가 필요로 하는 최소 세션 인터페이스.
 */
export type FastPathSession = {
  host: CbsRuntimeHost;
  tempVar: { [key: string]: string };
  numTempVar: { [key: string]: number | undefined } | null;
  hasDirtyNumTempVar: boolean;
  pureModeDepth: number;
  consistantChar: boolean;
  chara: matcherArg["chara"];
  chatTarget: matcherArg["chatTarget"];
};

/**
 * Parses an `#each` source array with a small bounded read-only cache so
 * repeated loop iterations over identical JSON/section-delimited literals
 * skip redundant `JSON.parse` work while capping memory usage.
 * `#each` 대상 배열을 소형 크기 제한 읽기 전용 캐시로 파싱하여 동일한 배열
 * 리터럴에 대한 반복 루프에서 중복 `JSON.parse`를 건너뛰고 메모리 사용량을 제한함.
 *
 * @param arrayText - Raw array literal text. 원본 배열 리터럴 텍스트.
 * @returns Parsed read-only array entries. 파싱된 읽기 전용 배열 항목.
 */
export function parseEachArrayCached(arrayText: string): readonly JsonValue[] {
  if (arrayText.length > EACH_ARRAY_CACHE_MAX_LEN) {
    return parseArray(arrayText);
  }
  const cached = eachArrayCache.get(arrayText);
  if (cached !== undefined) return cached;
  const parsed = parseArray(arrayText);
  const cost = arrayText.length;
  while (
    eachArrayCache.size > 0 &&
    (eachArrayCache.size >= EACH_ARRAY_CACHE_MAX_ENTRIES ||
      eachArrayCacheBytes + cost > EACH_ARRAY_CACHE_MAX_BYTES)
  ) {
    const oldest = eachArrayCache.keys().next().value;
    if (oldest === undefined) break;
    eachArrayCache.delete(oldest);
    eachArrayCacheBytes -= oldest.length;
  }
  eachArrayCache.set(arrayText, parsed);
  eachArrayCacheBytes += cost;
  return parsed;
}

/**
 * Serializes one `#each` array entry to string form.
 * `#each` 배열 항목 하나를 문자열로 직렬화함.
 *
 * @param entry - JSON array entry. JSON 배열 항목.
 * @returns String representation. 문자열 표현.
 */
function stringifyEachEntry(entry: JsonValue): string {
  return typeof entry === "string" ? entry : JSON.stringify(entry);
}

/**
 * Renders an `#each` block whose body is exactly the slot token (`{{slot::x}}`).
 * 본문이 정확히 슬롯 토큰(`{{slot::x}}`)인 `#each` 블록을 렌더링함.
 *
 * @param array - Parsed array entries. 파싱된 배열 항목.
 * @returns Concatenated stringified entries. 직렬화된 항목들을 이어 붙인 문자열.
 */
function renderSlotOnlyEach(array: readonly JsonValue[]): string {
  const len = array.length;
  if (len === 1) return stringifyEachEntry(array[0]);
  const parts = new Array<string>(len);
  for (let i = 0; i < len; i++) {
    parts[i] = stringifyEachEntry(array[i]);
  }
  return parts.join("");
}

/**
 * Renders the `#each` block body for all array entries using a pre-split template.
 * 미리 분할된 템플릿을 사용해 배열의 모든 항목에 대해 `#each` 블록 본문을 렌더링함.
 *
 * @param matchResult - Block body template. 블록 본문 템플릿.
 * @param slotToken - Slot placeholder string. 슬롯 플레이스홀더 문자열.
 * @param array - Parsed array entries. 파싱된 배열 항목.
 * @returns Concatenated expanded body. 이어 붙인 확장 본문.
 */
export function renderEachTemplate(
  matchResult: string,
  slotToken: string,
  array: readonly JsonValue[],
): string {
  const len = array.length;
  if (matchResult === slotToken) return renderSlotOnlyEach(array);
  if (!matchResult.includes(slotToken)) return matchResult.repeat(len);

  const templateParts = matchResult.split(slotToken);
  const parts = new Array<string>(len);
  if (templateParts.length === 2) {
    const prefix = templateParts[0];
    const suffix = templateParts[1];
    for (let i = 0; i < len; i++) {
      parts[i] = prefix + stringifyEachEntry(array[i]) + suffix;
    }
    return parts.join("");
  }
  for (let i = 0; i < len; i++) {
    parts[i] = templateParts.join(stringifyEachEntry(array[i]));
  }
  return parts.join("");
}

/**
 * Reads a temporary variable from `dat` starting at `keyStart` and returns its
 * value (or `""` if missing).
 * `dat`의 `keyStart` 위치에서 임시 변수 이름을 읽어 값을 반환함(없으면 `""`).
 *
 * @param tempVar - Session temporary variable map. 세션 임시 변수 맵.
 * @param dat - Statement content. 문 내용.
 * @param colonPos - Index of the first `:`. 첫 `:`의 인덱스.
 * @returns Variable value or empty string. 변수 값 또는 빈 문자열.
 */
function readFastTempVarAt(
  tempVar: { [key: string]: string },
  dat: string,
  colonPos: number,
): string {
  const isDouble = dat.charCodeAt(colonPos + 1) === 58 /* ':' */;
  const keyStart = colonPos + (isDouble ? 2 : 1);
  const sep = isDouble ? "::" : ":";
  const extraSep = dat.indexOf(sep, keyStart);
  const key = extraSep === -1 ? dat.slice(keyStart) : dat.slice(keyStart, extraSep);
  return tempVar[key] ?? "";
}

/**
 * Sets a temporary variable on `tempVar` from a `settempvar` tag.
 * `settempvar` 태그에서 `tempVar`에 임시 변수를 설정함.
 *
 * @param tempVar - Session temporary variable map. 세션 임시 변수 맵.
 * @param dat - Statement content. 문 내용.
 * @returns `true` when handled inline. 인라인 처리되었으면 `true`.
 */
function writeFastSetTempVar(
  tempVar: { [key: string]: string },
  dat: string,
): boolean {
  const isDouble = dat.charCodeAt(11) === 58 /* ':' */;
  const keyStart = isDouble ? 12 : 11;
  const sep = isDouble ? "::" : ":";
  const sep1 = dat.indexOf(sep, keyStart);
  if (sep1 === -1) return false;
  const valStart = sep1 + sep.length;
  const sep2 = dat.indexOf(sep, valStart);
  const val = sep2 === -1 ? dat.slice(valStart) : dat.slice(valStart, sep2);
  tempVar[dat.slice(keyStart, sep1)] = val;
  return true;
}

/**
 * Extracts the first argument after a single (`:`) or double (`::`) colon
 * separator at `colonPos`.
 * `colonPos` 위치의 단일(`:`) 또는 이중(`::`) 콜론 뒤 첫 번째 인자를 추출함.
 *
 * @param dat - Statement content. 문 내용.
 * @param colonPos - Index of the first `:`. 첫 `:`의 인덱스.
 * @returns First argument string. 첫 번째 인자 문자열.
 */
function readFirstColonArg(dat: string, colonPos: number): string {
  const isDouble = dat.charCodeAt(colonPos + 1) === 58 /* ':' */;
  const argStart = colonPos + (isDouble ? 2 : 1);
  const sep = isDouble ? "::" : ":";
  const nextSep = dat.indexOf(sep, argStart);
  return nextSep === -1 ? dat.slice(argStart) : dat.slice(argStart, nextSep);
}

/**
 * Evaluates `equal`, `notequal`, or `not_equal` for both `::` and `:` syntax.
 * `::` 및 `:` 문법 모두에 대해 `equal`, `notequal`, `not_equal`을 평가함.
 *
 * @param dat - Raw tag content. 원본 태그 내용.
 * @param colonPos - Index of the first `:`. 첫 `:`의 인덱스.
 * @param invert - `true` for `notequal`, `false` for `equal`. `notequal`이면 `true`, `equal`이면 `false`.
 * @returns `"1"` or `"0"`. `"1"` 또는 `"0"`.
 */
function evalFastEqualityAt(
  dat: string,
  colonPos: number,
  invert: boolean,
): string {
  const isDouble = dat.charCodeAt(colonPos + 1) === 58 /* ':' */;
  const sep = isDouble ? "::" : ":";
  const argStart = colonPos + (isDouble ? 2 : 1);
  const sep1 = dat.indexOf(sep, argStart);
  if (sep1 === -1) return invert ? "1" : "0";
  const rhsStart = sep1 + sep.length;
  const sep2 = dat.indexOf(sep, rhsStart);
  const lhs = dat.slice(argStart, sep1);
  const rhs = sep2 === -1 ? dat.slice(rhsStart) : dat.slice(rhsStart, sep2);
  return (lhs === rhs) !== invert ? "1" : "0";
}

/**
 * Evaluates a `{{? ...}}` or `{{calc:...}}` expression inline.
 * `{{? ...}}` 또는 `{{calc:...}}` 수식을 인라인으로 평가함.
 *
 * @param matcherObj - Matcher context. 매처 컨텍스트.
 * @param expr - Raw expression string. 원본 수식 문자열.
 * @returns Evaluated string, or `null` on error. 평가된 문자열이며 오류 시 `null`.
 */
function evalFastCalcRange(
  host: CbsRuntimeHost,
  matcherObj: matcherArg,
  dat: string,
  exprStart: number,
): string | null {
  try {
    const exprEnd = dat.length;
    if (!hasSigilInRange(dat, exprStart, exprEnd)) {
      return numToCbsString(calcStringRange(dat, exprStart, exprEnd));
    }
    return numToCbsString(
      calcString(
        substituteCalcVarsWithReader(dat.slice(exprStart, exprEnd), {
          getChatVar: (name) => host.getChatVar(name, matcherObj.chatTarget),
          getGlobalChatVar: (name) =>
            host.getGlobalChatVar(name, matcherObj.chatTarget),
        }),
      ),
    );
  } catch {
    return null;
  }
}

/**
 * Evaluates a `{{calc:...}}` tag inline without allocating closures when no
 * `$`/`@` sigil is present.
 * `$`/`@` 기호가 없을 때 클로저 할당 없이 `{{calc:...}}` 태그를 인라인 평가함.
 *
 * @param host - Active CBS runtime host. 활성 CBS 런타임 호스트.
 * @param matcherObj - Matcher context. 매처 컨텍스트.
 * @param dat - Full `calc:...` tag body. 전체 `calc:...` 태그 본문.
 * @returns Evaluated numeric string, or `null` on error. 평가된 숫자 문자열 또는 `null`.
 */
function evalFastCalcTag(
  host: CbsRuntimeHost,
  matcherObj: matcherArg,
  dat: string,
): string | null {
  const isDouble = dat.charCodeAt(5) === 58 /* ':' */;
  const argStart = isDouble ? 6 : 5;
  const sep = isDouble ? "::" : ":";
  const nextSep = dat.indexOf(sep, argStart);
  if (nextSep === -1) return evalFastCalcRange(host, matcherObj, dat, argStart);
  return evalFastCalcRange(host, matcherObj, dat.slice(0, nextSep), argStart);
}

/**
 * Evaluates `tempvar`, `gettempvar`, and `settempvar` inline.
 * `tempvar`, `gettempvar`, `settempvar`를 인라인으로 평가함.
 *
 * @param tempVar - Session temporary variable map. 세션 임시 변수 맵.
 * @param dat - Statement content. 문 내용.
 * @param firstCode - First char code of `dat`. `dat`의 첫 문자 코드.
 * @returns Replacement string when handled, or `null` to fall back. 처리되면 치환 문자열, 폴백이면 `null`.
 */
function evalFastTempVarTag(
  tempVar: { [key: string]: string },
  dat: string,
  firstCode: number,
): string | null {
  if (firstCode === 116 /* 't' */ && dat.startsWith("tempvar:")) {
    return readFastTempVarAt(tempVar, dat, 7);
  }
  if (firstCode === 115 /* 's' */ && dat.startsWith("settempvar:")) {
    return writeFastSetTempVar(tempVar, dat) ? "" : null;
  }
  if (firstCode === 103 /* 'g' */ && dat.startsWith("gettempvar:")) {
    return readFastTempVarAt(tempVar, dat, 10);
  }
  return null;
}

/**
 * Evaluates `equal`, `notequal`, and `not_equal` inline.
 * `equal`, `notequal`, `not_equal`을 인라인으로 평가함.
 *
 * @param dat - Statement content. 문 내용.
 * @param firstCode - First char code of `dat`. `dat`의 첫 문자 코드.
 * @returns `"1"`, `"0"`, or `null`. `"1"`, `"0"`, 또는 `null`.
 */
function evalFastLogicTag(dat: string, firstCode: number): string | null {
  if (firstCode === 101 /* 'e' */ && dat.startsWith("equal:")) {
    return evalFastEqualityAt(dat, 5, false);
  }
  if (firstCode === 110 /* 'n' */ && dat.startsWith("notequal:")) {
    return evalFastEqualityAt(dat, 8, true);
  }
  if (firstCode === 110 /* 'n' */ && dat.startsWith("not_equal:")) {
    return evalFastEqualityAt(dat, 9, true);
  }
  return null;
}

/**
 * Resolves the active character display name without going through `matcher()`.
 * `matcher()`를 거치지 않고 현재 활성 캐릭터의 표시 이름을 결정함.
 *
 * @param matcherObj - Matcher context. 매처 컨텍스트.
 * @returns Character name or `"botname"`. 캐릭터 이름 또는 `"botname"`.
 */
function resolveFastCharName(
  host: CbsRuntimeHost,
  matcherObj: matcherArg,
): string {
  return resolveCbsCharacterName(
    host,
    matcherObj.consistantChar,
    matcherObj.chara,
  );
}

/**
 * Evaluates `{{join:...}}` inline for both `::` and `:` syntax.
 * `::` 및 `:` 문법 모두에 대해 `{{join:...}}`을 인라인 평가함.
 *
 * @param dat - Statement content. 문 내용.
 * @returns Joined string. 합쳐진 문자열.
 */
function evalFastJoin(dat: string): string {
  const isDouble = dat.charCodeAt(5) === 58 /* ':' */;
  const sep = isDouble ? "::" : ":";
  const argStart = isDouble ? 6 : 5;
  const sep1 = dat.indexOf(sep, argStart);
  if (sep1 === -1) return parseEachArrayCached(dat.slice(argStart)).join();
  const delimStart = sep1 + sep.length;
  const sep2 = dat.indexOf(sep, delimStart);
  const delim =
    sep2 === -1 ? dat.slice(delimStart) : dat.slice(delimStart, sep2);
  return parseEachArrayCached(dat.slice(argStart, sep1)).join(delim);
}

/**
 * Evaluates `{{arrayelement:...}}` inline for both `::` and `:` syntax.
 * `::` 및 `:` 문법 모두에 대해 `{{arrayelement:...}}`을 인라인 평가함.
 *
 * @param dat - Statement content. 문 내용.
 * @returns Element string or `"null"`. 원소 문자열 또는 `"null"`.
 */
function evalFastArrayElement(dat: string): string {
  const isDouble = dat.charCodeAt(13) === 58 /* ':' */;
  const sep = isDouble ? "::" : ":";
  const argStart = isDouble ? 14 : 13;
  const sep1 = dat.indexOf(sep, argStart);
  if (sep1 === -1) return "null";
  const idxStart = sep1 + sep.length;
  const sep2 = dat.indexOf(sep, idxStart);
  const idxStr = sep2 === -1 ? dat.slice(idxStart) : dat.slice(idxStart, sep2);
  const element =
    parseEachArrayCached(dat.slice(argStart, sep1)).at(Number(idxStr)) ?? "null";
  return typeof element === "object"
    ? JSON.stringify(element)
    : String(element);
}

/**
 * Evaluates `user`, `char`, `bot`, `join`, and `arrayelement` inline.
 * `user`, `char`, `bot`, `join`, `arrayelement`를 인라인 평가함.
 *
 * @param matcherObj - Matcher context. 매처 컨텍스트.
 * @param dat - Statement content. 문 내용.
 * @param firstCode - First char code of `dat`. `dat`의 첫 문자 코드.
 * @returns Replacement string when handled, or `null`. 처리되면 치환 문자열, 아니면 `null`.
 */
function evalFastIdentityOrCollectionTag(
  host: CbsRuntimeHost,
  matcherObj: matcherArg,
  dat: string,
  firstCode: number,
): string | null {
  if (dat === "user") {
    return matcherObj.consistantChar
      ? "username"
      : host.getUserName(matcherObj.chatTarget);
  }
  if (dat === "char" || dat === "bot") {
    return resolveFastCharName(host, matcherObj);
  }
  if (firstCode === 106 /* 'j' */ && dat.startsWith("join:")) {
    return evalFastJoin(dat);
  }
  if (firstCode === 97 /* 'a' */ && dat.startsWith("arrayelement:")) {
    return evalFastArrayElement(dat);
  }
  return null;
}

/**
 * Evaluates secondary hot CBS expressions (`calc`, `floor`, `a`, `equal`,
 * `notequal`, `user`, `char`, `bot`, `join`, `arrayelement`) inline.
 * 보조 고빈도 CBS 식을 인라인으로 평가함.
 *
 * @param host - Active CBS runtime host. 활성 CBS 런타임 호스트.
 * @param matcherObj - Matcher context. 매처 컨텍스트.
 * @param dat - Statement content. 문 내용.
 * @param firstCode - First char code of `dat`. `dat`의 첫 문자 코드.
 * @returns Replacement string when handled, or `null` to fall back. 처리되면 치환 문자열, 폴백이면 `null`.
 */
/**
 * Evaluates a `{{a:...}}` / `{{a::...}}` array literal inline, skipping
 * `.split()` when the array has a single element.
 * 단일 원소 배열에서는 `.split()`을 건너뛰며 `{{a:...}}` / `{{a::...}}` 배열
 * 리터럴을 인라인 평가함.
 *
 * @param dat - Full `a:...` tag body. 전체 `a:...` 태그 본문.
 * @returns Serialized JSON array string. 직렬화된 JSON 배열 문자열.
 */
function evalFastMakeArray(dat: string): string {
  const isDouble = dat.charCodeAt(2) === 58 /* ':' */;
  const bodyStart = isDouble ? 3 : 2;
  const sep = isDouble ? "::" : ":";
  if (dat.indexOf(sep, bodyStart) === -1) {
    return makeArray([dat.slice(bodyStart)]);
  }
  return makeArray(dat.slice(bodyStart).split(sep));
}

function evalSecondaryFastTag(
  host: CbsRuntimeHost,
  matcherObj: matcherArg,
  dat: string,
  firstCode: number,
): string | null {
  const idOrCol = evalFastIdentityOrCollectionTag(
    host,
    matcherObj,
    dat,
    firstCode,
  );
  if (idOrCol !== null) return idOrCol;
  if (firstCode === 99 /* 'c' */ && dat.startsWith("calc:")) {
    return evalFastCalcTag(host, matcherObj, dat);
  }
  if (firstCode === 102 /* 'f' */ && dat.startsWith("floor:")) {
    return numToCbsString(Math.floor(Number(readFirstColonArg(dat, 5))));
  }
  if (firstCode === 97 /* 'a' */ && dat.charCodeAt(1) === 58 /* ':' */) {
    return evalFastMakeArray(dat);
  }
  return evalFastLogicTag(dat, firstCode);
}

/**
 * Evaluates ultra-hot CBS expressions inline without allocating split arrays or
 * wrapper result objects.
 * 초고빈도 CBS 식을 split 배열이나 래퍼 결과 객체 할당 없이 인라인으로 평가함.
 *
 * @param host - Active CBS runtime host. 활성 CBS 런타임 호스트.
 * @param tempVar - Session temporary variable map. 세션 임시 변수 맵.
 * @param matcherObj - Matcher context. 매처 컨텍스트.
 * @param dat - Statement content. 문 내용.
 * @returns Replacement string when handled, or `null` to fall back. 처리되면 치환 문자열, 폴백이면 `null`.
 */
export function evalFastMatcher(
  host: CbsRuntimeHost,
  tempVar: { [key: string]: string },
  matcherObj: matcherArg,
  dat: string,
): string | null {
  const firstCode = dat.charCodeAt(0);
  const tempRes = evalFastTempVarTag(tempVar, dat, firstCode);
  if (tempRes !== null) return tempRes;
  if (firstCode === 63 /* '?' */ && dat.charCodeAt(1) === 32 /* ' ' */) {
    return evalFastCalcRange(host, matcherObj, dat, 2);
  }
  return evalSecondaryFastTag(host, matcherObj, dat, firstCode);
}

/**
 * Reads a flat `{{tempvar:...}}` leaf tag directly from `da[bodyStart..end)`
 * without slicing the full tag string.
 * 전체 태그 문자열을 자르지 않고 `da[bodyStart..end)`에서 단순 `{{tempvar:...}}`
 * 리프 태그를 직접 읽음.
 *
 * @param tempVar - Session temporary variable map. 세션 임시 변수 맵.
 * @param da - Current input string. 현재 입력 문자열.
 * @param bodyStart - Start offset of tag body. 태그 본문 시작 오프셋.
 * @param end - Exclusive end offset of tag body. 태그 본문 끝 오프셋.
 * @returns Variable value or empty string. 변수 값 또는 빈 문자열.
 */
function readLeafTempVarSlice(
  session: FastPathSession,
  da: string,
  bodyStart: number,
  end: number,
): string {
  const isDouble = da.charCodeAt(bodyStart + 8) === 58 /* ':' */;
  const keyStart = bodyStart + (isDouble ? 9 : 8);
  const sep = isDouble ? "::" : ":";
  const extraSep = da.indexOf(sep, keyStart);
  const keyEnd = extraSep === -1 || extraSep >= end ? end : extraSep;
  const key = da.slice(keyStart, keyEnd);
  if (session.hasDirtyNumTempVar && session.numTempVar !== null) {
    const nv = session.numTempVar[key];
    if (nv !== undefined) return numToCbsString(nv);
  }
  return session.tempVar[key] ?? "";
}

/**
 * Writes a flat `{{settempvar:...}}` leaf tag directly from `da[bodyStart..end)`
 * without slicing the full tag string.
 * 전체 태그 문자열을 자르지 않고 `da[bodyStart..end)`에서 단순 `{{settempvar:...}}`
 * 리프 태그를 직접 기록함.
 *
 * @param session - Fast-path parse session. 패스트패스 파싱 세션.
 * @param da - Current input string. 현재 입력 문자열.
 * @param bodyStart - Start offset of tag body. 태그 본문 시작 오프셋.
 * @param end - Exclusive end offset of tag body. 태그 본문 끝 오프셋.
 * @returns `true` when handled directly. 직접 처리되었으면 `true`.
 */
function writeLeafSetTempVarSlice(
  session: FastPathSession,
  da: string,
  bodyStart: number,
  end: number,
): boolean {
  const isDouble = da.charCodeAt(bodyStart + 11) === 58 /* ':' */;
  const keyStart = bodyStart + (isDouble ? 12 : 11);
  const sep = isDouble ? "::" : ":";
  const sep1 = da.indexOf(sep, keyStart);
  if (sep1 === -1 || sep1 >= end) return false;
  const valStart = sep1 + sep.length;
  const sep2 = da.indexOf(sep, valStart);
  const valEnd = sep2 === -1 || sep2 >= end ? end : sep2;
  const key = da.slice(keyStart, sep1);
  session.tempVar[key] = da.slice(valStart, valEnd);
  if (session.hasDirtyNumTempVar && session.numTempVar !== null) {
    session.numTempVar[key] = undefined;
  }
  return true;
}

/**
 * Attempts to evaluate a flat `{{tempvar:...}}` or `{{settempvar:...}}` leaf
 * tag directly from `da[bodyStart..end)` without allocating the full tag slice.
 * 전체 태그 슬라이스를 할당하지 않고 `da[bodyStart..end)`에서 단순 리프
 * `{{tempvar:...}}` 또는 `{{settempvar:...}}` 태그를 직접 평가함.
 *
 * @param session - Parse session. 파싱 세션.
 * @param da - Current input string. 현재 입력 문자열.
 * @param bodyStart - Start offset of tag body. 태그 본문 시작 오프셋.
 * @param end - Exclusive end offset of tag body. 태그 본문 끝 오프셋.
 * @returns Replacement string when handled, or `null` to fall back. 처리되면 치환 문자열, 폴백이면 `null`.
 */
/**
 * Resolves `{{char}}` / `{{bot}}` directly from session fields without
 * constructing a full `matcherObj`.
 * 전체 `matcherObj`를 생성하지 않고 세션 필드에서 `{{char}}` / `{{bot}}`을 직접 결정함.
 *
 * @param consistantChar - Consistent character mode flag. 일관 캐릭터 모드 플래그.
 * @param chara - Session character value. 세션 캐릭터 값.
 * @returns Resolved character display name. 결정된 캐릭터 표시 이름.
 */
function resolveSessionCharName(
  host: CbsRuntimeHost,
  consistantChar: boolean,
  chara: matcherArg["chara"],
): string {
  return resolveCbsCharacterName(host, consistantChar, chara);
}

/**
 * Checks whether `da[start..end)` contains `$` or `@` without scanning past `end`.
 * `end` 이후를 스캔하지 않고 `da[start..end)` 안에 `$` 또는 `@`가 있는지 확인함.
 *
 * @param da - Source string. 원본 문자열.
 * @param start - Inclusive start offset. 포함 시작 오프셋.
 * @param end - Exclusive end offset. 미포함 끝 오프셋.
 * @returns `true` if a variable sigil is present. 변수 기호가 있으면 `true`.
 */
function hasSigilInRange(da: string, start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    const c = da.charCodeAt(i);
    if (c === 36 /* '$' */ || c === 64 /* '@' */) return true;
  }
  return false;
}

/**
 * Evaluates a `{{? ...}}` slice directly without allocating a substring when
 * `da[exprStart..end)` contains no `$`/`@` variable sigils.
 * `da[exprStart..end)`에 `$`/`@` 변수 기호가 없을 때 부분 문자열 할당 없이
 * `{{? ...}}` 슬라이스를 직접 평가함.
 *
 * @param session - Parse session. 파싱 세션.
 * @param da - Current input string. 현재 입력 문자열.
 * @param exprStart - Inclusive start offset of expression. 수식 시작 오프셋.
 * @param end - Exclusive end offset. 수식 끝 오프셋.
 * @returns Evaluated numeric string. 평가된 숫자 문자열.
 */
function evalLeafCalcSlice(
  session: FastPathSession,
  da: string,
  exprStart: number,
  end: number,
): string {
  if (!hasSigilInRange(da, exprStart, end)) {
    return numToCbsString(calcStringRange(da, exprStart, end));
  }
  return numToCbsString(
    calcString(
      substituteCalcVarsWithReader(da.slice(exprStart, end), {
        getChatVar: (name) => session.host.getChatVar(name, session.chatTarget),
        getGlobalChatVar: (name) =>
          session.host.getGlobalChatVar(name, session.chatTarget),
      }),
    ),
  );
}

/**
 * Evaluates a flat `{{join:...}}` leaf tag from `da[bodyStart..end)`.
 * `da[bodyStart..end)`에서 단순 리프 `{{join:...}}` 태그를 평가함.
 *
 * @param da - Current input string. 현재 입력 문자열.
 * @param bodyStart - Start offset of tag body. 태그 본문 시작 오프셋.
 * @param end - Exclusive end offset of tag body. 태그 본문 끝 오프셋.
 * @returns Joined string. 합쳐진 문자열.
 */
function evalLeafJoinSlice(da: string, bodyStart: number, end: number): string {
  const isDouble = da.charCodeAt(bodyStart + 5) === 58 /* ':' */;
  const sep = isDouble ? "::" : ":";
  const argStart = bodyStart + (isDouble ? 6 : 5);
  const sep1 = da.indexOf(sep, argStart);
  if (sep1 === -1 || sep1 >= end) {
    return parseEachArrayCached(da.slice(argStart, end)).join();
  }
  const delimStart = sep1 + sep.length;
  const sep2 = da.indexOf(sep, delimStart);
  const delimEnd = sep2 === -1 || sep2 >= end ? end : sep2;
  return parseEachArrayCached(da.slice(argStart, sep1)).join(
    da.slice(delimStart, delimEnd),
  );
}

/**
 * Evaluates a flat `{{arrayelement:...}}` leaf tag from `da[bodyStart..end)`.
 * `da[bodyStart..end)`에서 단순 리프 `{{arrayelement:...}}` 태그를 평가함.
 *
 * @param da - Current input string. 현재 입력 문자열.
 * @param bodyStart - Start offset of tag body. 태그 본문 시작 오프셋.
 * @param end - Exclusive end offset of tag body. 태그 본문 끝 오프셋.
 * @returns Element string or `"null"`. 원소 문자열 또는 `"null"`.
 */
function evalLeafArrayElementSlice(
  da: string,
  bodyStart: number,
  end: number,
): string {
  const isDouble = da.charCodeAt(bodyStart + 13) === 58 /* ':' */;
  const sep = isDouble ? "::" : ":";
  const argStart = bodyStart + (isDouble ? 14 : 13);
  const sep1 = da.indexOf(sep, argStart);
  if (sep1 === -1 || sep1 >= end) return "null";
  const idxStart = sep1 + sep.length;
  const sep2 = da.indexOf(sep, idxStart);
  const idxEnd = sep2 === -1 || sep2 >= end ? end : sep2;
  const el =
    parseEachArrayCached(da.slice(argStart, sep1)).at(
      Number(da.slice(idxStart, idxEnd)),
    ) ?? "null";
  return typeof el === "object" ? JSON.stringify(el) : String(el);
}

/**
 * Evaluates a flat `user`, `char`, `bot`, `join:`, or `arrayelement:` leaf tag.
 * 단순 리프 `user`, `char`, `bot`, `join:`, `arrayelement:` 태그를 평가함.
 *
 * @param session - Parse session. 파싱 세션.
 * @param da - Current input string. 현재 입력 문자열.
 * @param bodyStart - Start offset of tag body. 태그 본문 시작 오프셋.
 * @param end - Exclusive end offset of tag body. 태그 본문 끝 오프셋.
 * @returns Evaluated string, or `null` when unmatched. 평가된 문자열 또는 `null`.
 */
/**
 * Evaluates a flat `user`, `char`, or `bot` leaf tag.
 * 단순 리프 `user`, `char`, `bot` 태그를 평가함.
 *
 * @param session - Parse session. 파싱 세션.
 * @param da - Current input string. 현재 입력 문자열.
 * @param bodyStart - Start offset of tag body. 태그 본문 시작 오프셋.
 * @param tagLen - Length of tag body. 태그 본문 길이.
 * @returns Evaluated identity name, or `null`. 평가된 이름 또는 `null`.
 */
function evalLeafIdentitySlice(
  session: FastPathSession,
  da: string,
  bodyStart: number,
  tagLen: number,
): string | null {
  if (tagLen === 4) {
    if (da.startsWith("user", bodyStart)) {
      return session.consistantChar
        ? "username"
        : session.host.getUserName(session.chatTarget);
    }
    if (da.startsWith("char", bodyStart)) {
      return resolveSessionCharName(
        session.host,
        session.consistantChar,
        session.chara,
      );
    }
  }
  if (tagLen === 3 && da.startsWith("bot", bodyStart)) {
    return resolveSessionCharName(
      session.host,
      session.consistantChar,
      session.chara,
    );
  }
  return null;
}

function evalLeafMiscSlice(
  session: FastPathSession,
  da: string,
  bodyStart: number,
  end: number,
): string | null {
  const idRes = evalLeafIdentitySlice(session, da, bodyStart, end - bodyStart);
  if (idRes !== null) return idRes;
  const c0 = da.charCodeAt(bodyStart);
  if (c0 === 106 /* 'j' */ && da.startsWith("join:", bodyStart)) {
    return evalLeafJoinSlice(da, bodyStart, end);
  }
  if (c0 === 97 /* 'a' */ && da.startsWith("arrayelement:", bodyStart)) {
    return evalLeafArrayElementSlice(da, bodyStart, end);
  }
  return null;
}

/**
 * Attempts to evaluate a flat leaf `{{...}}` tag (`tempvar:`, `settempvar:`,
 * `user`, `char`, `bot`, `? `, `join:`, or `arrayelement:`) directly from
 * `da[bodyStart..end)` without allocating the full tag slice or a `matcherObj`.
 * 전체 태그 슬라이스나 `matcherObj`를 할당하지 않고 `da[bodyStart..end)`에서
 * 단순 리프 `{{...}}` 태그를 직접 평가함.
 *
 * @param session - Parse session. 파싱 세션.
 * @param da - Current input string. 현재 입력 문자열.
 * @param bodyStart - Start offset of tag body. 태그 본문 시작 오프셋.
 * @param end - Exclusive end offset of tag body. 태그 본문 끝 오프셋.
 * @returns Replacement string when handled, or `null` to fall back. 처리되면 치환 문자열, 폴백이면 `null`.
 */
export function evalLeafTempVarSlice(
  session: FastPathSession,
  da: string,
  bodyStart: number,
  end: number,
): string | null {
  if (session.pureModeDepth > 0) return null;
  const c0 = da.charCodeAt(bodyStart);
  if (c0 === 116 /* 't' */ && da.startsWith("tempvar:", bodyStart)) {
    return readLeafTempVarSlice(session, da, bodyStart, end);
  }
  if (c0 === 115 /* 's' */ && da.startsWith("settempvar:", bodyStart)) {
    return writeLeafSetTempVarSlice(session, da, bodyStart, end) ? "" : null;
  }
  if (c0 === 63 /* '?' */ && da.charCodeAt(bodyStart + 1) === 32 /* ' ' */) {
    return evalLeafCalcSlice(session, da, bodyStart + 2, end);
  }
  return evalLeafMiscSlice(session, da, bodyStart, end);
}
