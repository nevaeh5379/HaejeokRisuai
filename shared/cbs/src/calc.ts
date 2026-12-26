const OP_LPAREN = 0;
const OP_LT = 1;
const OP_GT = 2;
const OP_OR = 3;
const OP_AND = 4;
const OP_LE = 5;
const OP_GE = 6;
const OP_EQ = 7;
const OP_NE = 8;
const OP_ADD = 9;
const OP_SUB = 10;
const OP_MUL = 11;
const OP_DIV = 12;
const OP_MOD = 13;
const OP_POW = 14;
const OP_NOT = 15;

const OP_PRECEDENCE = new Uint8Array([
  0, // LPAREN
  1, // LT
  1, // GT
  1, // OR
  1, // AND
  1, // LE
  1, // GE
  1, // EQ
  1, // NE
  2, // ADD
  2, // SUB
  3, // MUL
  3, // DIV
  3, // MOD
  4, // POW
  5, // NOT
]);

/**
 * Applies a boolean operator (`&&`, `||`, `!`) to `(a, b)`.
 * 논리 연산자(`&&`, `||`, `!`)를 `(a, b)`에 적용함.
 *
 * @param op - Operator code. 연산자 코드.
 * @param a - Left operand. 좌측 피연산자.
 * @param b - Right operand. 우측 피연산자.
 * @returns Computed numeric result. 계산된 숫자 결과.
 */
function applyBoolCalcOp(op: number, a: number, b: number): number {
  if (op === OP_AND) return a && b;
  if (op === OP_OR) return a || b;
  if (op === OP_NOT) return b ? 0 : 1;
  return 0;
}

/**
 * Applies an ordering comparison (`<`, `>`, `<=`, `>=`) to `(a, b)`.
 * 크기 비교 연산자(`<`, `>`, `<=`, `>=`)를 `(a, b)`에 적용함.
 *
 * @param op - Operator code. 연산자 코드.
 * @param a - Left operand. 좌측 피연산자.
 * @param b - Right operand. 우측 피연산자.
 * @returns `1` or `0`. `1` 또는 `0`.
 */
function applyOrderCalcOp(op: number, a: number, b: number): number {
  if (op === OP_LT) return a < b ? 1 : 0;
  if (op === OP_GT) return a > b ? 1 : 0;
  if (op === OP_LE) return a <= b ? 1 : 0;
  return a >= b ? 1 : 0;
}

/**
 * Applies a comparison or boolean operator `op` to `(a, b)`.
 * 비교 또는 논리 연산자 `op`를 `(a, b)`에 적용함.
 *
 * @param op - Operator code. 연산자 코드.
 * @param a - Left operand. 좌측 피연산자.
 * @param b - Right operand. 우측 피연산자.
 * @returns Computed numeric result. 계산된 숫자 결과.
 */
function applyLogicCalcOp(op: number, a: number, b: number): number {
  if (op === OP_LT || op === OP_GT || op === OP_LE || op === OP_GE) {
    return applyOrderCalcOp(op, a, b);
  }
  if (op === OP_EQ) return a === b ? 1 : 0;
  if (op === OP_NE) return a !== b ? 1 : 0;
  return applyBoolCalcOp(op, a, b);
}

/**
 * Applies operator `op` to `(a, b)` using direct jump-table switches so V8
 * avoids indirect function-array calls in hot calc loops.
 * 핫 수식 루프에서 간접 함수 배열 호출을 피하도록 직접 분기 switch로
 * 연산자 `op`를 `(a, b)`에 적용함.
 *
 * @param op - Operator code. 연산자 코드.
 * @param a - Left operand. 좌측 피연산자.
 * @param b - Right operand. 우측 피연산자.
 * @returns Computed numeric result. 계산된 숫자 결과.
 */
function applyCalcOp(op: number, a: number, b: number): number {
  switch (op) {
    case OP_ADD:
      return a + b;
    case OP_SUB:
      return a - b;
    case OP_MUL:
      return a * b;
    case OP_DIV:
      return a / b;
    case OP_MOD:
      return a % b;
    case OP_POW:
      return a ** b;
    default:
      return applyLogicCalcOp(op, a, b);
  }
}

