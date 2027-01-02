import { sleep } from "../../util/util";
import { processMultiCommand } from "../chat/command";
import {
  applyVarOperator,
  asV2Effect,
  getEffectAt,
  parseNumericVar,
  type EffectHandlerEntry,
  type EffectLoopState,
} from "./triggerEffectTypes";
import {
  getArrayItem,
  getRecordItem,
  parseJsonIncludesText,
} from "./triggerJson";
import type { TriggerRuntime } from "./triggerRuntime";
import type {
  triggerEffectV2,
  triggerscript,
} from "../../../../shared/protocol/domain/triggers.ts";

type EffectLike = Parameters<EffectHandlerEntry[1]>[2];

function noop(): void {
  // Intentionally empty.
}

function updateNestedResult(
  runtime: TriggerRuntime,
  result: Awaited<ReturnType<TriggerRuntime["runNested"]>>,
): void {
  if (!result) return;
  runtime.additonalSysPrompt = result.additonalSysPrompt;
  runtime.chat = result.chat;
  runtime.stopSending = result.stopSending;
}

function handleV2SetVar(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2SetVar") return;
  const effectValue = runtime.resolveValue(effect.value, effect.valueType);
  const varKey = runtime.parseText(effect.var);
  const originalVar = parseNumericVar(runtime.getVar(varKey));
  const resultValue = applyVarOperator(
    originalVar,
    effectValue,
    effect.operator,
  );
  runtime.setVar(varKey, resultValue);
}

function handleV2DeclareLocalVar(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2DeclareLocalVar") return;
  const effectValue = runtime.resolveValue(effect.value, effect.valueType);
  const varKey = runtime.parseText(effect.var);
  runtime.declareLocalVar(varKey, effectValue, effect.indent);
}

function compareEquality(
  condition: string,
  sourceValue: string,
  targetValue: string,
): boolean | null {
  if (condition === "=") {
    if (
      !Number.isNaN(Number(sourceValue)) &&
      !Number.isNaN(Number(targetValue))
    ) {
      return Number(sourceValue) === Number(targetValue);
    }
    return sourceValue === targetValue;
  }
  if (condition === "!=") {
    if (
      !Number.isNaN(Number(sourceValue)) &&
      !Number.isNaN(Number(targetValue))
    ) {
      return Number(sourceValue) !== Number(targetValue);
    }
    return sourceValue !== targetValue;
  }
  return null;
}

function compareOrdering(
  condition: string,
  sourceValue: string,
  targetValue: string,
): boolean | null {
  switch (condition) {
    case ">":
      return Number(sourceValue) > Number(targetValue);
    case "<":
      return Number(sourceValue) < Number(targetValue);
    case ">=":
      return Number(sourceValue) >= Number(targetValue);
    case "<=":
      return Number(sourceValue) <= Number(targetValue);
    default:
      return null;
  }
}

function compareMembership(
  condition: string,
  sourceValue: string,
  targetValue: string,
): boolean | null {
  switch (condition) {
    case "∈": {
      return parseJsonIncludesText(targetValue, sourceValue) ?? false;
    }
    case "∋": {
      return parseJsonIncludesText(sourceValue, targetValue) ?? false;
    }
    case "∉": {
      const result = parseJsonIncludesText(targetValue, sourceValue);
      return result === null ? true : !result;
    }
    case "∌": {
      const result = parseJsonIncludesText(sourceValue, targetValue);
      return result === null ? true : !result;
    }
    default:
      return null;
  }
}

function compareApprox(
  condition: string,
  sourceValue: string,
  targetValue: string,
): boolean | null {
  if (condition === "≒") {
    const num1 = Number(sourceValue);
    const num2 = Number(targetValue);
    if (Number.isNaN(num1) || Number.isNaN(num2)) {
      return (
        sourceValue.toLocaleLowerCase().replace(/ /g, "") ===
        targetValue.toLocaleLowerCase().replace(/ /g, "")
      );
    }
    return Math.abs(num1 - num2) < 0.0001;
  }
  if (condition === "≡") {
    if (targetValue === "true") {
      return sourceValue === "true" || sourceValue === "1";
    }
    if (targetValue === "false") {
      return !(sourceValue === "true" || sourceValue === "1");
    }
    return sourceValue === targetValue;
  }
  return null;
}

function compareV2Condition(
  condition: string,
  sourceValue: string,
  targetValue: string,
): boolean {
  const equality = compareEquality(condition, sourceValue, targetValue);
  if (equality !== null) return equality;
  const ordering = compareOrdering(condition, sourceValue, targetValue);
  if (ordering !== null) return ordering;
  const membership = compareMembership(condition, sourceValue, targetValue);
  if (membership !== null) return membership;
  return compareApprox(condition, sourceValue, targetValue) ?? false;
}

