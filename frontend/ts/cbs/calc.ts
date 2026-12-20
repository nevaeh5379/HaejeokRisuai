function toRPN(expression: string): string {
  let outputQueue = "";
  const operatorStack: string[] = [];
  const operators: Record<
    string,
    { precedence: number; associativity: "Left" | "Right" }
  > = {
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
  const operatorsKeys = Object.keys(operators);

  expression = expression.replace(/\s+/g, "");
  const expression2: string[] = [];

  let lastToken = "";

  for (let i = 0; i < expression.length; i++) {
    const char = expression[i];
    if (
      char === "-" &&
      (i === 0 ||
        operatorsKeys.includes(expression[i - 1]) ||
        expression[i - 1] === "(")
    ) {
      lastToken += char;
    } else if (operatorsKeys.includes(char)) {
      if (lastToken !== "") expression2.push(lastToken);
      else expression2.push("0");

      lastToken = "";
      expression2.push(char);
    } else lastToken += char;
  }

  if (lastToken !== "") expression2.push(lastToken);
  else expression2.push("0");

  expression2.forEach((token) => {
    if (parseFloat(token) || token === "0") outputQueue += token + " ";
    else if (operatorsKeys.includes(token)) {
      while (
        operatorStack.length > 0 &&
        ((operators[token].associativity === "Left" &&
          operators[token].precedence <=
            operators[operatorStack[operatorStack.length - 1]].precedence) ||
          (operators[token].associativity === "Right" &&
            operators[token].precedence <
              operators[operatorStack[operatorStack.length - 1]].precedence))
      ) {
        outputQueue += operatorStack.pop() + " ";
      }

      operatorStack.push(token);
    }
  });

  while (operatorStack.length > 0) outputQueue += operatorStack.pop() + " ";

  return outputQueue.trim();
}

function calculateRPN(expression: string): number {
  const stack: number[] = [];

  expression.split(" ").forEach((token) => {
    if (parseFloat(token) || token === "0") stack.push(parseFloat(token));
    else {
      const b = stack.pop() ?? 0;
      const a = stack.pop() ?? 0;
      switch (token) {
        case "+":
          stack.push(a + b);
          break;
        case "-":
          stack.push(a - b);
          break;
        case "*":
          stack.push(a * b);
          break;
        case "/":
          stack.push(a / b);
          break;
        case "^":
          stack.push(a ** b);
          break;
        case "%":
          stack.push(a % b);
          break;
        case "<":
          stack.push(a < b ? 1 : 0);
          break;
        case ">":
          stack.push(a > b ? 1 : 0);
          break;
        case "|":
          stack.push(a || b);
          break;
        case "&":
          stack.push(a && b);
          break;
        case "≤":
          stack.push(a <= b ? 1 : 0);
          break;
        case "≥":
          stack.push(a >= b ? 1 : 0);
          break;
        case "=":
          stack.push(a === b ? 1 : 0);
          break;
        case "≠":
          stack.push(a !== b ? 1 : 0);
          break;
        case "!":
          stack.push(b ? 0 : 1);
          break;
      }
    }
  });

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
 * 괄호가 포함된 순수 숫자/논리 수식 문자열을 계산해 숫자로 반환합니다.
 * 변수 토큰(`$var`, `@var`)은 이 함수를 부르기 전에 미리 치환되어 있어야 합니다.
 *
 * @param text - Numeric/boolean expression string. 숫자/논리 수식 문자열입니다.
 * @returns Evaluated numeric result. 계산된 숫자 결과입니다.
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
