import type { IrNode } from "./cbsCompiler";
import {
  OP_ABS,
  OP_CALC,
  OP_FIXNUM,
  OP_FLOOR,
  OP_GET_TEMPVAR,
  OP_SLOT,
  OP_TEXT,
} from "./cbsCompiler";

const CALC_NUM = 0;
const CALC_TEMPVAR = 1;
const CALC_SLOT = 2;
const CALC_BINOP = 3;
const CALC_UNARY_NOT = 4;
const CALC_UNARY_NEG = 5;
const CALC_FLOOR = 6;
const CALC_ABS = 7;
const CALC_FIXNUM = 8;

const BIN_ADD = 1;
const BIN_SUB = 2;
const BIN_MUL = 3;
const BIN_DIV = 4;
const BIN_MOD = 5;
const BIN_POW = 6;
const BIN_LT = 7;
const BIN_GT = 8;
const BIN_LE = 9;
const BIN_GE = 10;
const BIN_EQ = 11;
const BIN_NE = 12;
const BIN_AND = 13;
const BIN_OR = 14;

type BinEvaluator = (a: number, b: number) => number;

const BIN_EVALUATORS: readonly BinEvaluator[] = [
  () => 0,
  (a, b) => a + b,
  (a, b) => a - b,
  (a, b) => a * b,
  (a, b) => a / b,
  (a, b) => a % b,
  (a, b) => a ** b,
  (a, b) => (a < b ? 1 : 0),
  (a, b) => (a > b ? 1 : 0),
  (a, b) => (a <= b ? 1 : 0),
  (a, b) => (a >= b ? 1 : 0),
  (a, b) => (a === b ? 1 : 0),
  (a, b) => (a !== b ? 1 : 0),
  (a, b) => a && b,
  (a, b) => a || b,
];

// ASCII operator lookup tables (packed: (op << 4) | prec).
const ASCII_OP_SINGLE = new Uint8Array(128);
const ASCII_OP_DOUBLE_NEXT = new Uint8Array(128);
const ASCII_OP_DOUBLE = new Uint8Array(128);

ASCII_OP_SINGLE[43] = (BIN_ADD << 4) | 2;
ASCII_OP_SINGLE[45] = (BIN_SUB << 4) | 2;
ASCII_OP_SINGLE[42] = (BIN_MUL << 4) | 3;
ASCII_OP_SINGLE[47] = (BIN_DIV << 4) | 3;
ASCII_OP_SINGLE[37] = (BIN_MOD << 4) | 3;
ASCII_OP_SINGLE[94] = (BIN_POW << 4) | 4;
ASCII_OP_SINGLE[60] = (BIN_LT << 4) | 1;
ASCII_OP_SINGLE[62] = (BIN_GT << 4) | 1;
ASCII_OP_SINGLE[61] = (BIN_EQ << 4) | 1;
ASCII_OP_SINGLE[33] = 5; // unary '!' (op=0, prec=5)
ASCII_OP_SINGLE[38] = (BIN_AND << 4) | 1;
ASCII_OP_SINGLE[124] = (BIN_OR << 4) | 1;

ASCII_OP_DOUBLE_NEXT[60] = 61;
ASCII_OP_DOUBLE[60] = (BIN_LE << 4) | 1;
ASCII_OP_DOUBLE_NEXT[62] = 61;
ASCII_OP_DOUBLE[62] = (BIN_GE << 4) | 1;
ASCII_OP_DOUBLE_NEXT[61] = 61;
ASCII_OP_DOUBLE[61] = (BIN_EQ << 4) | 1;
ASCII_OP_DOUBLE_NEXT[33] = 61;
ASCII_OP_DOUBLE[33] = (BIN_NE << 4) | 1;
ASCII_OP_DOUBLE_NEXT[38] = 38;
ASCII_OP_DOUBLE[38] = (BIN_AND << 4) | 1;
ASCII_OP_DOUBLE_NEXT[124] = 124;
ASCII_OP_DOUBLE[124] = (BIN_OR << 4) | 1;

/**
 * Monomorphic numeric expression AST node for zero-string-allocation evaluation
 * of compiled `{{? ...}}` and `{{calc:...}}` expressions.
 * 컴파일된 `{{? ...}}` 및 `{{calc:...}}` 수식을 문자열 할당 없이 평가하기 위한
 * 단일 형태(monomorphic) 숫자 수식 AST 노드.
 */
