import type { CalcExpr } from "./cbsCalcIr";

export const OP_TEXT = 0;
export const OP_SLOT = 1;
export const OP_GET_TEMPVAR = 2;
export const OP_GET_TEMPVAR_DYN = 3;
export const OP_SET_TEMPVAR_CONST = 4;
export const OP_SET_TEMPVAR = 5;
export const OP_SET_TEMPVAR_DYN = 6;
export const OP_CALC = 7;
export const OP_EQUAL = 8;
export const OP_NOTEQUAL = 9;
export const OP_FLOOR = 10;
export const OP_FIXNUM = 11;
export const OP_AND = 12;
export const OP_OR = 13;
export const OP_MAKE_ARRAY = 14;
export const OP_WHEN = 15;
export const OP_EACH = 16;
export const OP_TAG = 17;
export const OP_USER = 18;
export const OP_CHAR = 19;
export const OP_JOIN = 20;
export const OP_ARRAY_ELEMENT = 21;
export const OP_SET_TEMPVAR_CALC = 22;
export const OP_ABS = 23;
export const OP_GETVAR = 24;
export const OP_SETVAR = 25;

export type WhenCondKind = "truthy" | "not" | "is" | "isnot" | "raw";

export type WhenMeta = {
  kind: WhenCondKind;
  condA: IrNode[];
  condB: IrNode[] | null;
  condCalc: CalcExpr | null;
  truthyOps: IrNode[];
  falsyOps: IrNode[];
  truthyHasSideEffect: boolean;
  falsyHasSideEffect: boolean;
  isMultiline: boolean;
  keep: boolean;
};

export type EachMeta = {
  arrayOps: IrNode[];
  slotName: string;
  keep: boolean;
  isSlotOnly: boolean;
  usesSlot: boolean;
  rawBody: string;
  compiledBody: CompiledProgram | null;
};

/**
 * Monomorphic IR instruction node — every instruction shares one V8 hidden
 * class so VM handlers run with monomorphic inline caches.
 * 단일 형태(monomorphic) IR 명령어 노드 — 모든 명령어가 하나의 V8 히든 클래스를
 * 공유해 VM 핸들러가 모노모픽 인라인 캐시로 실행됨.
 */
export type IrNode = {
  op: number;
  s1: string;
  s2: string;
  numVal: number;
  a: IrNode[] | null;
  b: IrNode[] | null;
  calc: CalcExpr | null;
  items: IrNode[][] | null;
  when: WhenMeta | null;
  each: EachMeta | null;
};

export type CompiledProgram = {
  ops: IrNode[];
  usesSlot: boolean;
  hasSideEffect: boolean;
  hasLoop: boolean;
};

/**
 * Pre-parses a short canonical numeric string into a finite `number`, or `NaN`
 * when not canonical, so arena writes of `OP_TEXT` literals avoid `parseCbsVarNum`.
 * 짧은 정식 숫자 문자열을 유한한 `number`로 미리 파싱(정식이 아니면 `NaN`)해
 * `OP_TEXT` 리터럴의 아레나 기록 시 `parseCbsVarNum` 호출을 생략함.
 *
 * @param s - Candidate literal string. 검사할 리터럴 문자열.
 * @returns Parsed number or `NaN`. 파싱된 숫자 또는 `NaN`.
 */
export function parseCanonicalNumericText(s: string): number {
  const len = s.length;
  if (len === 0 || len > 16) return Number.NaN;
  const c0 = s.charCodeAt(0);
  if ((c0 < 48 || c0 > 57) && c0 !== 45) return Number.NaN;
  const parsed = Number(s);
  return Number.isFinite(parsed) && parsed.toString() === s
    ? parsed
    : Number.NaN;
}

/**
 * Constructs a monomorphic `IrNode` with every field initialized in a fixed order.
 * 모든 필드가 고정된 순서로 초기화된 단일 형태 `IrNode`를 생성함.
 *
 * @param op - Opcode constant. 연산 코드 상수.
 * @param s1 - Primary string payload. 첫 번째 문자열 페이로드.
 * @param s2 - Secondary string payload. 두 번째 문자열 페이로드.
 * @param a - Primary child op list. 첫 번째 자식 명령어 목록.
 * @returns Monomorphic `IrNode`. 단일 형태 `IrNode`.
 */
export function makeNode(
  op: number,
  s1 = "",
  s2 = "",
  a: IrNode[] | null = null,
): IrNode {
  return {
    op,
    s1,
    s2,
    numVal: op === OP_TEXT ? parseCanonicalNumericText(s1) : Number.NaN,
    a,
    b: null,
    calc: null,
    items: null,
    when: null,
    each: null,
  };
}

/**
 * Constructs a monomorphic binary `IrNode` with both `a` and `b` child lists.
 * `a`와 `b` 자식 목록을 모두 가진 단일 형태 이항 `IrNode`를 생성함.
 *
 * @param op - Opcode constant. 연산 코드 상수.
 * @param a - Left child op list. 좌측 자식 명령어 목록.
 * @param b - Right child op list. 우측 자식 명령어 목록.
 * @returns Monomorphic `IrNode`. 단일 형태 `IrNode`.
 */