// Single-character ASCII operator lookup (0 = not an operator).
const ASCII_SINGLE_OP = new Uint8Array(128);
ASCII_SINGLE_OP[43] = OP_ADD; // '+'
ASCII_SINGLE_OP[45] = OP_SUB; // '-'
ASCII_SINGLE_OP[42] = OP_MUL; // '*'
ASCII_SINGLE_OP[47] = OP_DIV; // '/'
ASCII_SINGLE_OP[37] = OP_MOD; // '%'
ASCII_SINGLE_OP[94] = OP_POW; // '^'
ASCII_SINGLE_OP[60] = OP_LT; // '<'
ASCII_SINGLE_OP[62] = OP_GT; // '>'
ASCII_SINGLE_OP[61] = OP_EQ; // '='
ASCII_SINGLE_OP[33] = OP_NOT; // '!'
ASCII_SINGLE_OP[38] = OP_AND; // '&'
ASCII_SINGLE_OP[124] = OP_OR; // '|'

// Second character code that upgrades an ASCII single op into a 2-char op.
const ASCII_DOUBLE_SECOND = new Uint8Array(128);
const ASCII_DOUBLE_OP = new Uint8Array(128);
ASCII_DOUBLE_SECOND[60] = 61; // '<='
ASCII_DOUBLE_OP[60] = OP_LE;
ASCII_DOUBLE_SECOND[62] = 61; // '>='
ASCII_DOUBLE_OP[62] = OP_GE;
ASCII_DOUBLE_SECOND[61] = 61; // '=='
ASCII_DOUBLE_OP[61] = OP_EQ;
ASCII_DOUBLE_SECOND[33] = 61; // '!='
ASCII_DOUBLE_OP[33] = OP_NE;
ASCII_DOUBLE_SECOND[38] = 38; // '&&'
ASCII_DOUBLE_OP[38] = OP_AND;
ASCII_DOUBLE_SECOND[124] = 124; // '||'
ASCII_DOUBLE_OP[124] = OP_OR;

// Reusable state & stacks for synchronous single-pass evaluation (zero per-call allocation).
let valStack = new Float64Array(256);
let opStack = new Uint8Array(256);

type CalcState = {
  valTop: number;
  opTop: number;
  expectOperand: boolean;
};

const sharedCalcState: CalcState = {
  valTop: 0,
  opTop: 0,
  expectOperand: true,
};

/**
 * Pushes a numeric operand onto the reusable value stack, growing it on demand.
 * 재사용 값 스택에 숫자 피연산자를 푸시하며, 필요 시 버퍼를 확장함.
 *
 * @param state - Active evaluation state. 현재 평가 상태.
 * @param value - Numeric value to push. 푸시할 숫자 값.
 */
function pushVal(state: CalcState, value: number): void {
  const idx = state.valTop;
  if (idx >= valStack.length) {
    const grown = new Float64Array(valStack.length * 2);
    grown.set(valStack);
    valStack = grown;
  }
  valStack[idx] = value;
  state.valTop = idx + 1;
}

/**
 * Pushes an operator code onto the reusable operator stack, growing it on demand.
 * 재사용 연산자 스택에 연산자 코드를 푸시하며, 필요 시 버퍼를 확장함.
 *
 * @param state - Active evaluation state. 현재 평가 상태.
 * @param op - Operator code. 연산자 코드.
 */
function pushOp(state: CalcState, op: number): void {
  const idx = state.opTop;
  if (idx >= opStack.length) {
    const grown = new Uint8Array(opStack.length * 2);
    grown.set(opStack);
    opStack = grown;
  }
  opStack[idx] = op;
  state.opTop = idx + 1;
}

/**
 * Pops the top operator and applies it to the top two values on the value stack.
 * 최상단 연산자를 꺼내 값 스택의 상위 두 값에 적용함.
 *
 * @param state - Active evaluation state. 현재 평가 상태.
 */
function reduceTopOperator(state: CalcState): void {
  const op = opStack[--state.opTop];
  const b = state.valTop > 0 ? valStack[--state.valTop] : 0;
  const a = state.valTop > 0 ? valStack[--state.valTop] : 0;
  pushVal(state, applyCalcOp(op, a, b));
}