export type CalcExpr = {
  kind: number;
  num: number;
  binOp: number;
  key: string;
  left: CalcExpr | null;
  right: CalcExpr | null;
};

type CalcToken = {
  kind: "num" | "var" | "slot" | "expr" | "op" | "lparen" | "rparen";
  num: number;
  key: string;
  expr: CalcExpr | null;
  op: number;
  prec: number;
};

/**
 * Creates a numeric literal `CalcExpr`.
 * 숫자 리터럴 `CalcExpr`를 생성함.
 *
 * @param num - Literal number value. 리터럴 숫자 값.
 * @returns Monomorphic `CalcExpr`. 단일 형태 `CalcExpr`.
 */
function makeNumExpr(num: number): CalcExpr {
  return { kind: CALC_NUM, num, binOp: 0, key: "", left: null, right: null };
}

/**
 * Creates a tempvar or slot lookup `CalcExpr`.
 * 임시 변수 또는 슬롯 조회 `CalcExpr`를 생성함.
 *
 * @param kind - `CALC_TEMPVAR` or `CALC_SLOT`. `CALC_TEMPVAR` 또는 `CALC_SLOT`.
 * @param key - Variable or slot name. 변수 또는 슬롯 이름.
 * @returns Monomorphic `CalcExpr`. 단일 형태 `CalcExpr`.
 */
function makeKeyExpr(kind: number, key: string): CalcExpr {
  return { kind, num: 0, binOp: 0, key, left: null, right: null };
}

/**
 * Creates a binary operator `CalcExpr`.
 * 이항 연산자 `CalcExpr`를 생성함.
 *
 * @param binOp - Binary operator code. 이항 연산자 코드.
 * @param left - Left child expression. 좌측 자식 식.
 * @param right - Right child expression. 우측 자식 식.
 * @returns Monomorphic `CalcExpr`. 단일 형태 `CalcExpr`.
 */
function makeBinExpr(binOp: number, left: CalcExpr, right: CalcExpr): CalcExpr {
  return { kind: CALC_BINOP, num: 0, binOp, key: "", left, right };
}

/**
 * Creates a unary operator `CalcExpr`.
 * 단항 연산자 `CalcExpr`를 생성함.
 *
 * @param kind - `CALC_UNARY_NEG` or `CALC_UNARY_NOT`. `CALC_UNARY_NEG` 또는 `CALC_UNARY_NOT`.
 * @param operand - Operand expression. 피연산자 식.
 * @returns Monomorphic `CalcExpr`. 단일 형태 `CalcExpr`.
 */
function makeUnaryExpr(kind: number, operand: CalcExpr): CalcExpr {
  return { kind, num: 0, binOp: 0, key: "", left: operand, right: null };
}

/**
 * Creates a `CALC_FIXNUM` expression node rounding `operand` to `digits` decimals.
 * `operand`를 소수점 `digits` 자리로 반올림하는 `CALC_FIXNUM` 식 노드를 생성함.
 *
 * @param operand - Inner numeric expression. 내부 숫자 식.
 * @param digits - Non-negative integer decimal places. 음이 아닌 정수 소수 자릿수.
 * @returns Monomorphic `CalcExpr`. 단일 형태 `CalcExpr`.
 */
function makeFixnumExpr(operand: CalcExpr, digits: number): CalcExpr {
  return { kind: CALC_FIXNUM, num: digits, binOp: 0, key: "", left: operand, right: null };
}

/**
 * Decodes an ASCII/Unicode operator at `pos`, returning `[op, prec, width]` or `null`.
 * `pos` 위치의 ASCII/유니코드 연산자를 `[op, 우선순위, 길이]`로 해석함.
 *
 * @param text - Expression text segment. 수식 텍스트 구간.
 * @param pos - Current index. 현재 인덱스.
 * @returns Tuple `[op, prec, width]` or `null`. 튜플 또는 `null`.
 */
