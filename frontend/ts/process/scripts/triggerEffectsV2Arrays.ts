import type { EffectHandlerEntry } from "./triggerEffectTypes";
import type { TriggerRuntime } from "./triggerRuntime";
import {
  parseJsonArrayText,
  parseJsonLengthText,
} from "./triggerJson";

type EffectLike = Parameters<EffectHandlerEntry[1]>[2];

function handleMakeArrayVar(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2MakeArrayVar") return;
  const varName = runtime.parseText(effect.var);
  if (varName.startsWith("[") && varName.endsWith("]")) {
    runtime.aborted = true;
    return;
  }
  runtime.setVar(varName, "[]");
}

function handleGetArrayVarLength(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2GetArrayVarLength") return;
  const varName = runtime.parseText(effect.var);
  const length = parseJsonLengthText(runtime.getVar(varName));
  runtime.setVarText(effect.outputVar, length.toString());
}

function handleGetArrayVar(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2GetArrayVar") return;
  const varName = runtime.parseText(effect.var);
  const arr = parseJsonArrayText(runtime.getVar(varName));
  if (!arr) {
    runtime.setVarText(effect.outputVar, "null");
    return;
  }
  const index = runtime.resolveNumber(effect.index, effect.indexType);
  runtime.setVarText(effect.outputVar, arr.atString(index));
}

function handlePushArrayVar(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2PushArrayVar") return;
  const varName = runtime.parseText(effect.var);
  const arr = parseJsonArrayText(runtime.getVar(varName));
  if (!arr) {
    runtime.setVar(varName, "[]");
    return;
  }
  const value = runtime.resolveValue(effect.value, effect.valueType);
  arr.push(value);
  runtime.setVar(varName, arr.stringify());
}

function handlePopArrayVar(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2PopArrayVar") return;
  const varName = runtime.parseText(effect.var);
  const arr = parseJsonArrayText(runtime.getVar(varName));
  if (!arr) {
    runtime.setVar(varName, "[]");
    runtime.setVarText(effect.outputVar, "null");
    return;
  }
  runtime.setVarText(effect.outputVar, arr.popString());
  runtime.setVar(varName, arr.stringify());
}

function handleShiftArrayVar(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2ShiftArrayVar") return;
  const varName = runtime.parseText(effect.var);
  const arr = parseJsonArrayText(runtime.getVar(varName));
  if (!arr) {
    runtime.setVar(varName, "[]");
    runtime.setVarText(effect.outputVar, "null");
    return;
  }
  runtime.setVarText(effect.outputVar, arr.shiftString());
  runtime.setVar(varName, arr.stringify());
}

function handleUnshiftArrayVar(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2UnshiftArrayVar") return;
  const varName = runtime.parseText(effect.var);
  const arr = parseJsonArrayText(runtime.getVar(varName));
  if (!arr) {
    runtime.setVar(varName, "[]");
    return;
  }
  const value = runtime.resolveValue(effect.value, effect.valueType);
  arr.unshift(value);
  runtime.setVar(varName, arr.stringify());
}

function handleSpliceArrayVar(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2SpliceArrayVar") return;
  const varName = runtime.parseText(effect.var);
  const arr = parseJsonArrayText(runtime.getVar(varName));
  if (!arr) {
    runtime.setVar(varName, "[]");
    return;
  }
  const start = runtime.resolveNumber(effect.start, effect.startType);
  const value = runtime.resolveValue(effect.item, effect.itemType);
  arr.splice(start, 0, value);
  runtime.setVar(varName, arr.stringify());
}

function handleSliceArrayVar(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2SliceArrayVar") return;
  const varName = runtime.parseText(effect.var);
  const arr = parseJsonArrayText(runtime.getVar(varName));
  if (!arr) {
    runtime.setVarText(effect.outputVar, "[]");
    return;
  }
  const start = runtime.resolveNumber(effect.start, effect.startType);
  const end = runtime.resolveNumber(effect.end, effect.endType);
  runtime.setVarText(effect.outputVar, arr.slice(start, end).stringify());
}

function handleGetIndexOfValueInArrayVar(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2GetIndexOfValueInArrayVar") return;
  const varName = runtime.parseText(effect.var);
  const arr = parseJsonArrayText(runtime.getVar(varName));
  if (!arr) {
    runtime.setVarText(effect.outputVar, "-1");
    return;
  }
  const value = runtime.resolveValue(effect.value, effect.valueType);
  runtime.setVarText(effect.outputVar, arr.indexOf(value).toString());
}

function handleRemoveIndexFromArrayVar(
  runtime: TriggerRuntime,
  effect: EffectLike,
): void {
  if (effect.type !== "v2RemoveIndexFromArrayVar") return;
  const varName = runtime.parseText(effect.var);
  const arr = parseJsonArrayText(runtime.getVar(varName));
  if (!arr) {
    runtime.setVar(varName, "[]");
    return;
  }
  const index = runtime.resolveNumber(effect.index, effect.indexType);
  arr.splice(index, 1);
  runtime.setVar(varName, arr.stringify());
}

function handleSetArrayVar(runtime: TriggerRuntime, effect: EffectLike): void {
  if (effect.type !== "v2SetArrayVar") return;
  const value = runtime.resolveValue(effect.value, effect.valueType);
  const index = runtime.resolveNumber(effect.index, effect.indexType);
  if (Number.isNaN(index)) return;
  const varName = runtime.parseText(effect.var);
  const arr = parseJsonArrayText(runtime.getVar(varName));
  if (!arr) return;
  arr.set(index, value);
  runtime.setVar(varName, arr.stringify());
}

export const v2ArrayEffectHandlers: readonly EffectHandlerEntry[] = [
  ["v2MakeArrayVar", (r, _t, e) => handleMakeArrayVar(r, e)],
  ["v2GetArrayVarLength", (r, _t, e) => handleGetArrayVarLength(r, e)],
  ["v2GetArrayVar", (r, _t, e) => handleGetArrayVar(r, e)],
  ["v2PushArrayVar", (r, _t, e) => handlePushArrayVar(r, e)],
  ["v2PopArrayVar", (r, _t, e) => handlePopArrayVar(r, e)],
  ["v2ShiftArrayVar", (r, _t, e) => handleShiftArrayVar(r, e)],
  ["v2UnshiftArrayVar", (r, _t, e) => handleUnshiftArrayVar(r, e)],
  ["v2SpliceArrayVar", (r, _t, e) => handleSpliceArrayVar(r, e)],
  ["v2SliceArrayVar", (r, _t, e) => handleSliceArrayVar(r, e)],
  [
    "v2GetIndexOfValueInArrayVar",
    (r, _t, e) => handleGetIndexOfValueInArrayVar(r, e),
  ],
  [
    "v2RemoveIndexFromArrayVar",
    (r, _t, e) => handleRemoveIndexFromArrayVar(r, e),
  ],
  ["v2SetArrayVar", (r, _t, e) => handleSetArrayVar(r, e)],
];