/**
 * Emits an incoming operator, reducing higher-precedence stacked operators first.
 * 새 연산자를 처리하기 전에 우선순위가 높은 스택 연산자를 먼저 환원함.
 *
 * @param state - Active evaluation state. 현재 평가 상태.
 * @param op - Incoming operator code. 새로 들어온 연산자 코드.
 */
function emitOperator(state: CalcState, op: number): void {
  if (state.expectOperand) {
    pushVal(state, 0);
  }
  const curPrec = OP_PRECEDENCE[op];
  const isRightAssoc = op === OP_NOT;
  while (state.opTop > 0) {
    const topOp = opStack[state.opTop - 1];
    if (topOp === OP_LPAREN) break;
    const topPrec = OP_PRECEDENCE[topOp];
    if (isRightAssoc ? curPrec >= topPrec : curPrec > topPrec) break;
    reduceTopOperator(state);
  }
  pushOp(state, op);
  state.expectOperand = true;
}

/**
 * Checks whether `code` is an ASCII whitespace character.
 * `code`가 ASCII 공백 문자인지 확인함.
 *
 * @param code - UTF-16 character code. UTF-16 문자 코드.
 * @returns `true` for whitespace. 공백이면 `true`.
 */
function isWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13;
}

/**
 * Checks whether `code` is an ASCII decimal digit (`0`-`9`).
 * `code`가 ASCII 숫자(`0`-`9`)인지 확인함.
 *
 * @param code - UTF-16 character code. UTF-16 문자 코드.
 * @returns `true` for digits. 숫자면 `true`.
 */
function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

/**
 * Checks whether a numeric literal starts at `pos` (digit or `.`).
 * `pos` 위치에서 숫자 리터럴(숫자 또는 `.`)이 시작하는지 확인함.
 *
 * @param text - Source expression. 원본 수식.
 * @param pos - Starting offset. 시작 오프셋.
 * @returns `true` when a number starts at `pos`. 숫자가 시작되면 `true`.
 */
function isNumberStart(text: string, pos: number): boolean {
  if (pos >= text.length) return false;
  const code = text.charCodeAt(pos);
  return isDigit(code) || code === 46;
}

/**
 * Scans the optional scientific-notation exponent suffix (`e+5`, `E-3`) and
 * returns the end index, or `-1` when no valid exponent is present.
 * 선택적 지수 표기 접미사(`e+5`, `E-3`)를 스캔해 끝 인덱스를 반환하며,
 * 유효한 지수가 없으면 `-1`을 반환함.
 *
 * @param text - Source expression. 원본 수식.
 * @param expIndex - Offset of `e` or `E`. `e` 또는 `E`의 오프셋.
 * @returns End offset of the exponent, or `-1`. 지수 끝 오프셋 또는 `-1`.
 */
function scanExponentEnd(text: string, expIndex: number): number {
  const len = text.length;
  let end = expIndex + 1;
  if (end < len) {
    const sign = text.charCodeAt(end);
    if (sign === 43 || sign === 45) end++;
  }
  const digitStart = end;
  while (end < len && isDigit(text.charCodeAt(end))) end++;
  return end > digitStart ? end : -1;
}

let lastFracVal = 0;
let lastFracHasDigits = false;

/**
 * Scans digits after a decimal point without allocating a tuple, writing the
 * fraction and digit flag to module-level slots and returning the next offset.
 * 튜플을 할당하지 않고 소수점 뒤의 숫자를 스캔해 모듈 슬롯에 소수부와 숫자
 * 발견 여부를 기록하고 다음 오프셋을 반환함.
 *
 * @param text - Source expression. 원본 수식.
 * @param dotPos - Offset of `.`. `.`의 오프셋.
 * @returns Next offset after fraction digits. 소수부 숫자 뒤의 다음 오프셋.
 */
function readFraction(text: string, dotPos: number): number {
  const len = text.length;
  let i = dotPos + 1;
  let frac = 0;
  let scale = 1;
  let found = false;
  while (i < len) {
    const c = text.charCodeAt(i);
    if (!isDigit(c)) break;
    frac = frac * 10 + (c - 48);
    scale *= 10;
    found = true;
    i++;
  }
  lastFracVal = frac / scale;
  lastFracHasDigits = found;
  return i;
}