function readCalcOp(text: string, pos: number): [number, number, number] | null {
  const c = text.charCodeAt(pos);
  if (c < 128) {
    const single = ASCII_OP_SINGLE[c];
    if (single === 0) return null;
    const expectedNext = ASCII_OP_DOUBLE_NEXT[c];
    if (
      expectedNext !== 0 &&
      pos + 1 < text.length &&
      text.charCodeAt(pos + 1) === expectedNext
    ) {
      const dbl = ASCII_OP_DOUBLE[c];
      return [dbl >> 4, dbl & 15, 2];
    }
    return [single >> 4, single & 15, 1];
  }
  if (c === 0x2264) return [BIN_LE, 1, 1];
  if (c === 0x2265) return [BIN_GE, 1, 1];
  if (c === 0x2260) return [BIN_NE, 1, 1];
  return null;
}

/**
 * Scans a numeric literal starting at `start` in `text`.
 * `text`의 `start` 위치부터 숫자 리터럴을 스캔함.
 *
 * @param text - Expression text segment. 수식 텍스트 구간.
 * @param start - Start offset. 시작 오프셋.
 * @returns Tuple `[value, nextPos]` or `null`. `[값, 다음 위치]` 튜플 또는 `null`.
 */
function readCalcLiteral(text: string, start: number): [number, number] | null {
  let end = start;
  const len = text.length;
  while (end < len) {
    const c = text.charCodeAt(end);
    if ((c >= 48 && c <= 57) || c === 46) {
      end++;
      continue;
    }
    break;
  }
  if (end === start) return null;
  const val = Number.parseFloat(text.slice(start, end));
  if (Number.isNaN(val)) return null;
  return [val, end];
}

/**
 * Consumes one non-whitespace token from `text` at `pos`, pushing it to `tokens`.
 * `text`의 `pos` 위치에서 공백이 아닌 토큰 하나를 소비해 `tokens`에 추가함.
 *
 * @param text - Static text segment. 정적 텍스트 구간.
 * @param pos - Current index. 현재 인덱스.
 * @param tokens - Output token list. 출력 토큰 목록.
 * @returns Next index, or `-1` on unsupported syntax. 다음 인덱스 또는 `-1`.
 */
function stepTextToken(text: string, pos: number, tokens: CalcToken[]): number {
  const c = text.charCodeAt(pos);
  if (c === 40 || c === 41) {
    tokens.push({
      kind: c === 40 ? "lparen" : "rparen",
      num: 0,
      key: "",
      expr: null,
      op: 0,
      prec: 0,
    });
    return pos + 1;
  }
  if ((c >= 48 && c <= 57) || c === 46) {
    const lit = readCalcLiteral(text, pos);
    if (lit === null) return -1;
    tokens.push({ kind: "num", num: lit[0], key: "", expr: null, op: 0, prec: 0 });
    return lit[1];
  }
  const opInfo = readCalcOp(text, pos);
  if (opInfo === null) return -1;
  tokens.push({ kind: "op", num: 0, key: "", expr: null, op: opInfo[0], prec: opInfo[1] });
  return pos + opInfo[2];
}

/**
 * Tokenizes one `OP_TEXT` segment into `tokens`, returning `false` on any
 * unsupported syntax.
 * 하나의 `OP_TEXT` 구간을 `tokens`로 토큰화하며, 미지원 구문이 있으면 `false`를 반환함.
 *
 * @param text - Static text segment. 정적 텍스트 구간.
 * @param tokens - Output token list. 출력 토큰 목록.
 * @returns `true` if tokenized cleanly. 정상 토큰화되면 `true`.
 */
function tokenizeTextSegment(text: string, tokens: CalcToken[]): boolean {
  let pos = 0;
  const len = text.length;
  while (pos < len) {
    const c = text.charCodeAt(pos);
    if (c === 32 || c === 9 || c === 10 || c === 13) {
      pos++;
      continue;
    }
    const next = stepTextToken(text, pos, tokens);
    if (next === -1) return false;
    pos = next;
  }
  return true;
}

/**
 * Extracts a static `0..20` decimal digit count from `OP_FIXNUM`'s second arg.
 * `OP_FIXNUM`의 두 번째 인자에서 정적 `0..20` 소수 자릿수를 추출함.
 *
 * @param argOps - Second argument ops. 두 번째 인자 명령어 목록.
 * @returns Valid digit count, or `-1`. 유효한 자릿수 또는 `-1`.
 */