export function makeBinaryNode(op: number, a: IrNode[], b: IrNode[]): IrNode {
  return {
    op,
    s1: "",
    s2: "",
    numVal: Number.NaN,
    a,
    b,
    calc: null,
    items: null,
    when: null,
    each: null,
  };
}

const constRangeTable = new Map<number, string>();

/**
 * Returns a pre-serialized constant range JSON array for `[0..n-1]`.
 * `[0..n-1]` 상수 범위에 대해 사전 직렬화된 JSON 배열 문자열을 반환함.
 *
 * @param n - Exclusive upper bound. 미포함 상한.
 * @returns Serialized JSON array string. 직렬화된 JSON 배열 문자열.
 */
export function getConstRange(n: number): string {
  const hit = constRangeTable.get(n);
  if (hit !== undefined) return hit;
  const arr = new Array<string>(n);
  for (let i = 0; i < n; i++) arr[i] = i.toString();
  const s = JSON.stringify(arr);
  constRangeTable.set(n, s);
  return s;
}

/**
 * Checks whether a compiled op list is a single static text literal and returns it.
 * 컴파일된 명령어 목록이 단일 정적 텍스트 리터럴인지 확인하고 그 문자열을 반환함.
 *
 * @param ops - Compiled op list. 컴파일된 명령어 목록.
 * @returns Static string, or `null` if dynamic. 정적 문자열이며 동적이면 `null`.
 */
export function asStaticText(ops: IrNode[]): string | null {
  if (ops.length === 0) return "";
  if (ops.length === 1 && ops[0].op === OP_TEXT) return ops[0].s1;
  return null;
}

/**
 * Trims leading indentation on each line of a block body (matching `trimLines`).
 * 블록 본문의 각 줄 앞 공백을 제거함(`trimLines`와 동일).
 *
 * @param text - Trimmed block body. 앞뒤 공백이 제거된 블록 본문.
 * @returns Line-trimmed body. 줄별 공백이 제거된 본문.
 */
export function trimEachBodyLines(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.includes("\n")) return trimmed;
  return trimmed
    .split("\n")
    .map((line) => line.trimStart())
    .join("\n")
    .trim();
}

/**
 * Splits a tag's compiled op list at top-level occurrences of `sep` (`"::"` or `":"`).
 * 태그의 컴파일된 명령어 목록을 최상위 `sep`(`"::"` 또는 `":"`) 기준으로 분할함.
 *
 * @param ops - Tag body ops after the tag name prefix. 태그 이름 접두사 뒤의 명령어 목록.
 * @param sep - Argument separator (`"::"` or `":"`). 인자 구분자(`"::"` 또는 `":"`).
 * @returns Array of argument op lists. 인자별 명령어 목록 배열.
 */
export function splitOpsBySeparator(ops: IrNode[], sep: string): IrNode[][] {
  const segments: IrNode[][] = [];
  let current: IrNode[] = [];
  const sepLen = sep.length;

  for (let i = 0; i < ops.length; i++) {
    const item = ops[i];
    if (item.op !== OP_TEXT || !item.s1.includes(sep)) {
      current.push(item);
      continue;
    }
    const text = item.s1;
    let start = 0;
    let idx = text.indexOf(sep, 0);
    while (idx !== -1) {
      if (idx > start) current.push(makeNode(OP_TEXT, text.slice(start, idx)));
      segments.push(current);
      current = [];
      start = idx + sepLen;
      idx = text.indexOf(sep, start);
    }
    if (start < text.length) {
      current.push(makeNode(OP_TEXT, text.slice(start)));
    }
  }
  segments.push(current);
  return segments;
}

/**
 * Strips `prefixLen` characters from the leading `OP_TEXT` of `ops`.
 * `ops`의 선두 `OP_TEXT`에서 `prefixLen` 글자를 잘라냄.
 *
 * @param ops - Non-empty op list starting with `OP_TEXT`. `OP_TEXT`로 시작하는 명령어 목록.
 * @param prefixLen - Number of characters to strip. 잘라낼 글자 수.
 * @returns Remaining op list. 남은 명령어 목록.
 */
export function stripLeadingText(ops: IrNode[], prefixLen: number): IrNode[] {
  const first = ops[0];
  if (first.op !== OP_TEXT) return ops;
  const rest = first.s1.slice(prefixLen);
  if (rest.length === 0) return ops.slice(1);
  const out = ops.slice();
  out[0] = makeNode(OP_TEXT, rest);
  return out;
}

/**
 * Checks whether a colon-separated tag starts with `name` followed by `:` or `::`.
 * 콜론 구분 태그가 `name` 뒤에 `:` 또는 `::`로 시작하는지 확인함.
 *
 * @param text - Leading tag text. 선두 태그 텍스트.
 * @param name - Expected function name. 기대하는 함수 이름.
 * @returns `"::"` or `":"` when matched, or `null`. 일치하면 `"::"` 또는 `":"`, 아니면 `null`.
 */
export function matchColonName(text: string, name: string): "::" | ":" | null {
  const n = name.length;
  if (text.length <= n || text.charCodeAt(n) !== 58 /* ':' */) return null;
  if (!text.startsWith(name)) return null;
  return text.charCodeAt(n + 1) === 58 /* ':' */ ? "::" : ":";
}