/**
 * Attempts to parse a scientific-notation suffix at `expPos` and returns the
 * end index alongside the unsigned parsed value, or `null` when absent.
 * `expPos` 위치의 지수 표기 접미사를 파싱해 끝 인덱스와 부호 없는 값을 반환하며,
 * 지수 표기가 없으면 `null`을 반환함.
 *
 * @param text - Source expression. 원본 수식.
 * @param start - Start offset of the whole number. 전체 숫자의 시작 오프셋.
 * @param expPos - Offset of `e` or `E`. `e` 또는 `E`의 오프셋.
 * @returns Tuple `[expEnd, parsedValue]`, or `null`. `[끝 오프셋, 파싱된 값]` 튜플 또는 `null`.
 */
function tryReadExponent(
  text: string,
  start: number,
  expPos: number,
): [number, number] | null {
  const c = text.charCodeAt(expPos);
  if (c !== 101 && c !== 69) return null;
  const expEnd = scanExponentEnd(text, expPos);
  if (expEnd === -1) return null;
  return [expEnd, Number.parseFloat(text.slice(start, expEnd))];
}

/**
 * Pushes a signed parsed value onto the stack and marks an operand as read.
 * 부호가 적용된 파싱 값을 스택에 푸시하고 피연산자를 읽었음을 표시함.
 *
 * @param state - Active evaluation state. 현재 평가 상태.
 * @param value - Unsigned numeric value. 부호 없는 숫자 값.
 * @param negative - Whether to negate `value`. 음수 변환 여부.
 */
function commitNumber(
  state: CalcState,
  value: number,
  negative: boolean,
): void {
  pushVal(state, negative ? -value : value);
  state.expectOperand = false;
}

/**
 * Parses a decimal number starting at `start` without allocating substrings in
 * the common integer/decimal path, pushing the value onto the value stack.
 * 일반적인 정수·소수 경로에서 부분 문자열을 할당하지 않고 `start`부터 숫자를
 * 파싱해 값 스택에 푸시함.
 *
 * @param text - Source expression. 원본 수식.
 * @param start - Starting offset of the numeric literal. 숫자 리터럴 시작 오프셋.
 * @param negative - Whether a unary minus preceded this literal. 단항 마이너스 여부.
 * @param state - Active evaluation state. 현재 평가 상태.
 * @returns Index immediately after the consumed number. 숫자가 끝난 직후 인덱스.
 */
function readNumber(
  text: string,
  start: number,
  negative: boolean,
  state: CalcState,
): number {
  const len = text.length;
  let i = start;
  let value = 0;

  while (i < len && isDigit(text.charCodeAt(i))) {
    value = value * 10 + (text.charCodeAt(i) - 48);
    i++;
  }
  let hasDigits = i > start;

  if (i < len && text.charCodeAt(i) === 46 /* '.' */) {
    i = readFraction(text, i);
    value += lastFracVal;
    hasDigits = hasDigits || lastFracHasDigits;
  }

  const exp = i < len ? tryReadExponent(text, start, i) : null;
  if (exp !== null) {
    if (!Number.isNaN(exp[1])) commitNumber(state, exp[1], negative);
    return exp[0];
  }

  if (hasDigits) commitNumber(state, value, negative);
  return i;
}

/**
 * Checks whether `text` matches ASCII `null` (case-insensitive) at `pos`.
 * `pos` 위치에서 대소문자 구분 없이 `null`과 일치하는지 확인함.
 *
 * @param text - Source expression. 원본 수식.
 * @param pos - Starting offset. 시작 오프셋.
 * @returns `true` if `null` starts at `pos`. `null`로 시작하면 `true`.
 */
function matchesNullKeyword(text: string, pos: number): boolean {
  if (pos + 4 > text.length) return false;
  const c0 = text.charCodeAt(pos) | 32;
  const c1 = text.charCodeAt(pos + 1) | 32;
  const c2 = text.charCodeAt(pos + 2) | 32;
  const c3 = text.charCodeAt(pos + 3) | 32;
  return c0 === 110 && c1 === 117 && c2 === 108 && c3 === 108;
}

/**
 * Decodes a 1- or 2-character operator at `pos`, returning `(opCode << 2) | width`,
 * or `0` when `pos` does not start an operator.
 * `pos` 위치의 1~2글자 연산자를 해석해 `(opCode << 2) | width`를 반환하며,
 * 연산자가 아니면 `0`을 반환함.
 *
 * @param text - Source expression. 원본 수식.
 * @param pos - Current offset. 현재 오프셋.
 * @returns Packed operator code and character width, or `0`. 패킹된 연산자 코드와 길이, 또는 `0`.
 */
