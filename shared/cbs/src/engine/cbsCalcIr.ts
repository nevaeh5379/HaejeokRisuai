import {
  numToCbsString,
  parseCbsVarNum,
  type CbsTempVarArena,
} from "./cbsTempVarArena";
import {
  OP_ABS,
  OP_CALC,
  OP_FIXNUM,
  OP_FLOOR,
  OP_GET_TEMPVAR,
  OP_GET_TEMPVAR_DYN,
  OP_SLOT,
  OP_TEXT,
  type IrNode,
} from "./cbsIrTypes";

const CALC_NUM = 0;
const CALC_TEMPVAR = 1;
const CALC_SLOT = 2;
const CALC_BINOP = 3;
const CALC_UNARY_NOT = 4;
const CALC_UNARY_NEG = 5;
const CALC_FLOOR = 6;
const CALC_ABS = 7;
const CALC_FIXNUM = 8;
const CALC_TEMPVAR_DYN = 9;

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

/**
 * Applies an ordering comparison (`<`, `>`, `<=`, `>=`) in place on `rpnStack`.
 * 크기 비교 연산자(`<`, `>`, `<=`, `>=`)를 `rpnStack`에 제자리 적용함.
 *
 * @param op - Ordering operator code. 크기 비교 연산자 코드.
 * @param dst - Destination index (`sp - 2`). 대상 인덱스(`sp - 2`).
 */
function applyRpnOrderOp(op: number, dst: number): void {
  const a = rpnStack[dst];
  const b = rpnStack[dst + 1];
  if (op === BIN_LT) rpnStack[dst] = a < b ? 1 : 0;
  else if (op === BIN_GT) rpnStack[dst] = a > b ? 1 : 0;
  else if (op === BIN_LE) rpnStack[dst] = a <= b ? 1 : 0;
  else rpnStack[dst] = a >= b ? 1 : 0;
}

/**
 * Applies equality or logical binary operators in place on `rpnStack[dst]`.
 * 동등성·논리 이항 연산자를 `rpnStack[dst]`에 제자리 적용함.
 *
 * @param op - Binary operator code. 이항 연산자 코드.
 * @param dst - Destination index (`sp - 2`). 대상 인덱스(`sp - 2`).
 */
function applyRpnEqualityOrLogicOp(op: number, dst: number): void {
  const a = rpnStack[dst];
  const b = rpnStack[dst + 1];
  if (op === BIN_EQ) {
    rpnStack[dst] = a === b ? 1 : 0;
    return;
  }
  if (op === BIN_NE) {
    rpnStack[dst] = a !== b ? 1 : 0;
    return;
  }
  rpnStack[dst] = op === BIN_AND ? a && b : a || b;
}

/**
 * Applies a comparison or logical binary operator in place on `rpnStack[dst]`
 * and `rpnStack[dst + 1]` without boxing numbers across return boundaries.
 * 반환 경계에서 숫자를 박싱하지 않고 `rpnStack[dst]`와 `rpnStack[dst + 1]`에
 * 비교·논리 이항 연산을 제자리 적용해 V8의 `HeapNumber` 박싱을 완전히 제거함.
 *
 * @param op - Binary operator code. 이항 연산자 코드.
 * @param dst - Destination index (`sp - 2`). 대상 인덱스(`sp - 2`).
 */
function applyRpnCompareOp(op: number, dst: number): void {
  if (op >= BIN_LT && op <= BIN_GE) {
    applyRpnOrderOp(op, dst);
    return;
  }
  applyRpnEqualityOrLogicOp(op, dst);
}

/**
 * Applies an arithmetic or comparison binary operator in place on
 * `rpnStack[dst]` and `rpnStack[dst + 1]` using only SMI integer parameters.
 * SMI 정수 매개변수만 사용해 `rpnStack[dst]`와 `rpnStack[dst + 1]`에 산술·비교
 * 이항 연산을 제자리 적용함.
 *
 * @param op - Binary operator code. 이항 연산자 코드.
 * @param dst - Destination index (`sp - 2`). 대상 인덱스(`sp - 2`).
 */
