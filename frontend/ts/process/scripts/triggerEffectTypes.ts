import type {
  triggerEffect,
  triggerEffectV2,
  triggerscript,
} from "../../../../shared/protocol/domain/triggers.ts";
import type { TriggerRuntime } from "./triggerRuntime";
import { getArrayItem } from "./triggerJson";

export type EffectLoopState = {
  effects: triggerEffect[];
  index: number;
  loopTemps: Record<string, number>;
};

export type EffectHandler = (
  runtime: TriggerRuntime,
  trigger: triggerscript,
  effect: triggerEffect,
  loop: EffectLoopState,
) => Promise<void> | void;

export type EffectHandlerEntry = readonly [string, EffectHandler];

export function asV2Effect(
  effect: triggerEffect | undefined,
): triggerEffectV2 | null {
  if (!effect) return null;
  if (!("indent" in effect)) return null;
  if (typeof effect.indent !== "number") return null;
  return effect;
}

export function getEffectAt(
  effects: readonly triggerEffect[],
  index: number,
): triggerEffect | undefined {
  return getArrayItem(effects, index);
}

export function applyVarOperator(
  originalVar: number,
  value: string,
  operator: "=" | "+=" | "-=" | "*=" | "/=" | "%=",
): string {
  switch (operator) {
    case "=":
      return value;
    case "+=":
      return (originalVar + Number(value)).toString();
    case "-=":
      return (originalVar - Number(value)).toString();
    case "*=":
      return (originalVar * Number(value)).toString();
    case "/=":
      return (originalVar / Number(value)).toString();
    case "%=":
      return (originalVar % Number(value)).toString();
  }
}

export function parseNumericVar(
  original: string,
): number {
  const value = Number(original);
  return Number.isNaN(value) ? 0 : value;
}

export function getMatchGroup(
  match: RegExpExecArray,
  index: number,
): string {
  const value = match[index];
  return value ? value : "";
}