function matchOperator(text: string, pos: number): number {
  const c = text.charCodeAt(pos);
  if (c < 128) {
    const single = ASCII_SINGLE_OP[c];
    if (single === 0) return 0;
    const expectedSecond = ASCII_DOUBLE_SECOND[c];
    if (
      expectedSecond !== 0 &&
      pos + 1 < text.length &&
      text.charCodeAt(pos + 1) === expectedSecond
    ) {
      return (ASCII_DOUBLE_OP[c] << 2) | 2;
    }
    return (single << 2) | 1;
  }
  if (c === 0x2264) return (OP_LE << 2) | 1; // '≤'
  if (c === 0x2265) return (OP_GE << 2) | 1; // '≥'
  if (c === 0x2260) return (OP_NE << 2) | 1; // '≠'
  return 0;
}

/**
 * Handles a closing parenthesis `)` by reducing stacked operators down to the
 * matching `(` (if any).
 * 닫는 괄호 `)`를 만나면 짝이 맞는 `(`까지 스택의 연산자를 환원함.
 *
 * @param state - Active evaluation state. 현재 평가 상태.
 */
function handleRightParen(state: CalcState): void {
  if (state.expectOperand) {
    pushVal(state, 0);
  }
  while (state.opTop > 0 && opStack[state.opTop - 1] !== OP_LPAREN) {
    reduceTopOperator(state);
  }
  if (state.opTop > 0 && opStack[state.opTop - 1] === OP_LPAREN) {
    state.opTop--;
  }
  state.expectOperand = false;
}

/**
 * Handles a unary minus when `expectOperand` is true: negates a following
 * numeric literal directly or emits `0 - ...` for parenthesized expressions.
 * `expectOperand`가 참일 때 단항 마이너스를 처리함: 뒤따르는 숫자 리터럴은 직접
 * 음수로 파싱하고, 괄호 식 등에는 `0 - ...` 형태로 처리함.
 *
 * @param text - Source expression. 원본 수식.
 * @param pos - Offset of `-`. `-`의 오프셋.
 * @param state - Active evaluation state. 현재 평가 상태.
 * @returns Next offset after processing. 처리 후 다음 오프셋.
 */
function handleUnaryMinus(
  text: string,
  pos: number,
  state: CalcState,
): number {
  let nextPos = pos + 1;
  while (nextPos < text.length && isWhitespace(text.charCodeAt(nextPos))) {
    nextPos++;
  }
  if (isNumberStart(text, nextPos)) {
    return readNumber(text, nextPos, true, state);
  }
  emitOperator(state, OP_SUB);
  return pos + 1;
}

/**
 * Consumes an operator or `null` keyword starting at `pos`.
 * `pos` 위치에서 연산자 또는 `null` 키워드를 소비함.
 *
 * @param text - Source expression. 원본 수식.
 * @param pos - Current offset. 현재 오프셋.
 * @param code - Character code at `pos`. `pos`의 문자 코드.
 * @param state - Active evaluation state. 현재 평가 상태.
 * @returns Next offset after processing. 처리 후 다음 오프셋.
 */
function stepOperatorOrKeyword(
  text: string,
  pos: number,
  code: number,
  state: CalcState,
): number {
  const packed = matchOperator(text, pos);
  if (packed !== 0) {
    emitOperator(state, packed >> 2);
    return pos + (packed & 3);
  }
  if ((code === 110 || code === 78) && matchesNullKeyword(text, pos)) {
    pushVal(state, 0);
    state.expectOperand = false;
    return pos + 4;
  }
  return pos + 1;
}

/**
 * Consumes one token from `text` starting at `pos` and updates `state`.
 * `pos`부터 토큰 하나를 소비하고 `state`를 갱신함.
 *
 * @param text - Source expression. 원본 수식.
 * @param pos - Current non-whitespace offset. 현재 공백이 아닌 오프셋.
 * @param state - Active evaluation state. 현재 평가 상태.
 * @returns Next offset after the consumed token. 토큰 소비 후 다음 오프셋.
 */
