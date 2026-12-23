type RpnOperator = {
  precedence: number;
  associativity: "Left" | "Right";
};

const RPN_OPERATORS: Record<string, RpnOperator> = {
  "+": { precedence: 2, associativity: "Left" },
  "-": { precedence: 2, associativity: "Left" },
  "*": { precedence: 3, associativity: "Left" },
  "/": { precedence: 3, associativity: "Left" },
  "^": { precedence: 4, associativity: "Left" },
  "%": { precedence: 3, associativity: "Left" },
  "<": { precedence: 1, associativity: "Left" },
  ">": { precedence: 1, associativity: "Left" },
  "|": { precedence: 1, associativity: "Left" },
  "&": { precedence: 1, associativity: "Left" },
  "≤": { precedence: 1, associativity: "Left" },
  "≥": { precedence: 1, associativity: "Left" },
  "=": { precedence: 1, associativity: "Left" },
  "≠": { precedence: 1, associativity: "Left" },
  "!": { precedence: 5, associativity: "Right" },
};

const RPN_OPERATOR_KEYS = Object.keys(RPN_OPERATORS);

const RPN_OPERATIONS: ReadonlyMap<string, (a: number, b: number) => number> =
  new Map([
    ["+", (a, b) => a + b],
    ["-", (a, b) => a - b],
    ["*", (a, b) => a * b],
    ["/", (a, b) => a / b],
    ["^", (a, b) => a ** b],
    ["%", (a, b) => a % b],
    ["<", (a, b) => (a < b ? 1 : 0)],
    [">", (a, b) => (a > b ? 1 : 0)],
    ["|", (a, b) => a || b],
    ["&", (a, b) => a && b],
    ["≤", (a, b) => (a <= b ? 1 : 0)],
    ["≥", (a, b) => (a >= b ? 1 : 0)],
    ["=", (a, b) => (a === b ? 1 : 0)],
    ["≠", (a, b) => (a !== b ? 1 : 0)],
    ["!", (_a, b) => (b ? 0 : 1)],
  ]);

/**
 * Splits a whitespace-free math expression into number and operator tokens,
 * inserting `"0"` where an operand is missing.
 * 공백이 제거된 수식 문자열을 숫자·연산자 토큰으로 나누고, 피연산자가 빠진 자리는 `"0"`으로 채움.
 *
 * @param expression - Whitespace-free expression text. 공백이 제거된 수식 문자열.
 * @returns Token list in source order. 원본 순서를 유지한 토큰 목록.
 */
function tokenizeExpression(expression: string): string[] {
  const tokens: string[] = [];
  let lastToken = "";

  const isUnaryMinus = (index: number): boolean =>
    index === 0 ||
    RPN_OPERATOR_KEYS.includes(expression[index - 1]) ||
    expression[index - 1] === "(";

  for (let i = 0; i < expression.length; i++) {
    const char = expression[i];
    if (char === "-" && isUnaryMinus(i)) {
      lastToken += char;
    } else if (RPN_OPERATOR_KEYS.includes(char)) {
      tokens.push(lastToken === "" ? "0" : lastToken);
      lastToken = "";
      tokens.push(char);
    } else {
      lastToken += char;
    }
  }

  tokens.push(lastToken === "" ? "0" : lastToken);
  return tokens;
}

/**
 * Checks whether the stack's top operator must be emitted before `current`.
 * `current` 연산자를 처리하기 전에 스택 최상단 연산자를 먼저 출력해야 하는지 확인함.
 *
 * @param top - Operator currently on top of the operator stack. 연산자 스택 최상단 연산자.
 * @param current - Incoming operator token. 새로 들어온 연산자 토큰.
 * @returns `true` when the top operator should be popped first. 최상단 연산자를 먼저 꺼내야 하면 `true`.
 */
function shouldPopOperator(top: string, current: string): boolean {
  const topOperator = RPN_OPERATORS[top];
  const currentOperator = RPN_OPERATORS[current];
  if (currentOperator.associativity === "Left") {
    return currentOperator.precedence <= topOperator.precedence;
  }
  return currentOperator.precedence < topOperator.precedence;
}

function toRPN(expression: string): string {
  const tokens = tokenizeExpression(expression.replace(/\s+/g, ""));
  let outputQueue = "";
  const operatorStack: string[] = [];

  for (const token of tokens) {
    if (Number.parseFloat(token) || token === "0") {
      outputQueue += token + " ";
    } else if (RPN_OPERATOR_KEYS.includes(token)) {
      while (
        operatorStack.length > 0 &&
        shouldPopOperator(operatorStack[operatorStack.length - 1], token)
      ) {
        outputQueue += operatorStack.pop() + " ";
      }

      operatorStack.push(token);
    }
  }

  while (operatorStack.length > 0) outputQueue += operatorStack.pop() + " ";

  return outputQueue.trim();
}

function calculateRPN(expression: string): number {
  const stack: number[] = [];

  for (const token of expression.split(" ")) {
    if (Number.parseFloat(token) || token === "0") {
      stack.push(Number.parseFloat(token));
      continue;
    }
    const b = stack.pop() ?? 0;
    const a = stack.pop() ?? 0;
    const operation = RPN_OPERATIONS.get(token);
    if (operation) stack.push(operation(a, b));
  }

  if (stack.length === 0) return 0;

  return stack.pop() ?? 0;
}

function executeRPNCalculation(text: string): number {
  const normalized = text
    .replace(/&&/g, "&")
    .replace(/\|\|/g, "|")
    .replace(/<=/g, "≤")
    .replace(/>=/g, "≥")
    .replace(/==/g, "=")
    .replace(/!=/g, "≠")
    .replace(/null/gi, "0");
  return calculateRPN(toRPN(normalized));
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
  const depthText: string[] = [""];

  for (let i = 0; i < text.length; i++) {
    if (text[i] === "(") depthText.push("");
    else if (text[i] === ")" && depthText.length > 1) {
      const result = executeRPNCalculation(depthText.pop() ?? "");
      depthText[depthText.length - 1] += result;
    } else depthText[depthText.length - 1] += text[i];
  }

  return executeRPNCalculation(depthText.join(""));
}