function readStaticFixnumDigits(argOps: IrNode[] | null): number {
  if (argOps === null || argOps.length !== 1 || argOps[0].op !== OP_TEXT) {
    return -1;
  }
  const d = Number(argOps[0].s1);
  return Number.isInteger(d) && d >= 0 && d <= 20 ? d : -1;
}

/**
 * Converts a nested numeric IR node (`OP_CALC`, `OP_FLOOR`, `OP_ABS`, or
 * static-digits `OP_FIXNUM`) into an embedded `CalcExpr`, or `null`.
 * 중첩 숫자 IR 노드(`OP_CALC`, `OP_FLOOR`, `OP_ABS`, 정적 자릿수 `OP_FIXNUM`)를
 * 내장 `CalcExpr`로 변환하며 불가능하면 `null`을 반환함.
 *
 * @param node - Candidate IR node. 후보 IR 노드.
 * @returns Embedded `CalcExpr` or `null`. 내장 `CalcExpr` 또는 `null`.
 */
function tryEmbedNumericNode(node: IrNode): CalcExpr | null {
  if (node.calc === null) return null;
  if (node.op === OP_CALC) return node.calc;
  if (node.op === OP_FLOOR) return makeUnaryExpr(CALC_FLOOR, node.calc);
  if (node.op === OP_ABS) return makeUnaryExpr(CALC_ABS, node.calc);
  if (node.op !== OP_FIXNUM) return null;
  const digits = readStaticFixnumDigits(node.b);
  return digits === -1 ? null : makeFixnumExpr(node.calc, digits);
}

/**
 * Converts an `IrNode[]` calc expression into a flat token stream.
 * `IrNode[]` 수식을 평탄 토큰 스트림으로 변환함.
 *
 * @param exprOps - Compiled IR ops of the expression. 수식의 컴파일된 IR 명령어.
 * @returns Token list, or `null` to fall back. 토큰 목록 또는 `null`.
 */
function tokenizeCalcIr(exprOps: IrNode[]): CalcToken[] | null {
  const tokens: CalcToken[] = [];
  for (let i = 0; i < exprOps.length; i++) {
    const node = exprOps[i];
    if (node.op === OP_TEXT) {
      if (!tokenizeTextSegment(node.s1, tokens)) return null;
      continue;
    }
    if (node.op === OP_GET_TEMPVAR) {
      tokens.push({ kind: "var", num: 0, key: node.s1, expr: null, op: 0, prec: 0 });
      continue;
    }
    if (node.op === OP_SLOT) {
      tokens.push({ kind: "slot", num: 0, key: node.s1, expr: null, op: 0, prec: 0 });
      continue;
    }
    const embedded = tryEmbedNumericNode(node);
    if (embedded === null) return null;
    tokens.push({ kind: "expr", num: 0, key: "", expr: embedded, op: 0, prec: 0 });
  }
  return tokens;
}

type ParserCursor = {
  tokens: CalcToken[];
  pos: number;
};

/**
 * Parses a unary or parenthesized primary expression.
 * 단항 연산자 또는 괄호로 묶인 기본 식을 파싱함.
 *
 * @param cur - Parser cursor. 파서 커서.
 * @param tok - Current token. 현재 토큰.
 * @returns Parsed `CalcExpr`, or `null`. 파싱된 `CalcExpr` 또는 `null`.
 */
/**
 * Parses a parenthesized sub-expression `( ... )`.
 * 괄호로 묶인 부분 식 `( ... )`을 파싱함.
 *
 * @param cur - Parser cursor. 파서 커서.
 * @returns Parsed inner `CalcExpr`, or `null`. 파싱된 내부 식 또는 `null`.
 */
function parseParenthesized(cur: ParserCursor): CalcExpr | null {
  cur.pos++;
  const inner = parseExprPrec(cur, 1);
  if (
    inner === null ||
    cur.pos >= cur.tokens.length ||
    cur.tokens[cur.pos].kind !== "rparen"
  ) {
    return null;
  }
  cur.pos++;
  return inner;
}