function applyRpnBinOp(op: number, dst: number): void {
  if (op === BIN_ADD) rpnStack[dst] += rpnStack[dst + 1];
  else if (op === BIN_SUB) rpnStack[dst] -= rpnStack[dst + 1];
  else if (op === BIN_MUL) rpnStack[dst] *= rpnStack[dst + 1];
  else if (op === BIN_DIV) rpnStack[dst] /= rpnStack[dst + 1];
  else if (op === BIN_MOD) rpnStack[dst] %= rpnStack[dst + 1];
  else if (op === BIN_POW) rpnStack[dst] = rpnStack[dst] ** rpnStack[dst + 1];
  else applyRpnCompareOp(op, dst);
}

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

const BC_NUM = 0;
const BC_TEMPVAR = 1;
const BC_SLOT = 2;
const BC_TEMPVAR_DYN = 3;
const BC_NEG = 4;
const BC_NOT = 5;
const BC_FLOOR = 6;
const BC_ABS = 7;
const BC_FIXNUM = 8;
const BC_BIN_BASE = 16;

/**
 * Flat RPN bytecode compiled from `CalcExpr` so runtime evaluation runs in a
 * non-recursive loop over a reusable `Float64Array` stack with zero `HeapNumber`
 * boxing.
 * 런타임 평가가 재사용 `Float64Array` 스택 위에서 비재귀 루프로 실행되어
 * `HeapNumber` 박싱이 전혀 발생하지 않도록 `CalcExpr`를 평탄 RPN 바이트코드로
 * 컴파일한 구조.
 */
export type CalcExpr = {
  ops: Uint8Array;
  nums: Float64Array;
  keys: (string | null)[];
  dynKeyOps: (IrNode[] | null)[];
};

type CalcAst = {
  kind: number;
  num: number;
  binOp: number;
  key: string;
  keyOps: IrNode[] | null;
  left: CalcAst | null;
  right: CalcAst | null;
};

type CalcToken = {
  kind: "num" | "var" | "slot" | "expr" | "op" | "lparen" | "rparen";
  num: number;
  key: string;
  expr: CalcAst | null;
  op: number;
  prec: number;
};

/**
 * Creates a numeric literal `CalcAst`.
 * 숫자 리터럴 `CalcAst`를 생성함.
 *
 * @param num - Literal number value. 리터럴 숫자 값.
 * @returns AST node. AST 노드.
 */
function makeNumExpr(num: number): CalcAst {
  return { kind: CALC_NUM, num, binOp: 0, key: "", keyOps: null, left: null, right: null };
}

/**
 * Creates a tempvar or slot lookup `CalcAst`.
 * 임시 변수 또는 슬롯 조회 `CalcAst`를 생성함.
 *
 * @param kind - `CALC_TEMPVAR` or `CALC_SLOT`. `CALC_TEMPVAR` 또는 `CALC_SLOT`.
 * @param key - Variable or slot name. 변수 또는 슬롯 이름.
 * @returns AST node. AST 노드.
 */
function makeKeyExpr(kind: number, key: string): CalcAst {
  return { kind, num: 0, binOp: 0, key, keyOps: null, left: null, right: null };
}

/**
 * Creates a dynamic tempvar lookup `CalcAst` backed by `keyOps`.
 * `keyOps`를 사용하는 동적 임시 변수 조회 `CalcAst`를 생성함.
 *
 * @param keyOps - Compiled key expression ops. 컴파일된 키 수식 명령어.
 * @returns AST node. AST 노드.
 */
function makeDynVarExpr(keyOps: IrNode[]): CalcAst {
  return { kind: CALC_TEMPVAR_DYN, num: 0, binOp: 0, key: "", keyOps, left: null, right: null };
}

/**
 * Creates a binary operator `CalcAst`.
 * 이항 연산자 `CalcAst`를 생성함.
 *
 * @param binOp - Binary operator code. 이항 연산자 코드.
 * @param left - Left child expression. 좌측 자식 식.
 * @param right - Right child expression. 우측 자식 식.
 * @returns AST node. AST 노드.
 */