function stepCalcToken(text: string, pos: number, state: CalcState): number {
  const code = text.charCodeAt(pos);
  if (code === 40 /* '(' */) {
    pushOp(state, OP_LPAREN);
    state.expectOperand = true;
    return pos + 1;
  }
  if (code === 41 /* ')' */) {
    handleRightParen(state);
    return pos + 1;
  }
  if (isDigit(code) || code === 46 /* '.' */) {
    return readNumber(text, pos, false, state);
  }
  if (code === 45 /* '-' */ && state.expectOperand) {
    return handleUnaryMinus(text, pos, state);
  }
  return stepOperatorOrKeyword(text, pos, code, state);
}

/**
 * Evaluates a numeric/boolean expression slice `text[start..end)` without
 * allocating a substring.
 * 부분 문자열을 할당하지 않고 `text[start..end)` 범위의 숫자·논리 수식을 계산함.
 *
 * @param text - Source string containing the expression. 수식이 포함된 원본 문자열.
 * @param start - Inclusive start offset. 포함 시작 오프셋.
 * @param end - Exclusive end offset. 미포함 끝 오프셋.
 * @returns Evaluated numeric result. 계산된 숫자 결과.
 */
/**
 * Flushes remaining stacked operators and returns the final numeric value.
 * 스택에 남은 연산자를 모두 환원하고 최종 숫자 값을 반환함.
 *
 * @param state - Active evaluation state. 현재 평가 상태.
 * @returns Evaluated numeric result. 계산된 숫자 결과.
 */
function finalizeCalcState(state: CalcState): number {
  if (state.expectOperand && state.opTop > 0) {
    pushVal(state, 0);
  }
  while (state.opTop > 0) {
    if (opStack[state.opTop - 1] === OP_LPAREN) {
      state.opTop--;
      continue;
    }
    reduceTopOperator(state);
  }
  return state.valTop > 0 ? valStack[state.valTop - 1] : 0;
}

export function calcStringRange(
  text: string,
  start: number,
  end: number,
): number {
  const state = sharedCalcState;
  state.valTop = 0;
  state.opTop = 0;
  state.expectOperand = true;
  let pos = start;

  while (pos < end) {
    if (isWhitespace(text.charCodeAt(pos))) {
      pos++;
      continue;
    }
    const nextPos = stepCalcToken(text, pos, state);
    pos = nextPos > end ? end : nextPos;
  }

  return finalizeCalcState(state);
}

/**
 * Checks whether `code` is a radix prefix letter (`x`, `X`, `b`, `B`, `o`, `O`).
 * `code`가 진법 접두 문자(`x`, `X`, `b`, `B`, `o`, `O`)인지 확인함.
 *
 * @param code - UTF-16 character code. UTF-16 문자 코드.
 * @returns `true` if radix prefix character. 진법 접두 문자이면 `true`.
 */
function isRadixPrefixChar(code: number): boolean {
  const lower = code | 32;
  return lower === 120 /* 'x' */ || lower === 98 /* 'b' */ || lower === 111 /* 'o' */;
}

/**
 * Parses a CBS string value as a strict decimal number, returning `NaN` when
 * the string is empty, non-numeric, or contains operators/hex so callers can
 * safely fall back to full textual expansion.
 * CBS 문자열 값을 엄격한 10진 숫자로 파싱하며, 빈 문자열·비숫자·연산자·16진수
 * 등이 포함되면 호출자가 전체 텍스트 확장으로 안전하게 폴백할 수 있도록 `NaN`을 반환함.
 *
 * @param raw - Raw variable string value. 원본 변수 문자열 값.
 * @returns Parsed number, or `NaN` to signal fallback. 파싱된 숫자 또는 폴백 신호 `NaN`.
 */
function parseStrictDecimal(raw: string | undefined): number {
  if (!raw) return Number.NaN;
  const c0 = raw.charCodeAt(0);
  if (!isDigit(c0) && c0 !== 45 /* '-' */ && c0 !== 46 /* '.' */) {
    return Number.NaN;
  }
  if (raw.length > 1 && isRadixPrefixChar(raw.charCodeAt(1))) {
    return Number.NaN;
  }
  return Number(raw);
}

