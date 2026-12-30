import { calcString, substituteCalcVars } from "../../cbs";
import type { EffectHandlerEntry } from "./triggerEffectTypes";
import type { TriggerRuntime } from "./triggerRuntime";
import {
  getOptionalJsonItem,
  parseJsonObjectText,
} from "./triggerJson";

type EffectLike = Parameters<EffectHandlerEntry[1]>[2];
type ReplacementArg =
  | string
  | number
  | Record<string, string>
  | undefined;

function handleMakeDictVar(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2MakeDictVar") return;
  if (effect.var.startsWith("{") && effect.var.endsWith("}")) {
    runtime.aborted = true;
    return;
  }
  runtime.setVarText(effect.var, "{}");
}

function handleClearDict(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2ClearDict") return;
  if (effect.var.startsWith("{") && effect.var.endsWith("}")) {
    runtime.aborted = true;
    return;
  }
  runtime.setVarText(effect.var, "{}");
}

function readDictVar(runtime: TriggerRuntime, effect: EffectLike): object | null {
  if (
    effect.type !== "v2GetDictVar" &&
    effect.type !== "v2SetDictVar" &&
    effect.type !== "v2DeleteDictKey" &&
    effect.type !== "v2HasDictKey" &&
    effect.type !== "v2GetDictSize" &&
    effect.type !== "v2GetDictKeys" &&
    effect.type !== "v2GetDictValues"
  ) {
    return null;
  }
  const varValue = runtime.resolveValue(effect.var, effect.varType);
  return parseJsonObjectText(varValue);
}

function handleGetDictVar(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2GetDictVar") return;
  const dict = readDictVar(runtime, effect);
  if (!dict) {
    runtime.setVarText(effect.outputVar, "null");
    return;
  }
  const key = runtime.resolveValue(effect.key, effect.keyType);
  runtime.setVarText(
    effect.outputVar,
    getOptionalJsonItem(dict, key) === undefined
      ? "null"
      : String(getOptionalJsonItem(dict, key)),
  );
}

function handleSetDictVar(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2SetDictVar") return;
  if (effect.varType === "value") return;
  const value = runtime.resolveValue(effect.value, effect.valueType);
  const key = runtime.resolveValue(effect.key, effect.keyType);
  const dict = readDictVar(runtime, effect);
  if (!dict) {
    runtime.setVarText(effect.var, JSON.stringify({ [key]: value }));
    return;
  }
  const updated = Object.fromEntries([...Object.entries(dict), [key, value]]);
  runtime.setVarText(effect.var, JSON.stringify(updated));
}

function handleDeleteDictKey(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2DeleteDictKey") return;
  if (effect.varType === "value") return;
  const dict = readDictVar(runtime, effect);
  if (!dict) {
    runtime.setVarText(effect.var, "{}");
    return;
  }
  const key = runtime.resolveValue(effect.key, effect.keyType);
  const updated = Object.fromEntries(
    Object.entries(dict).filter(([entryKey]) => entryKey !== key),
  );
  runtime.setVarText(effect.var, JSON.stringify(updated));
}

function handleHasDictKey(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2HasDictKey") return;
  const dict = readDictVar(runtime, effect);
  if (!dict) {
    runtime.setVarText(effect.outputVar, "0");
    return;
  }
  const key = runtime.resolveValue(effect.key, effect.keyType);
  runtime.setVarText(effect.outputVar, Object.hasOwn(dict, key) ? "1" : "0");
}

function handleGetDictSize(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2GetDictSize") return;
  const dict = readDictVar(runtime, effect);
  if (!dict) {
    runtime.setVarText(effect.outputVar, "0");
    return;
  }
  runtime.setVarText(effect.outputVar, Object.keys(dict).length.toString());
}

function handleGetDictKeys(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2GetDictKeys") return;
  const dict = readDictVar(runtime, effect);
  if (!dict) {
    runtime.setVarText(effect.outputVar, "[]");
    return;
  }
  runtime.setVarText(effect.outputVar, JSON.stringify(Object.keys(dict)));
}

function handleGetDictValues(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2GetDictValues") return;
  const dict = readDictVar(runtime, effect);
  if (!dict) {
    runtime.setVarText(effect.outputVar, "[]");
    return;
  }
  runtime.setVarText(effect.outputVar, JSON.stringify(Object.values(dict)));
}