function parseUnaryOrParen(cur: ParserCursor, tok: CalcToken): CalcExpr | null {
  if (tok.kind === "lparen") return parseParenthesized(cur);
  if (tok.kind !== "op") return null;
  if (tok.op === BIN_SUB) {
    cur.pos++;
    const operand = parsePrimary(cur);
    if (operand === null) return null;
    return operand.kind === CALC_NUM
      ? makeNumExpr(-operand.num)
      : makeUnaryExpr(CALC_UNARY_NEG, operand);
  }
  if (tok.op === 0 && tok.prec === 5) {
    cur.pos++;
    const operand = parsePrimary(cur);
    return operand === null ? null : makeUnaryExpr(CALC_UNARY_NOT, operand);
  }
  return null;
}

/**
 * Parses a primary numeric expression (number, tempvar, slot, unary, or parens).
 * 기본 숫자 식(숫자, tempvar, slot, 단항 연산자, 괄호)을 파싱함.
 *
 * @param cur - Parser cursor. 파서 커서.
 * @returns Parsed `CalcExpr`, or `null`. 파싱된 `CalcExpr` 또는 `null`.
 */
function parsePrimary(cur: ParserCursor): CalcExpr | null {
  if (cur.pos >= cur.tokens.length) return null;
  const tok = cur.tokens[cur.pos];
  if (tok.kind === "num") {
    cur.pos++;
    return makeNumExpr(tok.num);
  }
  if (tok.kind === "var") {
    cur.pos++;
    return makeKeyExpr(CALC_TEMPVAR, tok.key);
  }
  if (tok.kind === "slot") {
    cur.pos++;
    return makeKeyExpr(CALC_SLOT, tok.key);
  }
  if (tok.kind === "expr" && tok.expr !== null) {
    cur.pos++;
    return tok.expr;
  }
  return parseUnaryOrParen(cur, tok);
}

/**
 * Parses a binary expression using precedence climbing.
 * 우선순위 상승 방식으로 이항 수식을 파싱함.
 *
 * @param cur - Parser cursor. 파서 커서.
 * @param minPrec - Minimum operator precedence to consume. 소비할 최소 우선순위.
 * @returns Parsed `CalcExpr`, or `null`. 파싱된 `CalcExpr` 또는 `null`.
 */
function parseExprPrec(cur: ParserCursor, minPrec: number): CalcExpr | null {
  let left = parsePrimary(cur);
  if (left === null) return null;
  while (cur.pos < cur.tokens.length) {
    const tok = cur.tokens[cur.pos];
    if (tok.kind !== "op" || tok.op === 0 || tok.prec < minPrec) break;
    cur.pos++;
    const right = parseExprPrec(cur, tok.prec + 1);
    if (right === null) return null;
    left = makeBinExpr(tok.op, left, right);
  }
  return left;
}

/**
 * Compiles an `OP_CALC` IR op list into a direct numeric `CalcExpr` AST when
 * possible, returning `null` to fall back to `calcString`.
 * 가능한 경우 `OP_CALC` IR 명령어 목록을 직접 숫자 평가 `CalcExpr` AST로 컴파일하며,
 * 불가능하면 `calcString` 폴백용 `null`을 반환함.
 *
 * @param exprOps - Compiled IR ops of the expression. 수식의 컴파일된 IR 명령어.
 * @returns Compiled `CalcExpr`, or `null`. 컴파일된 `CalcExpr` 또는 `null`.
 */
export function compileCalcIr(exprOps: IrNode[]): CalcExpr | null {
  const tokens = tokenizeCalcIr(exprOps);
  if (tokens === null || tokens.length === 0) return null;
  const cur: ParserCursor = { tokens, pos: 0 };
  const ast = parseExprPrec(cur, 1);
  if (ast === null || cur.pos !== tokens.length) return null;
  return ast;
}

/**
 * Parses a CBS string value into a number (`NaN` and empty strings become `0`).
 * CBS 문자열 값을 숫자로 변환함(`NaN`과 빈 문자열은 `0`).
 *
 * @param raw - Variable or slot string value. 변수 또는 슬롯 문자열 값.
 * @returns Numeric value. 숫자 값.
 */
function parseVarNum(raw: string | undefined): number {
  if (!raw) return 0;
  const n = Number(raw);
  if (!Number.isNaN(n)) return n;
  const f = Number.parseFloat(raw);
  return Number.isNaN(f) ? 0 : f;
}