/**
 * Finds the colon offset of `tempvar:` or `gettempvar:` at `bodyStart`, or `-1`.
 * `bodyStart`의 `tempvar:` 또는 `gettempvar:` 콜론 오프셋을 반환하며 없으면 `-1`.
 *
 * @param text - Full source string. 전체 원본 문자열.
 * @param bodyStart - Offset right after `{{`. `{{` 직후 오프셋.
 * @returns Colon offset, or `-1`. 콜론 오프셋 또는 `-1`.
 */
function matchTempVarColonPos(text: string, bodyStart: number): number {
  const c0 = text.charCodeAt(bodyStart);
  if (c0 === 116 /* 't' */ && text.startsWith("tempvar:", bodyStart)) {
    return bodyStart + 7;
  }
  if (c0 === 103 /* 'g' */ && text.startsWith("gettempvar:", bodyStart)) {
    return bodyStart + 10;
  }
  return -1;
}

/**
 * Scans a flat `{{tempvar:key}}` body from `keyStart` to `}}`, recording the
 * closing position and key end in module-level slots without allocation.
 * `keyStart`부터 `}}`까지 단순 `{{tempvar:key}}` 본문을 스캔하며, 할당 없이
 * 닫힘 위치와 키 끝 오프셋을 기록함.
 *
 * @param text - Full source string. 전체 원본 문자열.
 * @param keyStart - Start offset of key name. 키 이름 시작 오프셋.
 * @param isDouble - Whether `::` separator is used. `::` 구분자 사용 여부.
 * @returns Closing `}}` offset, or `-1`. 닫는 `}}` 오프셋 또는 `-1`.
 */
let scannedKeyEnd = -1;

function scanFlatTempVarClose(
  text: string,
  keyStart: number,
  isDouble: boolean,
): number {
  const limit = text.length - 1;
  let keyEnd = -1;
  for (let i = keyStart; i < limit; i++) {
    const c = text.charCodeAt(i);
    if (c === 123 /* '{' */) return -1;
    if (c === 125 /* '}' */ && text.charCodeAt(i + 1) === 125) {
      scannedKeyEnd = keyEnd === -1 ? i : keyEnd;
      return i;
    }
    if (keyEnd === -1 && c === 58 && (!isDouble || text.charCodeAt(i + 1) === 58)) {
      keyEnd = i;
    }
  }
  return -1;
}

/**
 * Resolves an inline `{{tempvar:...}}` or `{{gettempvar:...}}` tag at
 * `text[bodyStart..)` into a numeric operand on `sharedCalcState`, returning
 * the index immediately after `}}` or `-1` to bail out.
 * `text[bodyStart..)`의 인라인 `{{tempvar:...}}` 또는 `{{gettempvar:...}}`
 * 태그를 `sharedCalcState`의 숫자 피연산자로 해석해 `}}` 직후 인덱스를 반환하며,
 * 지원하지 않는 형태면 `-1`을 반환함.
 *
 * @param text - Full source string. 전체 원본 문자열.
 * @param bodyStart - Offset immediately after `{{`. `{{` 직후 오프셋.
 * @param tempVar - Session string tempvar map. 세션 문자열 임시 변수 맵.
 * @param numTempVar - Session numeric tempvar shadow map. 세션 숫자 임시 변수 섀도 맵.
 * @returns Offset immediately after `}}`, or `-1` on bailout. `}}` 직후 오프셋 또는 `-1`.
 */
function stepInlineTempVar(
  text: string,
  bodyStart: number,
  tempVar: { [key: string]: string },
  numTempVar: { [key: string]: number | undefined } | null,
): number {
  const colonPos = matchTempVarColonPos(text, bodyStart);
  if (colonPos === -1) return -1;

  const isDouble = text.charCodeAt(colonPos + 1) === 58 /* ':' */;
  const keyStart = colonPos + (isDouble ? 2 : 1);
  const closePos = scanFlatTempVarClose(text, keyStart, isDouble);
  if (closePos === -1) return -1;

  const key = text.slice(keyStart, scannedKeyEnd);
  let val = numTempVar !== null ? numTempVar[key] : undefined;
  if (val === undefined) {
    val = parseStrictDecimal(tempVar[key]);
    if (Number.isNaN(val)) return -1;
  }

  commitNumber(sharedCalcState, val, false);
  return closePos + 2;
}

