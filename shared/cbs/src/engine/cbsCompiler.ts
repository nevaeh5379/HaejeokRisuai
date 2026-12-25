import { compileCalcIr, type CalcExpr } from "./cbsCalcIr";
import { makeArray } from "../utils";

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
 * class so `execSingleOp` runs with monomorphic inline caches.
 * 단일 형태(monomorphic) IR 명령어 노드 — 모든 명령어가 하나의 V8 히든 클래스를
 * 공유해 `execSingleOp`이 모노모픽 인라인 캐시로 실행됨.
 */
export type IrNode = {
  op: number;
  s1: string;
  s2: string;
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
};

type CompileState = {
  src: string;
  pos: number;
  slotNames: Set<string> | null;
  usesSlot: boolean;
  hasSideEffect: boolean;
};

const SIMPLE_RANGE_LIMIT = 256;
const constRangeTable = new Map<number, string>();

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
function makeNode(
  op: number,
  s1 = "",
  s2 = "",
  a: IrNode[] | null = null,
): IrNode {
  return {
    op,
    s1,
    s2,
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
function makeBinaryNode(op: number, a: IrNode[], b: IrNode[]): IrNode {
  return {
    op,
    s1: "",
    s2: "",
    a,
    b,
    calc: null,
    items: null,
    when: null,
    each: null,
  };
}

/**
 * Returns a pre-serialized constant range JSON array for `[0..n-1]`.
 * `[0..n-1]` 상수 범위에 대해 사전 직렬화된 JSON 배열 문자열을 반환함.
 *
 * @param n - Exclusive upper bound. 미포함 상한.
 * @returns Serialized JSON array string. 직렬화된 JSON 배열 문자열.
 */
function getConstRange(n: number): string {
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
function asStaticText(ops: IrNode[]): string | null {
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
function trimEachBodyLines(text: string): string {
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
function splitOpsBySeparator(ops: IrNode[], sep: string): IrNode[][] {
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
function stripLeadingText(ops: IrNode[], prefixLen: number): IrNode[] {
  const first = ops[0];
  if (first.op !== OP_TEXT) return ops;
  const rest = first.s1.slice(prefixLen);
  if (rest.length === 0) return ops.slice(1);
  const out = ops.slice();
  out[0] = makeNode(OP_TEXT, rest);
  return out;
}

/**
 * Checks whether a tag body starting with `firstText` must fall back to the
 * full streaming parser.
 * `firstText`로 시작하는 태그 본문이 전체 스트리밍 파서로 폴백해야 하는지 확인함.
 *
 * @param firstText - Leading static text of the tag. 태그의 선두 정적 텍스트.
 * @returns `true` if unsupported in IR. IR에서 미지원이면 `true`.
 */
function isUnsupportedTagPrefix(firstText: string): boolean {
  const c0 = firstText.charCodeAt(0);
  if (c0 === 35 /* '#' */ || c0 === 58 /* ':' */ || c0 === 47 /* '/' */) {
    return true;
  }
  if (firstText.startsWith("call::") || firstText.startsWith("call:")) {
    return true;
  }
  const lower = firstText.toLowerCase();
  return (
    lower === "bkspc" ||
    lower === "erase" ||
    lower.startsWith("return:") ||
    lower === "return"
  );
}

/**
 * Checks whether a colon-separated tag starts with `name` followed by `:` or `::`.
 * 콜론 구분 태그가 `name` 뒤에 `:` 또는 `::`로 시작하는지 확인함.
 *
 * @param text - Leading tag text. 선두 태그 텍스트.
 * @param name - Expected function name. 기대하는 함수 이름.
 * @returns `"::"` or `":"` when matched, or `null`. 일치하면 `"::"` 또는 `":"`, 아니면 `null`.
 */
function matchColonName(text: string, name: string): "::" | ":" | null {
  const n = name.length;
  if (text.length <= n || text.charCodeAt(n) !== 58 /* ':' */) return null;
  if (!text.startsWith(name)) return null;
  return text.charCodeAt(n + 1) === 58 /* ':' */ ? "::" : ":";
}

/**
 * Compiles `tempvar`/`gettempvar`/`settempvar` into specialized IR ops.
 * `tempvar`/`gettempvar`/`settempvar`를 전용 IR 명령어로 컴파일함.
 *
 * @param state - Active compiler state. 활성 컴파일러 상태.
 * @param tagOps - Compiled ops inside `{{...}}`. `{{...}}` 내부의 명령어.
 * @param head - Leading static text. 선두 정적 텍스트.
 * @returns Specialized op, or `null`. 전용 명령어 또는 `null`.
 */
/**
 * Builds the specialized `OP_SET_TEMPVAR_*` IR node from split arguments.
 * 분할된 인자에서 전용 `OP_SET_TEMPVAR_*` IR 노드를 생성함.
 *
 * @param args - Split `[keyOps, valOps]` arguments. 분할된 `[키, 값]` 인자.
 * @returns Compiled `IrNode`. 컴파일된 `IrNode`.
 */
function buildSetTempVarNode(args: IrNode[][]): IrNode {
  const staticKey = asStaticText(args[0]);
  const valOps = args[1];
  const singleCalc =
    valOps.length === 1 && valOps[0].op === OP_CALC ? valOps[0].calc : null;
  if (staticKey === null) {
    const node = makeBinaryNode(OP_SET_TEMPVAR_DYN, args[0], valOps);
    node.calc = singleCalc;
    return node;
  }
  const staticVal = asStaticText(valOps);
  if (staticVal !== null) return makeNode(OP_SET_TEMPVAR_CONST, staticKey, staticVal);
  if (singleCalc !== null) {
    const node = makeNode(OP_SET_TEMPVAR_CALC, staticKey);
    node.calc = singleCalc;
    return node;
  }
  return makeNode(OP_SET_TEMPVAR, staticKey, "", valOps);
}

function tryCompileTempVarOp(
  state: CompileState,
  tagOps: IrNode[],
  head: string,
): IrNode | null {
  const tvSep = matchColonName(head, "tempvar") ?? matchColonName(head, "gettempvar");
  if (tvSep !== null) {
    const prefixLen = (head.startsWith("gettempvar") ? 10 : 7) + tvSep.length;
    const args = splitOpsBySeparator(stripLeadingText(tagOps, prefixLen), tvSep);
    const staticKey = asStaticText(args[0]);
    return staticKey !== null
      ? makeNode(OP_GET_TEMPVAR, staticKey)
      : makeNode(OP_GET_TEMPVAR_DYN, "", "", args[0]);
  }
  const stvSep = matchColonName(head, "settempvar");
  if (stvSep === null) return null;
  state.hasSideEffect = true;
  const args = splitOpsBySeparator(
    stripLeadingText(tagOps, 10 + stvSep.length),
    stvSep,
  );
  return args.length >= 2 ? buildSetTempVarNode(args) : null;
}

/**
 * Builds an `OP_CALC` node with an eagerly compiled numeric `CalcExpr` when possible.
 * 가능한 경우 숫자 `CalcExpr`를 미리 컴파일한 `OP_CALC` 노드를 생성함.
 *
 * @param exprOps - Compiled ops forming the expression. 수식을 이루는 컴파일된 명령어.
 * @returns `OP_CALC` node. `OP_CALC` 노드.
 */
function buildCalcNode(exprOps: IrNode[]): IrNode {
  const node = makeNode(OP_CALC, "", "", exprOps);
  node.calc = compileCalcIr(exprOps);
  return node;
}

/**
 * Compiles `a:...` (`makearray`) into a constant text node when all items are
 * static, or an `OP_MAKE_ARRAY` node otherwise.
 * `a:...`(`makearray`)의 모든 항목이 정적이면 상수 텍스트 노드로, 아니면
 * `OP_MAKE_ARRAY` 노드로 컴파일함.
 *
 * @param args - Split argument op lists. 분할된 인자 명령어 목록.
 * @returns Compiled `IrNode`. 컴파일된 `IrNode`.
 */
function buildMakeArrayNode(args: IrNode[][]): IrNode {
  const staticItems: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const s = asStaticText(args[i]);
    if (s === null) {
      const node = makeNode(OP_MAKE_ARRAY);
      node.items = args;
      return node;
    }
    staticItems.push(s);
  }
  return makeNode(OP_TEXT, makeArray(staticItems));
}

/**
 * Compiles `equal`, `notequal`, `not_equal`, `and`, `or`, `fixnum`, and
 * constant `range` tags.
 * `equal`, `notequal`, `not_equal`, `and`, `or`, `fixnum`, 상수 `range` 태그를 컴파일함.
 *
 * @param tagOps - Compiled ops inside `{{...}}`. `{{...}}` 내부 명령어.
 * @param head - Leading static text. 선두 정적 텍스트.
 * @returns Specialized op, or `null`. 전용 명령어 또는 `null`.
 */
/**
 * Compiles a constant `{{range::N}}` tag into a static `OP_TEXT` JSON array.
 * 상수 `{{range::N}}` 태그를 정적 `OP_TEXT` JSON 배열로 컴파일함.
 *
 * @param tagOps - Tag ops. 태그 명령어 목록.
 * @param head - Leading static text. 선두 정적 텍스트.
 * @returns Compiled `OP_TEXT` node, or `null`. 컴파일된 `OP_TEXT` 노드 또는 `null`.
 */
function tryCompileConstRangeOp(tagOps: IrNode[], head: string): IrNode | null {
  const rangeSep = matchColonName(head, "range");
  if (rangeSep === null || tagOps.length !== 1) return null;
  const raw = head.slice(5 + rangeSep.length);
  const n = Number(raw);
  if (raw.length > 0 && Number.isInteger(n) && n >= 0 && n <= SIMPLE_RANGE_LIMIT) {
    return makeNode(OP_TEXT, getConstRange(n));
  }
  return null;
}

function tryCompileBinaryAndRangeOp(
  tagOps: IrNode[],
  head: string,
): IrNode | null {
  const specs: readonly [string, number][] = [
    ["equal", OP_EQUAL],
    ["notequal", OP_NOTEQUAL],
    ["not_equal", OP_NOTEQUAL],
    ["and", OP_AND],
    ["or", OP_OR],
    ["fixnum", OP_FIXNUM],
    ["join", OP_JOIN],
    ["arrayelement", OP_ARRAY_ELEMENT],
  ];
  for (let i = 0; i < specs.length; i++) {
    const [name, opcode] = specs[i];
    const sep = matchColonName(head, name);
    if (sep === null) continue;
    const args = splitOpsBySeparator(
      stripLeadingText(tagOps, name.length + sep.length),
      sep,
    );
    if (args.length < 2) continue;
    const node = makeBinaryNode(opcode, args[0], args[1]);
    if (opcode === OP_FIXNUM) node.calc = extractSingleCalc(args[0]);
    return node;
  }
  return tryCompileConstRangeOp(tagOps, head);
}

/**
 * Compiles `calc`, `? `, `floor`, `a`, and binary logic/math/range tags.
 * `calc`, `? `, `floor`, `a` 및 이항 논리·수학·범위 태그를 컴파일함.
 *
 * @param tagOps - Compiled ops inside `{{...}}`. `{{...}}` 내부 명령어.
 * @param head - Leading static text. 선두 정적 텍스트.
 * @returns Specialized op, or `null`. 전용 명령어 또는 `null`.
 */
function tryCompileExprOp(tagOps: IrNode[], head: string): IrNode | null {
  if (head.startsWith("? ")) {
    return buildCalcNode(stripLeadingText(tagOps, 2));
  }
  const calcSep = matchColonName(head, "calc");
  if (calcSep !== null) {
    const args = splitOpsBySeparator(
      stripLeadingText(tagOps, 4 + calcSep.length),
      calcSep,
    );
    return buildCalcNode(args[0]);
  }
  const floorSep = matchColonName(head, "floor");
  if (floorSep !== null) {
    const args = splitOpsBySeparator(
      stripLeadingText(tagOps, 5 + floorSep.length),
      floorSep,
    );
    const node = makeNode(OP_FLOOR, "", "", args[0]);
    node.calc = extractSingleCalc(args[0]);
    return node;
  }
  const absSep = matchColonName(head, "abs");
  if (absSep !== null) {
    const args = splitOpsBySeparator(
      stripLeadingText(tagOps, 3 + absSep.length),
      absSep,
    );
    const node = makeNode(OP_ABS, "", "", args[0]);
    node.calc = extractSingleCalc(args[0]);
    return node;
  }
  const aSep = matchColonName(head, "a");
  if (aSep !== null) {
    const args = splitOpsBySeparator(
      stripLeadingText(tagOps, 1 + aSep.length),
      aSep,
    );
    return buildMakeArrayNode(args);
  }
  return tryCompileBinaryAndRangeOp(tagOps, head);
}

/**
 * Checks whether `head` starts with a side-effecting persistent variable write.
 * `head`가 부수효과가 있는 영구 변수 쓰기 태그로 시작하는지 확인함.
 *
 * @param head - Leading tag text. 선두 태그 텍스트.
 * @returns `true` if side-effecting. 부수효과가 있으면 `true`.
 */
function isPersistentVarWrite(head: string): boolean {
  return (
    head.startsWith("setvar:") ||
    head.startsWith("addvar:") ||
    head.startsWith("setdefaultvar:")
  );
}

/**
 * Checks whether a single-text tag matches an active enclosing `#each` slot.
 * 단일 텍스트 태그가 활성 상위 `#each` 슬롯과 일치하는지 확인함.
 *
 * @param state - Active compiler state. 활성 컴파일러 상태.
 * @param tagOps - Tag ops. 태그 명령어 목록.
 * @param head - Leading text. 선두 텍스트.
 * @returns `OP_SLOT` node, or `null`. `OP_SLOT` 노드 또는 `null`.
 */
function tryCompileSlotOrIdentityOp(
  state: CompileState,
  tagOps: IrNode[],
  head: string,
): IrNode | null {
  if (tagOps.length !== 1) return null;
  if (head === "user") return makeNode(OP_USER);
  if (head === "char" || head === "bot") return makeNode(OP_CHAR);
  if (state.slotNames === null || !head.startsWith("slot::")) return null;
  const slotKey = head.slice(6);
  if (!state.slotNames.has(slotKey)) return null;
  state.usesSlot = true;
  return makeNode(OP_SLOT, slotKey);
}

function classifyTagOps(
  state: CompileState,
  tagOps: IrNode[],
): IrNode | null {
  if (tagOps.length === 0) return makeNode(OP_TAG, "", "", tagOps);
  const first = tagOps[0];
  if (first.op !== OP_TEXT) {
    state.hasSideEffect = true;
    return makeNode(OP_TAG, "", "", tagOps);
  }
  const head = first.s1;
  const quickOp = tryCompileSlotOrIdentityOp(state, tagOps, head);
  if (quickOp !== null) return quickOp;
  if (isUnsupportedTagPrefix(head)) return null;

  const specialized =
    tryCompileTempVarOp(state, tagOps, head) ?? tryCompileExprOp(tagOps, head);
  if (specialized !== null) return specialized;

  if (isPersistentVarWrite(head)) state.hasSideEffect = true;
  return makeNode(OP_TAG, "", "", tagOps);
}

/**
 * Extracts a direct `CalcExpr` if `ops` is a single compiled `OP_CALC` node.
 * `ops`가 단일 컴파일 `OP_CALC` 노드이면 직접 `CalcExpr`를 추출함.
 *
 * @param ops - Condition op list. 조건 명령어 목록.
 * @returns Compiled `CalcExpr` or `null`. 컴파일된 `CalcExpr` 또는 `null`.
 */
function extractSingleCalc(ops: IrNode[]): CalcExpr | null {
  if (ops.length === 1 && ops[0].op === OP_CALC) return ops[0].calc;
  return null;
}

/**
 * Parses a `#when::...` or `#when ...` header's compiled ops into condition metadata.
 * `#when::...` 또는 `#when ...` 헤더의 컴파일된 명령어를 조건 메타데이터로 파싱함.
 *
 * @param headerOps - Compiled header ops. 컴파일된 헤더 명령어.
 * @returns Tuple `[kind, condA, condB]` or `null` if unsupported. 튜플 또는 `null`.
 */
/**
 * Parses a `#when::` split parts array into `[kind, condA, condB]`.
 * `#when::` 분할 파츠 배열을 `[kind, condA, condB]`로 파싱함.
 *
 * @param parts - Split `#when::` parts. 분할된 `#when::` 파츠.
 * @param headerOps - Full header ops for raw fallback. 원문 폴백용 전체 헤더 명령어.
 * @returns Tuple `[kind, condA, condB]`. 튜플.
 */
function classifyWhenParts(
  parts: IrNode[][],
  headerOps: IrNode[],
): [WhenCondKind, IrNode[], IrNode[] | null] {
  if (parts.length === 1) return ["truthy", parts[0], null];
  if (parts.length === 2 && asStaticText(parts[0]) === "not") {
    return ["not", parts[1], null];
  }
  if (parts.length === 3) {
    const mid = asStaticText(parts[1]);
    if (mid === "is" || mid === "isnot") return [mid, parts[0], parts[2]];
  }
  return ["raw", headerOps, null];
}

function compileWhenHeader(
  headerOps: IrNode[],
): [WhenCondKind, IrNode[], IrNode[] | null] | null {
  if (headerOps.length === 0 || headerOps[0].op !== OP_TEXT) return null;
  const head = headerOps[0].s1;
  if (head.startsWith("#when ")) {
    return ["truthy", stripLeadingText(headerOps, 6), null];
  }
  if (!head.startsWith("#when::")) return null;
  return classifyWhenParts(
    splitOpsBySeparator(stripLeadingText(headerOps, 7), "::"),
    headerOps,
  );
}

/**
 * Finds the matching `}}` closing a `{{` opened before `start`.
 * `start` 이전에 열린 `{{`의 짝이 맞는 `}}`를 찾음.
 *
 * @param src - Source string. 원본 문자열.
 * @param start - Offset right after `{{`. `{{` 직후 오프셋.
 * @returns Index of `}}`, or `-1` if unclosed. `}}` 인덱스 또는 `-1`.
 */
function findBalancedClose(src: string, start: number): number {
  let pos = start;
  let depth = 1;
  const len = src.length;
  while (pos < len) {
    const c = src.charCodeAt(pos);
    if (c === 123 && src.charCodeAt(pos + 1) === 123) {
      depth++;
      pos += 2;
      continue;
    }
    if (c === 125 && src.charCodeAt(pos + 1) === 125) {
      depth--;
      if (depth === 0) return pos;
      pos += 2;
      continue;
    }
    pos++;
  }
  return -1;
}

/**
 * Scans raw body text of a pure `#each` block until its matching closing tag.
 * 순수 `#each` 블록의 원본 본문을 짝이 맞는 닫기 태그까지 스캔함.
 *
 * @param src - Full template source. 전체 템플릿 소스.
 * @param start - Offset right after the opening `{{#each ...}}`. 여는 태그 직후 오프셋.
 * @returns Tuple `[rawBody, nextPos]` or `null`. `[원본 본문, 다음 오프셋]` 튜플 또는 `null`.
 */
/**
 * Advances one `{{...}}` block marker inside `scanRawBlockBody`.
 * `scanRawBlockBody` 내부에서 하나의 `{{...}}` 블록 마커를 진행시킴.
 *
 * @param src - Full template source. 전체 템플릿 소스.
 * @param open - Offset of `{{`. `{{`의 오프셋.
 * @returns Tuple `[depthDelta, nextPos]` or `null` if unclosed. `[깊이 변화, 다음 위치]` 또는 `null`.
 */
function stepRawBlockTag(src: string, open: number): [number, number] | null {
  const c = src.charCodeAt(open + 2);
  if (c === 35 /* '#' */ || c === 58 /* ':' */) {
    const close = findBalancedClose(src, open + 2);
    if (close === -1) return null;
    const delta = src.slice(open + 2, close) === ":else" ? 0 : 1;
    return [delta, close + 2];
  }
  if (c === 47 /* '/' */ && src.charCodeAt(open + 3) !== 47) {
    const close = src.indexOf("}}", open + 2);
    if (close === -1) return null;
    return [-1, close + 2];
  }
  return [0, open + 2];
}

function scanRawBlockBody(
  src: string,
  start: number,
): [string, number] | null {
  let pos = start;
  let depth = 1;
  while (pos < src.length) {
    const open = src.indexOf("{{", pos);
    if (open === -1) return null;
    const step = stepRawBlockTag(src, open);
    if (step === null) return null;
    depth += step[0];
    if (depth === 0) return [src.slice(start, open), step[1]];
    pos = step[1];
  }
  return null;
}

/**
 * Strips leading `::keep ` and `as ` prefixes from `#each` header ops.
 * `#each` 헤더 명령어에서 선두 `::keep ` 및 `as ` 접두사를 제거함.
 *
 * @param ops - Header ops after `#each`. `#each` 뒤의 헤더 명령어.
 * @returns Tuple `[cleanedOps, keep]`. `[정리된 명령어, keep 여부]` 튜플.
 */
function stripEachHeaderPrefixes(ops: IrNode[]): [IrNode[], boolean] {
  let result = ops;
  let keep = false;
  if (result.length > 0 && result[0].op === OP_TEXT) {
    let head = result[0].s1.trimStart();
    if (head.startsWith("::keep ")) {
      keep = true;
      head = head.slice(7).trimStart();
    }
    if (head.startsWith("as ")) head = head.slice(3).trimStart();
    result = [makeNode(OP_TEXT, head), ...result.slice(1)];
  }
  return [result, keep];
}

/**
 * Splits the trailing text of an `#each` header into `[cutTail, slotName]`.
 * `#each` 헤더의 끝 텍스트를 `[cutTail, slotName]`으로 분할함.
 *
 * @param tail - Right-trimmed tail string. 뒤 공백이 제거된 끝 문자열.
 * @returns Tuple `[cutTail, slotName]` or `null`. 튜플 또는 `null`.
 */
function splitEachSlotTail(tail: string): [string, string] | null {
  const asIdx = tail.lastIndexOf(" as ");
  if (asIdx !== -1) {
    return [tail.slice(0, asIdx), tail.slice(asIdx + 4).trim()];
  }
  const spIdx = tail.lastIndexOf(" ");
  if (spIdx === -1) return null;
  return [tail.slice(0, spIdx), tail.slice(spIdx + 1)];
}

function parseEachHeaderOps(
  headerOps: IrNode[],
): [IrNode[], string, boolean] | null {
  if (headerOps.length === 0 || headerOps[0].op !== OP_TEXT) return null;
  const [ops, keep] = stripEachHeaderPrefixes(stripLeadingText(headerOps, 5));
  const last = ops.length > 0 ? ops[ops.length - 1] : null;
  if (last === null || last.op !== OP_TEXT) return null;
  const split = splitEachSlotTail(last.s1.trimEnd());
  if (split === null) return null;
  const arrayOps = ops.slice(0, -1);
  if (split[0].length > 0) arrayOps.push(makeNode(OP_TEXT, split[0]));
  return [arrayOps, split[1], keep];
}

function compileEachBlock(
  state: CompileState,
  headerOps: IrNode[],
): IrNode | null {
  const parsed = parseEachHeaderOps(headerOps);
  if (parsed === null) return null;
  const [arrayOps, slotName, keep] = parsed;
  const scanned = scanRawBlockBody(state.src, state.pos);
  if (scanned === null) return null;
  state.pos = scanned[1];
  state.hasSideEffect = true;

  const processedBody = keep ? scanned[0] : trimEachBodyLines(scanned[0]);
  const isSlotOnly = processedBody === `{{slot::${slotName}}}`;
  const innerSlots = new Set<string>(state.slotNames ?? undefined);
  innerSlots.add(slotName);
  const compiledBody = isSlotOnly
    ? null
    : compileCbsTemplateWithSlots(processedBody, innerSlots);
  if (compiledBody?.usesSlot) state.usesSlot = true;

  const node = makeNode(OP_EACH);
  node.each = {
    arrayOps,
    slotName,
    keep,
    isSlotOnly,
    usesSlot: isSlotOnly || Boolean(compiledBody?.usesSlot),
    rawBody: processedBody,
    compiledBody,
  };
  return node;
}

/**
 * Compiles the optional `{{:else}}` branch of a `#when` block.
 * `#when` 블록의 선택적 `{{:else}}` 분기를 컴파일함.
 *
 * @param state - Enclosing compiler state. 상위 컴파일러 상태.
 * @param startPos - Position immediately after `{{:else}}`. `{{:else}}` 직후 오프셋.
 * @returns Tuple `[falsyOps, falsyHasSideEffect, endPos]` or `null`. 튜플 또는 `null`.
 */
function compileWhenElseBranch(
  state: CompileState,
  startPos: number,
): [IrNode[], boolean, number] | null {
  const falsyState: CompileState = {
    src: state.src,
    pos: startPos,
    slotNames: state.slotNames,
    usesSlot: false,
    hasSideEffect: false,
  };
  const falsyRes = compileSequence(falsyState, false);
  if (falsyRes === null || falsyRes.stopReason !== "slash") return null;
  state.usesSlot = state.usesSlot || falsyState.usesSlot;
  return [falsyRes.ops, falsyState.hasSideEffect, falsyState.pos];
}

/**
 * Builds the `OP_WHEN` node after both branches have been compiled.
 * 양쪽 분기 컴파일이 끝난 뒤 `OP_WHEN` 노드를 생성함.
 *
 * @param kind - Condition kind. 조건 종류.
 * @param condA - Primary condition ops. 첫 조건 명령어.
 * @param condB - Optional secondary condition ops. 선택적 두 번째 조건 명령어.
 * @param body - Compiled branch metadata. 컴파일된 분기 메타데이터.
 * @returns Compiled `OP_WHEN` node. 컴파일된 `OP_WHEN` 노드.
 */
function buildWhenNode(
  kind: WhenCondKind,
  condA: IrNode[],
  condB: IrNode[] | null,
  body: {
    truthyOps: IrNode[];
    falsyOps: IrNode[];
    truthyHasSideEffect: boolean;
    falsyHasSideEffect: boolean;
    isMultiline: boolean;
  },
): IrNode {
  const node = makeNode(OP_WHEN);
  node.when = {
    kind,
    condA,
    condB,
    condCalc:
      kind === "truthy" || kind === "not" ? extractSingleCalc(condA) : null,
    truthyOps: body.truthyOps,
    falsyOps: body.falsyOps,
    truthyHasSideEffect: body.truthyHasSideEffect,
    falsyHasSideEffect: body.falsyHasSideEffect,
    isMultiline: body.isMultiline,
    keep: false,
  };
  return node;
}

function compileWhenBlock(
  state: CompileState,
  headerOps: IrNode[],
): IrNode | null {
  const parsed = compileWhenHeader(headerOps);
  if (parsed === null) return null;
  const bodyStart = state.pos;
  const truthyState: CompileState = {
    src: state.src,
    pos: state.pos,
    slotNames: state.slotNames,
    usesSlot: false,
    hasSideEffect: false,
  };
  const truthyRes = compileSequence(truthyState, true);
  if (truthyRes === null || truthyRes.stopReason === "eof") return null;

  let falsyOps: IrNode[] = [];
  let falsyHasSideEffect = false;
  let endPos = truthyState.pos;
  if (truthyRes.stopReason === "else") {
    const elseBranch = compileWhenElseBranch(state, truthyState.pos);
    if (elseBranch === null) return null;
    [falsyOps, falsyHasSideEffect, endPos] = elseBranch;
  }

  state.usesSlot = state.usesSlot || truthyState.usesSlot;
  state.hasSideEffect =
    state.hasSideEffect || truthyState.hasSideEffect || falsyHasSideEffect;
  state.pos = endPos;

  const nlIdx = state.src.indexOf("\n", bodyStart);
  return buildWhenNode(parsed[0], parsed[1], parsed[2], {
    truthyOps: truthyRes.ops,
    falsyOps,
    truthyHasSideEffect: truthyState.hasSideEffect,
    falsyHasSideEffect,
    isMultiline: nlIdx !== -1 && nlIdx < endPos,
  });
}

/**
 * Compiles one nested `{{...}}` tag encountered inside another tag's interior.
 * 다른 태그 내부에서 만난 중첩 `{{...}}` 태그 하나를 컴파일함.
 *
 * @param state - Active compiler state positioned right after inner `{{`. 안쪽 `{{` 직후 상태.
 * @returns Compiled `IrNode` or `null`. 컴파일된 `IrNode` 또는 `null`.
 */
function compileNestedTagOp(state: CompileState): IrNode | null {
  const inner = compileTagInterior(state);
  if (inner === null) return null;
  if (
    inner.length > 0 &&
    inner[0].op === OP_TEXT &&
    inner[0].s1.startsWith("#when")
  ) {
    return compileWhenBlock(state, inner);
  }
  return classifyTagOps(state, inner);
}

/**
 * Scans forward inside a `{{...}}` tag for the next `{{`, `{#`, or `}}`.
 * `{{...}}` 태그 내부에서 다음 `{{`, `{#`, 또는 `}}` 위치를 앞으로 스캔함.
 *
 * @param src - Source string. 원본 문자열.
 * @param start - Starting offset. 시작 오프셋.
 * @returns Tuple `[index, kind]` where kind is `1` (`{{`), `2` (`}}`), `3` (`{#`), or `null`.
 */
function findNextTagMarker(src: string, start: number): [number, number] | null {
  const len = src.length;
  for (let i = start; i < len; i++) {
    const c = src.charCodeAt(i);
    if (c === 123 /* '{' */) {
      const next = src.charCodeAt(i + 1);
      if (next === 123) return [i, 1];
      if (next === 35) return [i, 3];
    } else if (c === 125 /* '}' */ && src.charCodeAt(i + 1) === 125) {
      return [i, 2];
    }
  }
  return null;
}

function compileTagInterior(state: CompileState): IrNode[] | null {
  const ops: IrNode[] = [];
  const src = state.src;
  let textStart = state.pos;

  for (;;) {
    const marker = findNextTagMarker(src, state.pos);
    if (marker === null || marker[1] === 3) return null;
    const [idx, kind] = marker;
    if (idx > textStart) ops.push(makeNode(OP_TEXT, src.slice(textStart, idx)));
    state.pos = idx + 2;
    if (kind === 2) return ops;
    const innerOp = compileNestedTagOp(state);
    if (innerOp === null) return null;
    ops.push(innerOp);
    textStart = state.pos;
  }
}

type SequenceResult = {
  ops: IrNode[];
  stopReason: "eof" | "else" | "slash";
};

/**
 * Checks whether a top-level tag opens a `#when` or `#each` block and compiles it.
 * 최상위 태그가 `#when` 또는 `#each` 블록을 여는지 확인하고 컴파일함.
 *
 * @param state - Active compiler state. 활성 컴파일러 상태.
 * @param tagOps - Compiled tag interior ops. 컴파일된 태그 내부 명령어.
 * @param head - Leading text. 선두 텍스트.
 * @returns Compiled block op, `undefined` if not a block, or `null` on failure.
 */
function tryCompileTopBlock(
  state: CompileState,
  tagOps: IrNode[],
  head: string,
): IrNode | null | undefined {
  if (head.startsWith("#when")) return compileWhenBlock(state, tagOps);
  if (head.startsWith("#each")) return compileEachBlock(state, tagOps);
  return undefined;
}

function handleTopLevelTag(
  state: CompileState,
  tagOps: IrNode[],
  ops: IrNode[],
  allowElse: boolean,
): "ok" | "else" | "slash" | null {
  const head =
    tagOps.length > 0 && tagOps[0].op === OP_TEXT ? tagOps[0].s1 : "";
  if (allowElse && tagOps.length === 1 && head === ":else") return "else";
  if (head.startsWith("/") && !head.startsWith("//")) return "slash";
  const blockOp = tryCompileTopBlock(state, tagOps, head);
  const op = blockOp !== undefined ? blockOp : classifyTagOps(state, tagOps);
  if (op === null) return null;
  ops.push(op);
  return "ok";
}

/**
 * Processes one `{` encountered at `open` inside `compileSequence`.
 * `compileSequence` 내부의 `open` 위치에서 만난 `{` 하나를 처리함.
 *
 * @param state - Active compiler state. 활성 컴파일러 상태.
 * @param open - Offset of `{`. `{`의 오프셋.
 * @param ops - Output op list. 출력 명령어 목록.
 * @param allowElse - Whether `{{:else}}` is valid here. `{{:else}}` 허용 여부.
 * @returns Stop reason, `"ok"`, or `null`. 종료 사유, `"ok"`, 또는 `null`.
 */
function stepSequenceOpenBrace(
  state: CompileState,
  open: number,
  ops: IrNode[],
  allowElse: boolean,
): "ok" | "else" | "slash" | null {
  const src = state.src;
  const nextCode = src.charCodeAt(open + 1);
  if (nextCode === 35 /* '#' */) return null;
  if (nextCode !== 123 /* '{' */) {
    ops.push(makeNode(OP_TEXT, src.slice(state.pos, open + 1)));
    state.pos = open + 1;
    return "ok";
  }
  if (open > state.pos) ops.push(makeNode(OP_TEXT, src.slice(state.pos, open)));
  state.pos = open + 2;
  const tagOps = compileTagInterior(state);
  if (tagOps === null) return null;
  return handleTopLevelTag(state, tagOps, ops, allowElse);
}

function compileSequence(
  state: CompileState,
  allowElse: boolean,
): SequenceResult | null {
  const ops: IrNode[] = [];
  const src = state.src;

  while (state.pos < src.length) {
    const open = src.indexOf("{", state.pos);
    if (open === -1) {
      ops.push(makeNode(OP_TEXT, src.slice(state.pos)));
      state.pos = src.length;
      break;
    }
    const res = stepSequenceOpenBrace(state, open, ops, allowElse);
    if (res === null) return null;
    if (res !== "ok") return { ops, stopReason: res };
  }
  return { ops, stopReason: "eof" };
}

/**
 * Compiles a CBS template with an active set of enclosing `#each` slot names.
 * 상위 `#each` 슬롯 이름 집합을 유지하며 CBS 템플릿을 컴파일함.
 *
 * @param source - CBS template text. CBS 템플릿 텍스트.
 * @param slotNames - Active slot variable names or `null`. 활성 슬롯 변수 이름 집합 또는 `null`.
 * @returns Compiled program, or `null` to fall back. 컴파일된 프로그램 또는 `null`.
 */
function compileCbsTemplateWithSlots(
  source: string,
  slotNames: Set<string> | null,
): CompiledProgram | null {
  const state: CompileState = {
    src: source,
    pos: 0,
    slotNames,
    usesSlot: false,
    hasSideEffect: false,
  };
  const res = compileSequence(state, false);
  if (res === null || res.stopReason !== "eof") return null;
  return {
    ops: res.ops,
    usesSlot: state.usesSlot,
    hasSideEffect: state.hasSideEffect,
  };
}

/**
 * Compiles a CBS template string into a flat monomorphic IR program for fast
 * repeated evaluation, returning `null` if unsupported syntax is present.
 * 빠른 반복 평가를 위해 CBS 템플릿 문자열을 단일 형태 평탄 IR 프로그램으로
 * 컴파일하며, 미지원 문법이 있으면 `null`을 반환함.
 *
 * @param source - CBS template text. CBS 템플릿 텍스트.
 * @param slotName - Optional enclosing `#each` slot variable name. 선택적 상위 `#each` 슬롯 이름.
 * @returns Compiled program, or `null` to fall back. 컴파일된 프로그램 또는 `null`.
 */
export function compileCbsTemplate(
  source: string,
  slotName: string | null,
): CompiledProgram | null {
  return compileCbsTemplateWithSlots(
    source,
    slotName !== null ? new Set([slotName]) : null,
  );
}