function resolveIfSource(
  runtime: TriggerRuntime,
  effect: Extract<triggerEffectV2, { type: "v2If" | "v2IfAdvanced" }>,
): string {
  if (effect.type === "v2If") {
    return runtime.getVar(runtime.parseText(effect.source));
  }
  return runtime.resolveValue(effect.source, effect.sourceType);
}

function findEndIndentIndex(loop: EffectLoopState, indent: number): number {
  for (let cursor = loop.index; cursor < loop.effects.length; cursor++) {
    const current = asV2Effect(getEffectAt(loop.effects, cursor));
    if (
      current &&
      current.type === "v2EndIndent" &&
      current.indent === indent
    ) {
      return cursor;
    }
  }
  return loop.effects.length;
}

function skipFalseIf(
  loop: EffectLoopState,
  effect: Extract<triggerEffectV2, { type: "v2If" | "v2IfAdvanced" }>,
): void {
  const endIndex = findEndIndentIndex(loop, effect.indent + 1);
  const nextIndex = endIndex + 1;
  const nextEffect = asV2Effect(getEffectAt(loop.effects, nextIndex));
  if (
    nextEffect &&
    nextEffect.type === "v2Else" &&
    nextEffect.indent === effect.indent
  ) {
    loop.index = nextIndex;
    return;
  }
  loop.index = endIndex;
}

function handleV2If(runtime: TriggerRuntime, effect: EffectLike, loop: EffectLoopState): void {
  if (effect.type !== "v2If" && effect.type !== "v2IfAdvanced") return;
  const sourceValue = resolveIfSource(runtime, effect);
  const targetValue = runtime.resolveValue(effect.target, effect.targetType);
  const pass = compareV2Condition(effect.condition, sourceValue, targetValue);
  if (!pass) skipFalseIf(loop, effect);
}

function handleV2Else(effect: EffectLike, loop: EffectLoopState): void {
  if (effect.type !== "v2Else") return;
  loop.index = findEndIndentIndex(loop, effect.indent + 1);
}

function findBackwardsLoopIndex(
  loop: EffectLoopState,
  indent: number,
): { index: number; effect: triggerEffectV2 } | null {
  for (let cursor = loop.index; cursor >= 0; cursor--) {
    const current = asV2Effect(getEffectAt(loop.effects, cursor));
    if (!current) continue;
    if (current.type !== "v2Loop" && current.type !== "v2LoopNTimes") continue;
    if (current.indent !== indent) continue;
    return { index: cursor, effect: current };
  }
  return null;
}

async function handleV2EndIndent(
  runtime: TriggerRuntime,
  effect: EffectLike,
  loop: EffectLoopState,
): Promise<void> {
  if (effect.type !== "v2EndIndent") return;
  if (effect.endOfLoop) {
    const indent = effect.indent - 1;
    const originalIndex = loop.index;
    const found = findBackwardsLoopIndex(loop, indent);
    if (!found) {
      loop.index = -1;
    } else if (found.effect.type === "v2LoopNTimes") {
      const value = runtime.resolveValue(
        found.effect.value,
        found.effect.valueType,
      );
      const limit = parseNumericVar(value);
      const key = found.index + "LoopNTimes";
      const count = (getRecordItem(loop.loopTemps, key) ?? 0) + 1;
      loop.loopTemps[key] = count;
      loop.index = count >= limit ? originalIndex : found.index;
    } else {
      loop.index = found.index;
    }
    const loopTimes = (getRecordItem(loop.loopTemps, "loopTimes") ?? 0) + 1;
    loop.loopTemps["loopTimes"] = loopTimes;
    if (loopTimes > 100) {
      await sleep(1);
      loop.loopTemps["loopTimes"] = 0;
    }
  }
  runtime.clearLocalVarsAtIndent(effect.indent);
}

function handleV2BreakLoop(effect: EffectLike, loop: EffectLoopState): void {
  if (effect.type !== "v2BreakLoop") return;
  for (let cursor = loop.index; cursor < loop.effects.length; cursor++) {
    const current = asV2Effect(getEffectAt(loop.effects, cursor));
    if (current && current.type === "v2EndIndent" && current.endOfLoop) {
      loop.index = cursor;
      return;
    }
  }
  loop.index = loop.effects.length;
}

async function handleV2RunTrigger(
  runtime: TriggerRuntime,
  trigger: triggerscript,
  effect: EffectLike,
): Promise<void> {
  if (effect.type !== "v2RunTrigger") return;
  if (runtime.recursiveCount >= 10 && !trigger.lowLevelAccess) return;
  runtime.recursiveCount++;
  runtime.arg.recursiveCount = runtime.recursiveCount;
  const result = await runtime.runNested(runtime.char, "manual", {
    chat: runtime.chat,
    target: runtime.target,
    recursiveCount: runtime.recursiveCount,
    additonalSysPrompt: runtime.additonalSysPrompt,
    stopSending: runtime.stopSending,
    manualName: effect.target,
  });
  updateNestedResult(runtime, result);
}