export type CalcIrEnv = {
  tempVar: { [key: string]: string };
  numTempVar: { [key: string]: number | undefined };
  slots: { [key: string]: string };
  numSlots: { [key: string]: number | undefined };
};

/**
 * Reads a `#each` slot as a number, caching the parsed value in `env.numSlots`.
 * `#each` 슬롯을 숫자로 읽으며 파싱된 값을 `env.numSlots`에 캐싱함.
 *
 * @param key - Slot variable name. 슬롯 변수 이름.
 * @param env - Active calc variable environment. 활성 수식 변수 환경.
 * @returns Numeric value. 숫자 값.
 */
function readCalcSlotNum(key: string, env: CalcIrEnv): number {
  const ns = env.numSlots[key];
  if (ns !== undefined) return ns;
  const parsed = parseVarNum(env.slots[key]);
  env.numSlots[key] = parsed;
  return parsed;
}

const FIXNUM_POW10: readonly number[] = [
  1, 10, 100, 1000, 1e4, 1e5, 1e6,
];

/**
 * Rounds `v` to `digits` decimal places without string allocation for safe
 * magnitudes (`|v| < 1e9`, `digits <= 6`), falling back to `toFixed` otherwise.
 * 안전한 크기(`|v| < 1e9`, `digits <= 6`)에서는 문자열 할당 없이 `v`를 소수점
 * `digits` 자리로 반올림하며, 그 외에는 `toFixed`로 폴백함.
 *
 * @param v - Numeric value. 숫자 값.
 * @param digits - Decimal places (`0..20`). 소수 자릿수(`0..20`).
 * @returns Rounded number. 반올림된 숫자.
 */
function evalFixnumFast(v: number, digits: number): number {
  if ((v | 0) === v) return v;
  if (digits <= 6 && v > -1e9 && v < 1e9) {
    const scale = FIXNUM_POW10[digits];
    const abs = v < 0 ? -v : v;
    const rounded = Math.round(abs * scale) / scale;
    return v < 0 ? -rounded : rounded;
  }
  return Number(v.toFixed(digits));
}

/**
 * Evaluates a unary `CalcExpr` (`NEG`, `NOT`, `FLOOR`, `ABS`, or `FIXNUM`).
 * 단항 `CalcExpr`(`NEG`, `NOT`, `FLOOR`, `ABS`, `FIXNUM`)을 평가함.
 *
 * @param expr - Unary expression node. 단항 수식 노드.
 * @param env - Active variable/slot environment. 활성 변수·슬롯 환경.
 * @returns Evaluated number. 평가된 숫자.
 */
function evalCalcUnary(expr: CalcExpr, env: CalcIrEnv): number {
  const v = expr.left !== null ? evalCalcIr(expr.left, env) : 0;
  const kind = expr.kind;
  if (kind === CALC_FIXNUM) return evalFixnumFast(v, expr.num);
  if (kind === CALC_FLOOR) return Math.floor(v);
  if (kind === CALC_ABS) return Math.abs(v);
  if (kind === CALC_UNARY_NEG) return -v;
  return v ? 0 : 1;
}

/**
 * Evaluates a compiled `CalcExpr` directly to an IEEE-754 number without
 * allocating intermediate strings.
 * 중간 문자열 할당 없이 컴파일된 `CalcExpr`를 직접 IEEE-754 숫자로 평가함.
 *
 * @param expr - Compiled numeric expression. 컴파일된 숫자 식.
 * @param env - Active variable/slot environment. 활성 변수·슬롯 환경.
 * @returns Evaluated number. 평가된 숫자.
 */
export function evalCalcIr(expr: CalcExpr, env: CalcIrEnv): number {
  const kind = expr.kind;
  if (kind === CALC_NUM) return expr.num;
  if (kind === CALC_TEMPVAR) {
    const nv = env.numTempVar[expr.key];
    return nv !== undefined ? nv : parseVarNum(env.tempVar[expr.key]);
  }
  if (kind === CALC_SLOT) return readCalcSlotNum(expr.key, env);
  if (kind !== CALC_BINOP) return evalCalcUnary(expr, env);
  const a = expr.left !== null ? evalCalcIr(expr.left, env) : 0;
  const b = expr.right !== null ? evalCalcIr(expr.right, env) : 0;
  return BIN_EVALUATORS[expr.binOp](a, b);
}