function handleCalculate(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2Calculate") return;
  try {
    const rawExpression = runtime.resolveValue(
      effect.expression,
      effect.expressionType,
    );
    const expression = substituteCalcVars(
      rawExpression,
      runtime.target,
      (name) => runtime.getVar(name),
    );
    const result = calcString(expression);
    runtime.setVarText(effect.outputVar, result.toString());
  } catch {
    runtime.setVarText(effect.outputVar, "0");
  }
}

function collectReplacementGroups(
  args: readonly ReplacementArg[],
): (string | number | undefined)[] {
  const groups: (string | number | undefined)[] = [];
  for (let i = 0; i < args.length - 2; i++) {
    const arg = args[i];
    if (typeof arg === "string" || typeof arg === "number") {
      groups.push(arg);
    } else {
      groups.push(undefined);
    }
  }
  return groups;
}

function groupToReplacementString(
  group: string | number | undefined,
): string {
  if (typeof group === "string") return group;
  if (typeof group === "number") return group.toString();
  return "";
}

function expandReplacement(
  match: string,
  args: readonly ReplacementArg[],
  resultFormat: string,
  replacement: string,
): string {
  const groups = collectReplacementGroups(args);
  const targetGroupMatch = resultFormat.match(/^\$(\d+)$/);
  if (targetGroupMatch) {
    const targetIndex = Number(targetGroupMatch[1]);
    if (targetIndex === 0) return replacement;
    const targetGroup = groups[targetIndex - 1];
    if (targetGroup) {
      return match.replace(String(targetGroup), replacement);
    }
  }
  return resultFormat
    .replace(/\$[0-9]+/g, (placeholder) => {
      const index = Number(placeholder.slice(1));
      if (index === 0) return match;
      const group = groups[index - 1];
      return group ? groupToReplacementString(group) : "";
    })
    .replace(/\$&/g, match)
    .replace(/\$\$/g, "$");
}

function applyReplaceString(
  runtime: TriggerRuntime,
  effect: Extract<EffectLike, { type: "v2ReplaceString" }>,
): string {
  const source = runtime.resolveValue(effect.source, effect.sourceType);
  const regexPattern = runtime.resolveValue(effect.regex, effect.regexType);
  const resultFormat = runtime.resolveValue(effect.result, effect.resultType);
  const replacement = runtime.resolveValue(
    effect.replacement,
    effect.replacementType,
  );
  const flags = runtime.resolveValue(effect.flags, effect.flagsType);
  const regex = new RegExp(regexPattern, flags);
  return source.replace(regex, (match: string, ...args: ReplacementArg[]) =>
    expandReplacement(match, args, resultFormat, replacement),
  );
}

function handleReplaceString(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2ReplaceString") return;
  try {
    runtime.setVarText(effect.outputVar, applyReplaceString(runtime, effect));
  } catch {
    const source = runtime.resolveValue(effect.source, effect.sourceType);
    runtime.setVarText(effect.outputVar, source);
  }
}

export const v2DictEffectHandlers: readonly EffectHandlerEntry[] = [
  ["v2MakeDictVar", (r, _t, e) => handleMakeDictVar(r, e)],
  ["v2ClearDict", (r, _t, e) => handleClearDict(r, e)],
  ["v2GetDictVar", (r, _t, e) => handleGetDictVar(r, e)],
  ["v2SetDictVar", (r, _t, e) => handleSetDictVar(r, e)],
  ["v2DeleteDictKey", (r, _t, e) => handleDeleteDictKey(r, e)],
  ["v2HasDictKey", (r, _t, e) => handleHasDictKey(r, e)],
  ["v2GetDictSize", (r, _t, e) => handleGetDictSize(r, e)],
  ["v2GetDictKeys", (r, _t, e) => handleGetDictKeys(r, e)],
  ["v2GetDictValues", (r, _t, e) => handleGetDictValues(r, e)],
  ["v2Calculate", (r, _t, e) => handleCalculate(r, e)],
  ["v2ReplaceString", (r, _t, e) => handleReplaceString(r, e)],
];