function handleV2ConsoleLog(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2ConsoleLog") return;
  console.log(runtime.resolveValue(effect.source, effect.sourceType));
}

function handleV2StopTrigger(effect: EffectLike, loop: EffectLoopState): void {
  if (effect.type !== "v2StopTrigger") return;
  loop.index = loop.effects.length;
}

function handleV2CutChat(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2CutChat") return;
  let start = runtime.resolveNumber(effect.start, effect.startType);
  let end = runtime.resolveNumber(effect.end, effect.endType);
  if (Number.isNaN(start)) start = 0;
  if (Number.isNaN(end)) end = runtime.chat.message.length;
  runtime.chat.message = runtime.chat.message.slice(start, end);
}

function handleV2ModifyChat(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2ModifyChat") return;
  const index = runtime.resolveNumber(effect.index, effect.indexType);
  const value = runtime.resolveValue(effect.value, effect.valueType);
  const message = getArrayItem(runtime.chat.message, index);
  if (message) message.data = value;
}

function handleV2SystemPrompt(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2SystemPrompt") return;
  const value = runtime.resolveValue(effect.value, effect.valueType);
  runtime.additonalSysPrompt[effect.location] += value + "\n\n";
}

function handleV2Impersonate(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2Impersonate") return;
  const value = runtime.resolveValue(effect.value, effect.valueType);
  const role: "user" | "char" = effect.role === "user" ? "user" : "char";
  runtime.chat.message.push({
    chatId: crypto.randomUUID(),
    illustrations: [],
    role,
    data: value,
    saying: "",
    time: Date.now(),
    generationInfo: {},
    promptInfo: {},
    name: "",
    otherUser: false,
    disabled: false,
    isComment: false,
  });
}

async function handleV2Command(runtime: TriggerRuntime, effect: EffectLike): Promise<void> {
  if (effect.type !== "v2Command") return;
  const value = runtime.resolveValue(effect.value, effect.valueType);
  await processMultiCommand(value);
}

function handleV2SendAIprompt(
  runtime: TriggerRuntime,
  trigger: triggerscript,
  effect: EffectLike,
): void {
  if (effect.type !== "v2SendAIprompt") return;
  if (!trigger.lowLevelAccess) return;
  runtime.sendAIprompt = true;
}

export const v2CoreEffectHandlers: readonly EffectHandlerEntry[] = [
  ["v2Header", noop],
  ["v2Loop", noop],
  ["v2LoopNTimes", noop],
  ["v2Comment", noop],
  [
    "v2SetVar",
    (runtime, _trigger, effect) => handleV2SetVar(runtime, effect),
  ],
  [
    "v2DeclareLocalVar",
    (runtime, _trigger, effect) => handleV2DeclareLocalVar(runtime, effect),
  ],
  [
    "v2If",
    (runtime, _trigger, effect, loop) => handleV2If(runtime, effect, loop),
  ],
  [
    "v2IfAdvanced",
    (runtime, _trigger, effect, loop) => handleV2If(runtime, effect, loop),
  ],
  [
    "v2Else",
    (_runtime, _trigger, effect, loop) => handleV2Else(effect, loop),
  ],
  [
    "v2EndIndent",
    (runtime, _trigger, effect, loop) =>
      handleV2EndIndent(runtime, effect, loop),
  ],
  [
    "v2BreakLoop",
    (_runtime, _trigger, effect, loop) => handleV2BreakLoop(effect, loop),
  ],
  [
    "v2RunTrigger",
    (runtime, trigger, effect) => handleV2RunTrigger(runtime, trigger, effect),
  ],
  [
    "v2ConsoleLog",
    (runtime, _trigger, effect) => handleV2ConsoleLog(runtime, effect),
  ],
  [
    "v2StopTrigger",
    (_runtime, _trigger, effect, loop) => handleV2StopTrigger(effect, loop),
  ],
  [
    "v2CutChat",
    (runtime, _trigger, effect) => handleV2CutChat(runtime, effect),
  ],
  [
    "v2ModifyChat",
    (runtime, _trigger, effect) => handleV2ModifyChat(runtime, effect),
  ],
  [
    "v2SystemPrompt",
    (runtime, _trigger, effect) => handleV2SystemPrompt(runtime, effect),
  ],
  [
    "v2Impersonate",
    (runtime, _trigger, effect) => handleV2Impersonate(runtime, effect),
  ],
  [
    "v2Command",
    (runtime, _trigger, effect) => handleV2Command(runtime, effect),
  ],
  [
    "v2SendAIprompt",
    (runtime, trigger, effect) => handleV2SendAIprompt(runtime, trigger, effect),
  ],
];
