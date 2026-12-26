import type {
  triggerCondition,
} from "../../../../shared/protocol/domain/triggers.ts";
import type { triggerscript } from "../../../../shared/protocol/domain/triggers.ts";
import type { TriggerRuntime } from "./triggerRuntime";
import { getEffectAt } from "./triggerEffectTypes";

function compareCondition(
  operator:
    | "="
    | "!="
    | ">"
    | "<"
    | ">="
    | "<="
    | "null"
    | "true",
  varValue: string,
  conditionValue: string,
): boolean {
  switch (operator) {
    case "true":
      return varValue === "true" || varValue === "1";
    case "=":
      return varValue === conditionValue;
    case "!=":
      return varValue !== conditionValue;
    case ">":
      return !(Number(varValue) <= Number(conditionValue));
    case "<":
      return !(Number(varValue) >= Number(conditionValue));
    case ">=":
      return !(Number(varValue) < Number(conditionValue));
    case "<=":
      return !(Number(varValue) > Number(conditionValue));
    case "null":
      return varValue === "null";
  }
}

const MAX_CONDITION_REGEX_CACHE = 64;
const conditionRegexCache = new Map<string, RegExp>();

/**
 * Compiles and caches a trigger condition regular expression in a bounded map.
 * 트리거 조건 정규식을 컴파일하여 상한 맵에 캐시함.
 *
 * @param pattern - Regex pattern string. 정규식 패턴 문자열.
 * @returns Compiled RegExp instance. 컴파일된 RegExp 인스턴스.
 */
function getConditionRegex(pattern: string): RegExp {
  const cached = conditionRegexCache.get(pattern);
  if (cached) return cached;
  const compiled = new RegExp(pattern);
  if (conditionRegexCache.size >= MAX_CONDITION_REGEX_CACHE) {
    const oldest = conditionRegexCache.keys().next().value;
    if (oldest !== undefined) conditionRegexCache.delete(oldest);
  }
  conditionRegexCache.set(pattern, compiled);
  return compiled;
}

function evaluateExistsCondition(
  runtime: TriggerRuntime,
  condition: Extract<triggerCondition, { type: "exists" }>,
): boolean {
  const conditionValue = runtime.parseText(condition.value);
  const val = runtime.parseText(conditionValue);
  const da = runtime.chat.message
    .slice(0 - condition.depth)
    .map((item) => item.data)
    .join(" ");
  if (condition.type2 === "strict") return da.split(" ").includes(val);
  if (condition.type2 === "loose") {
    return da.toLowerCase().includes(val.toLowerCase());
  }
  return getConditionRegex(val).test(da);
}

function evaluateCondition(
  runtime: TriggerRuntime,
  condition: triggerCondition,
): boolean {
  if (condition.type === "exists") {
    return evaluateExistsCondition(runtime, condition);
  }
  let varValue: string;
  if (condition.type === "var") {
    varValue = runtime.getVar(condition.var);
  } else if (condition.type === "chatindex") {
    varValue = runtime.chat.message.length.toString();
  } else {
    varValue = condition.var;
  }
  const conditionValue = runtime.parseText(condition.value);
  const parsedVarValue = runtime.parseText(varValue);
  return compareCondition(
    condition.operator,
    parsedVarValue,
    conditionValue,
  );
}

function evaluateConditions(runtime: TriggerRuntime, trigger: triggerscript): boolean {
  for (const condition of trigger.conditions) {
    if (!evaluateCondition(runtime, condition)) return false;
  }
  return true;
}

export function shouldRunTrigger(
  runtime: TriggerRuntime,
  trigger: triggerscript,
): boolean {
  const firstEffect = getEffectAt(trigger.effect, 0);
  const isLua =
    firstEffect?.type === "triggercode" ||
    firstEffect?.type === "triggerlua";
  if (!isLua) {
    if (runtime.arg.manualName) {
      if (trigger.comment !== runtime.arg.manualName) return false;
    } else if (runtime.mode !== trigger.type) {
      return false;
    }
  }
  return evaluateConditions(runtime, trigger);
}