let lastCalcClosePos = -1;

/**
 * Returns the closing `}}` index recorded by the most recent
 * `calcCbsUntilClose` call.
 * 직전 `calcCbsUntilClose` 호출이 기록한 닫는 `}}` 인덱스를 반환함.
 *
 * @returns Index of `}}`, or `-1`. `}}`의 인덱스 또는 `-1`.
 */
export function getLastCalcClosePos(): number {
  return lastCalcClosePos;
}

/**
 * Evaluates a CBS calc expression starting at `start` up to its closing `}}`
 * in a single pass with zero intermediate string allocations. Records the
 * closing `}}` offset (readable via `getLastCalcClosePos()`) and returns `NaN`
 * to signal fallback.
 * `start`부터 닫는 `}}`까지의 CBS 수식을 중간 문자열 할당 없이 단일 패스로
 * 평가함. 닫는 `}}` 오프셋을 기록(`getLastCalcClosePos()`로 조회)하며,
 * 폴백이 필요하면 `NaN`을 반환함.
 *
 * @param text - Full source string. 전체 원본 문자열.
 * @param start - Inclusive expression start offset. 수식 시작 오프셋.
 * @param tempVar - Session string tempvar map. 세션 문자열 임시 변수 맵.
 * @param numTempVar - Optional numeric shadow map. 선택적 숫자 섀도 맵.
 * @returns Evaluated finite number, or `NaN` to fall back. 계산된 숫자 또는 폴백 신호 `NaN`.
 */
/**
 * Consumes one non-whitespace token inside `calcCbsUntilClose`, returning the
 * next offset or `-1` on bailout.
 * `calcCbsUntilClose` 내부에서 공백이 아닌 토큰 하나를 소비해 다음 오프셋
 * 또는 폴백 신호 `-1`을 반환함.
 *
 * @param text - Full source string. 전체 원본 문자열.
 * @param pos - Current non-whitespace offset. 현재 오프셋.
 * @param tempVar - Session string tempvar map. 세션 문자열 임시 변수 맵.
 * @param numTempVar - Optional numeric shadow map. 선택적 숫자 섀도 맵.
 * @returns Next offset, or `-1` to bail out. 다음 오프셋 또는 `-1`.
 */
function stepCbsCalcToken(
  text: string,
  pos: number,
  tempVar: { [key: string]: string },
  numTempVar: { [key: string]: number | undefined } | null,
): number {
  const code = text.charCodeAt(pos);
  if (code === 36 /* '$' */ || code === 64 /* '@' */) return -1;
  if (code === 123 /* '{' */) {
    if (text.charCodeAt(pos + 1) !== 123) return -1;
    return stepInlineTempVar(text, pos + 2, tempVar, numTempVar);
  }
  return stepCalcToken(text, pos, sharedCalcState);
}

export function calcCbsUntilClose(
  text: string,
  start: number,
  tempVar: { [key: string]: string },
  numTempVar: { [key: string]: number | undefined } | null,
): number {
  const state = sharedCalcState;
  state.valTop = 0;
  state.opTop = 0;
  state.expectOperand = true;
  const len = text.length;
  let pos = start;

  while (pos < len) {
    const code = text.charCodeAt(pos);
    if (isWhitespace(code)) {
      pos++;
      continue;
    }
    if (code === 125 /* '}' */ && text.charCodeAt(pos + 1) === 125) {
      lastCalcClosePos = pos;
      return finalizeCalcState(state);
    }
    pos = stepCbsCalcToken(text, pos, tempVar, numTempVar);
    if (pos === -1) return Number.NaN;
  }

  return Number.NaN;
}

/**
 * Evaluates a pure numeric/boolean expression string with parentheses and returns the number.
 * Variable tokens (`$var`, `@var`) must be replaced before calling this function.
 * 괄호가 포함된 순수 숫자/논리 수식 문자열을 계산해 숫자로 반환함.
 * 변수 토큰(`$var`, `@var`)은 호출 전에 미리 치환되어 있어야 함.
 *
 * @param text - Numeric/boolean expression string. 숫자/논리 수식 문자열.
 * @returns Evaluated numeric result. 계산된 숫자 결과.
 */
export function calcString(text: string): number {
  return calcStringRange(text, 0, text.length);
}