function makeBinExpr(binOp: number, left: CalcAst, right: CalcAst): CalcAst {
  return { kind: CALC_BINOP, num: 0, binOp, key: "", keyOps: null, left, right };
}

/**
 * Creates a unary operator `CalcAst`.
 * 단항 연산자 `CalcAst`를 생성함.
 *
 * @param kind - Unary kind code. 단항 연산 종류 코드.
 * @param operand - Operand expression. 피연산자 식.
 * @returns AST node. AST 노드.
 */
function makeUnaryExpr(kind: number, operand: CalcAst): CalcAst {
  return { kind, num: 0, binOp: 0, key: "", keyOps: null, left: operand, right: null };
}

/**
 * Creates a `CALC_FIXNUM` expression node rounding `operand` to `digits` decimals.
 * `operand`를 소수점 `digits` 자리로 반올림하는 `CALC_FIXNUM` 식 노드를 생성함.
 *
 * @param operand - Inner numeric expression. 내부 숫자 식.
 * @param digits - Non-negative integer decimal places. 음이 아닌 정수 소수 자릿수.
 * @returns AST node. AST 노드.
 */
function makeFixnumExpr(operand: CalcAst, digits: number): CalcAst {
  return { kind: CALC_FIXNUM, num: digits, binOp: 0, key: "", keyOps: null, left: operand, right: null };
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
/**
 * Appends an already-compiled `CalcExpr` bytecode sequence into `builder`.
 * 이미 컴파일된 `CalcExpr` 바이트코드 시퀀스를 `builder`에 이어 붙임.
 *
 * @param bc - Embedded bytecode. 내장 바이트코드.
 * @param outOps - Target opcode list. 대상 연산 코드 목록.
 * @param outNums - Target number list. 대상 숫자 목록.
 * @param outKeys - Target key list. 대상 키 목록.
 * @param outDyn - Target dynamic key op list. 대상 동적 키 명령어 목록.
 */
type BytecodeBuilder = {
  ops: number[];
  nums: number[];
  keys: (string | null)[];
  dynKeyOps: (IrNode[] | null)[];
};

function appendCompiledBytecode(bc: CalcExpr, b: BytecodeBuilder): void {
  const len = bc.ops.length;
  for (let i = 0; i < len; i++) {
    b.ops.push(bc.ops[i]);
    b.nums.push(bc.nums[i]);
    b.keys.push(bc.keys[i]);
    b.dynKeyOps.push(bc.dynKeyOps[i]);
  }
}

const CALC_EMBEDDED = 10;

type EmbeddedAst = CalcAst & { embedded?: CalcExpr };

/**
 * Wraps an already-compiled `CalcExpr` bytecode as an AST leaf.
 * 이미 컴파일된 `CalcExpr` 바이트코드를 AST 리프로 감쌈.
 *
 * @param bc - Compiled bytecode. 컴파일된 바이트코드.
 * @returns Embedded AST node. 내장 AST 노드.
 */
function makeEmbeddedExpr(bc: CalcExpr): EmbeddedAst {
  return {
    kind: CALC_EMBEDDED,
    num: 0,
    binOp: 0,
    key: "",
    keyOps: null,
    left: null,
    right: null,
    embedded: bc,
  };
}

function tryEmbedNumericNode(node: IrNode): CalcAst | null {
  if (node.op === OP_GET_TEMPVAR_DYN && node.a !== null) {
    return makeDynVarExpr(node.a);
  }
  if (node.calc === null) return null;
  const inner = makeEmbeddedExpr(node.calc);
  if (node.op === OP_CALC) return inner;
  if (node.op === OP_FLOOR) return makeUnaryExpr(CALC_FLOOR, inner);
  if (node.op === OP_ABS) return makeUnaryExpr(CALC_ABS, inner);
  if (node.op !== OP_FIXNUM) return null;
  const digits = readStaticFixnumDigits(node.b);
  return digits === -1 ? null : makeFixnumExpr(inner, digits);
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
function parseParenthesized(cur: ParserCursor): CalcAst | null {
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

function parseUnaryOrParen(cur: ParserCursor, tok: CalcToken): CalcAst | null {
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
 * @returns Parsed `CalcAst`, or `null`. 파싱된 `CalcAst` 또는 `null`.
 */
function parsePrimary(cur: ParserCursor): CalcAst | null {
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
 * @returns Parsed `CalcAst`, or `null`. 파싱된 `CalcAst` 또는 `null`.
 */
function parseExprPrec(cur: ParserCursor, minPrec: number): CalcAst | null {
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
 * Pushes a single bytecode instruction into `b`.
 * 단일 바이트코드 명령어를 `b`에 추가함.
 *
 * @param b - Bytecode builder. 바이트코드 빌더.
 * @param op - Bytecode opcode. 바이트코드 연산 코드.
 * @param num - Numeric payload. 숫자 페이로드.
 * @param key - Key payload. 키 페이로드.
 */
function emitInst(
  b: BytecodeBuilder,
  op: number,
  num: number,
  key: string | null,
): void {
  b.ops.push(op);
  b.nums.push(num);
  b.keys.push(key);
  b.dynKeyOps.push(null);
}

/**
 * Maps a unary `CalcAst.kind` to its RPN bytecode opcode.
 * 단항 `CalcAst.kind`를 RPN 바이트코드 연산 코드로 매핑함.
 *
 * @param kind - AST kind code. AST 종류 코드.
 * @returns Bytecode opcode. 바이트코드 연산 코드.
 */
function unaryKindToBcOp(kind: number): number {
  if (kind === CALC_UNARY_NEG) return BC_NEG;
  if (kind === CALC_UNARY_NOT) return BC_NOT;
  if (kind === CALC_FLOOR) return BC_FLOOR;
  if (kind === CALC_ABS) return BC_ABS;
  return BC_FIXNUM;
}

/**
 * Emits post-order RPN bytecode for `ast` into `b`.
 * `ast`에 대한 후위 RPN 바이트코드를 `b`에 방출함.
 *
 * @param ast - Expression AST node. 수식 AST 노드.
 * @param b - Bytecode builder. 바이트코드 빌더.
 */
/**
 * Emits bytecode for a leaf `CalcAst` node (`NUM`, `TEMPVAR`, `SLOT`,
 * `TEMPVAR_DYN`, or `EMBEDDED`), returning `true` if handled.
 * 리프 `CalcAst` 노드의 바이트코드를 방출하고 처리했으면 `true`를 반환함.
 *
 * @param ast - Expression AST node. 수식 AST 노드.
 * @param b - Bytecode builder. 바이트코드 빌더.
 * @returns `true` if `ast` was a leaf. 리프 노드였으면 `true`.
 */
function emitAstLeaf(ast: EmbeddedAst, b: BytecodeBuilder): boolean {
  const k = ast.kind;
  if (k === CALC_NUM) {
    emitInst(b, BC_NUM, ast.num, null);
    return true;
  }
  if (k === CALC_TEMPVAR || k === CALC_SLOT) {
    emitInst(b, k === CALC_TEMPVAR ? BC_TEMPVAR : BC_SLOT, 0, ast.key);
    return true;
  }
  if (k === CALC_TEMPVAR_DYN) {
    b.ops.push(BC_TEMPVAR_DYN);
    b.nums.push(0);
    b.keys.push(null);
    b.dynKeyOps.push(ast.keyOps);
    return true;
  }
  if (k === CALC_EMBEDDED && ast.embedded !== undefined) {
    appendCompiledBytecode(ast.embedded, b);
    return true;
  }
  return false;
}

function emitAstBytecode(ast: EmbeddedAst, b: BytecodeBuilder): void {
  if (emitAstLeaf(ast, b)) return;
  if (ast.left !== null) emitAstBytecode(ast.left, b);
  if (ast.kind === CALC_BINOP) {
    if (ast.right !== null) emitAstBytecode(ast.right, b);
    emitInst(b, BC_BIN_BASE + ast.binOp, 0, null);
    return;
  }
  emitInst(b, unaryKindToBcOp(ast.kind), ast.num, null);
}

/**
 * Compiles an `OP_CALC` IR op list into flat RPN `CalcExpr` bytecode when
 * possible, returning `null` to fall back to `calcString`.
 * 가능한 경우 `OP_CALC` IR 명령어 목록을 평탄 RPN `CalcExpr` 바이트코드로
 * 컴파일하며, 불가능하면 `calcString` 폴백용 `null`을 반환함.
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
  const b: BytecodeBuilder = { ops: [], nums: [], keys: [], dynKeyOps: [] };
  emitAstBytecode(ast, b);
  return {
    ops: new Uint8Array(b.ops),
    nums: new Float64Array(b.nums),
    keys: b.keys,
    dynKeyOps: b.dynKeyOps,
  };
}

export type CalcIrEnv = {
  arena: CbsTempVarArena | null;
  tempVar: { [key: string]: string };
  numTempVar: { [key: string]: number | undefined };
  slots: { [key: string]: string };
  numSlots: { [key: string]: number | undefined };
  writeDynVarNumTo: (keyOps: IrNode[], target: Float64Array, idx: number) => void;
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
  const parsed = parseCbsVarNum(env.slots[key]);
  env.numSlots[key] = parsed;
  return parsed;
}

const FIXNUM_POW10: readonly number[] = [
  1, 10, 100, 1000, 1e4, 1e5, 1e6,
];

let rpnStack = new Float64Array(64);
let rpnDepth = 0;

/**
 * Rounds `rpnStack[topIdx]` in place to `digits` decimal places without
 * string allocation for safe magnitudes.
 * 안전한 크기에서 문자열 할당 없이 `rpnStack[topIdx]`를 소수점 `digits` 자리로
 * 제자리 반올림함.
 *
 * @param topIdx - Target stack slot index. 대상 스택 슬롯 인덱스.
 * @param digits - Decimal places (`0..20`). 소수 자릿수(`0..20`).
 */
function applyRpnFixnum(topIdx: number, digits: number): void {
  const v = rpnStack[topIdx];
  if ((v | 0) === v) return;
  if (digits <= 6 && v > -1e9 && v < 1e9) {
    const scale = FIXNUM_POW10[digits];
    const abs = v < 0 ? -v : v;
    const rounded = Math.round(abs * scale) / scale;
    rpnStack[topIdx] = v < 0 ? -rounded : rounded;
    return;
  }
  rpnStack[topIdx] = Number(v.toFixed(digits));
}

function applyRpnUnary(op: number, topIdx: number, argNum: number): void {
  if (op === BC_FIXNUM) {
    applyRpnFixnum(topIdx, argNum);
    return;
  }
  const v = rpnStack[topIdx];
  if (op === BC_FLOOR) rpnStack[topIdx] = Math.floor(v);
  else if (op === BC_ABS) rpnStack[topIdx] = Math.abs(v);
  else if (op === BC_NEG) rpnStack[topIdx] = -v;
  else rpnStack[topIdx] = v ? 0 : 1;
}

/**
 * Writes a `BC_TEMPVAR` numeric value directly into `rpnStack[sp]` without
 * returning a `double` across a function boundary (zero `HeapNumber` boxing).
 * 함수 경계로 `double`을 반환하지 않고(`HeapNumber` 박싱 0) `BC_TEMPVAR`의
 * 숫자 값을 `rpnStack[sp]`에 직접 기록함.
 *
 * @param key - Variable name. 변수 이름.
 * @param env - Active calc environment. 활성 수식 환경.
 * @param sp - Target stack slot index. 대상 스택 슬롯 인덱스.
 */
function loadRpnTempVar(key: string, env: CalcIrEnv, sp: number): void {
  const arena = env.arena;
  if (arena !== null) {
    const id = arena.keyToId.get(key);
    if (id === undefined) {
      rpnStack[sp] = 0;
      return;
    }
    const sg = arena.slotGen[id];
    const g = arena.gen;
    if (sg === (g | 1)) {
      rpnStack[sp] = arena.numVals[id];
      return;
    }
    rpnStack[sp] = sg === g ? parseCbsVarNum(arena.strVals[id]) : 0;
    return;
  }
  const nv = env.numTempVar[key];
  rpnStack[sp] = nv !== undefined ? nv : parseCbsVarNum(env.tempVar[key]);
}

/**
 * Evaluates RPN `CalcExpr` bytecode onto `rpnStack[base]` in a single
 * non-recursive loop so intermediate floats stay unboxed in registers/typed-array.
 * 중간 실수가 박싱되지 않도록 단일 비재귀 루프로 RPN `CalcExpr` 바이트코드를
 * `rpnStack[base]`에 평가함.
 *
 * @param expr - Compiled RPN bytecode. 컴파일된 RPN 바이트코드.
 * @param env - Active variable/slot environment. 활성 변수·슬롯 환경.
 * @returns Stack index holding the final result (`base`). 최종 결과가 저장된 스택 인덱스.
 */
/**
 * Grows `rpnStack` when `needed` exceeds its current capacity.
 * `needed`가 현재 용량을 넘으면 `rpnStack`을 확장함.
 *
 * @param needed - Minimum required stack slots. 필요한 최소 스택 슬롯 수.
 */
function ensureRpnCapacity(needed: number): void {
  if (needed <= rpnStack.length) return;
  const grown = new Float64Array(Math.max(rpnStack.length * 2, needed + 16));
  grown.set(rpnStack);
  rpnStack = grown;
}

/**
 * Loads a dynamic tempvar operand onto `rpnStack[sp]`, preserving `rpnDepth`.
 * `rpnDepth`를 보존하며 동적 임시 변수 피연산자를 `rpnStack[sp]`에 로드함.
 *
 * @param dyn - Dynamic key op list or `null`. 동적 키 명령어 목록 또는 `null`.
 * @param env - Active calc environment. 활성 수식 환경.
 * @param sp - Target stack slot index. 대상 스택 슬롯 인덱스.
 * @param base - Outer frame base depth. 상위 프레임 기준 깊이.
 */
function loadRpnDynVar(
  dyn: IrNode[] | null,
  env: CalcIrEnv,
  sp: number,
  base: number,
): void {
  rpnDepth = sp;
  if (dyn !== null) env.writeDynVarNumTo(dyn, rpnStack, sp);
  else rpnStack[sp] = 0;
  rpnDepth = base;
}

function evalCalcToStack(expr: CalcExpr, env: CalcIrEnv): number {
  const ops = expr.ops;
  const nums = expr.nums;
  const keys = expr.keys;
  const len = ops.length;
  const base = rpnDepth;
  ensureRpnCapacity(base + len + 4);
  let sp = base;
  for (let i = 0; i < len; i++) {
    const op = ops[i];
    if (op >= BC_BIN_BASE) {
      sp--;
      applyRpnBinOp(op - BC_BIN_BASE, sp - 1);
    } else if (op === BC_NUM) {
      rpnStack[sp++] = nums[i];
    } else if (op === BC_TEMPVAR) {
      loadRpnTempVar(keys[i] ?? "", env, sp++);
    } else if (op === BC_SLOT) {
      rpnStack[sp++] = readCalcSlotNum(keys[i] ?? "", env);
    } else if (op === BC_TEMPVAR_DYN) {
      loadRpnDynVar(expr.dynKeyOps[i], env, sp++, base);
    } else {
      applyRpnUnary(op, sp - 1, nums[i]);
    }
  }
  return base;
}

/**
 * Evaluates `expr` and writes the unboxed `Float64` result directly into
 * `arena.numVals[dstId]` without returning a `number` across a JS call boundary.
 * JS 호출 경계로 `number`를 반환하지 않고 `expr` 결과를 언박싱된 `Float64`로
 * `arena.numVals[dstId]`에 직접 기록함.
 *
 * @param expr - Compiled RPN bytecode. 컴파일된 RPN 바이트코드.
 * @param env - Active calc environment. 활성 수식 환경.
 * @param arena - Target tempvar arena. 대상 임시 변수 아레나.
 * @param dstId - Destination slot ID. 대상 슬롯 ID.
 */
export function evalCalcIrToArena(
  expr: CalcExpr,
  env: CalcIrEnv,
  arena: CbsTempVarArena,
  dstId: number,
): void {
  const base = evalCalcToStack(expr, env);
  arena.numVals[dstId] = rpnStack[base];
  arena.slotGen[dstId] = arena.gen | 1;
}

/**
 * Evaluates `expr` and returns whether its result equals `1`, avoiding
 * `HeapNumber` boxing across the return boundary for `#when` conditions.
 * `#when` 조건에서 반환 경계의 `HeapNumber` 박싱을 피하며 `expr` 결과가
 * `1`인지 여부를 불리언으로 반환함.
 *
 * @param expr - Compiled RPN bytecode. 컴파일된 RPN 바이트코드.
 * @param env - Active calc environment. 활성 수식 환경.
 * @returns `true` if result equals `1`. 결과가 `1`이면 `true`.
 */
export function evalCalcIrIsOne(expr: CalcExpr, env: CalcIrEnv): boolean {
  const base = evalCalcToStack(expr, env);
  return rpnStack[base] === 1;
}

/**
 * Wraps an existing `CalcExpr` bytecode with a single trailing unary opcode
 * (`floor` or `abs`) so `{{settempvar:k:{{floor:...}}}}` / `{{abs:...}}` can
 * execute directly as `OP_SET_TEMPVAR_CALC`.
 * 기존 `CalcExpr` 바이트코드 끝에 단항 연산(`floor` 또는 `abs`)을 붙여
 * `{{settempvar:k:{{floor:...}}}}` / `{{abs:...}}`가 `OP_SET_TEMPVAR_CALC`로
 * 직접 실행되도록 함.
 *
 * @param inner - Inner compiled bytecode. 내부 컴파일된 바이트코드.
 * @param kind - `"floor"` or `"abs"`. `"floor"` 또는 `"abs"`.
 * @returns Wrapped `CalcExpr`. 감싼 `CalcExpr`.
 */
export function wrapCalcBytecodeUnary(
  inner: CalcExpr,
  kind: "floor" | "abs",
): CalcExpr {
  const len = inner.ops.length;
  const ops = new Uint8Array(len + 1);
  ops.set(inner.ops);
  ops[len] = kind === "floor" ? BC_FLOOR : BC_ABS;
  const nums = new Float64Array(len + 1);
  nums.set(inner.nums);
  const keys = inner.keys.slice();
  keys.push(null);
  const dynKeyOps = inner.dynKeyOps.slice();
  dynKeyOps.push(null);
  return { ops, nums, keys, dynKeyOps };
}

/**
 * Evaluates `expr` and converts the unboxed `rpnStack[base]` value directly to
 * its CBS string form without returning a boxed `HeapNumber`.
 * 박싱된 `HeapNumber`를 반환하지 않고 `expr`의 언박싱된 `rpnStack[base]` 값을
 * 직접 CBS 문자열로 변환함.
 *
 * @param expr - Compiled RPN bytecode. 컴파일된 RPN 바이트코드.
 * @param env - Active variable/slot environment. 활성 변수·슬롯 환경.
 * @returns Stringified numeric result. 문자열화된 숫자 결과.
 */
export function evalCalcIrToString(expr: CalcExpr, env: CalcIrEnv): string {
  const base = evalCalcToStack(expr, env);
  return numToCbsString(rpnStack[base]);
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
  const base = evalCalcToStack(expr, env);
  return rpnStack[base];
}
