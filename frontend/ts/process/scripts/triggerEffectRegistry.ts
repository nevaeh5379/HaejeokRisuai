import type { EffectHandler } from "./triggerEffectTypes";
import { v1EffectHandlers } from "./triggerEffectsV1";
import { v2CoreEffectHandlers } from "./triggerEffectsV2Core";
import { v2ValueEffectHandlers } from "./triggerEffectsV2Values";
import { v2LoreEffectHandlers } from "./triggerEffectsV2Lore";
import { v2ArrayEffectHandlers } from "./triggerEffectsV2Arrays";
import { v2DictEffectHandlers } from "./triggerEffectsV2Dict";
import { v2IOEffectHandlers } from "./triggerEffectsV2IO";

const effectHandlers = new Map<string, EffectHandler>();

for (const [type, handler] of [
  ...v1EffectHandlers,
  ...v2CoreEffectHandlers,
  ...v2ValueEffectHandlers,
  ...v2LoreEffectHandlers,
  ...v2ArrayEffectHandlers,
  ...v2DictEffectHandlers,
  ...v2IOEffectHandlers,
]) {
  effectHandlers.set(type, handler);
}

export function getEffectHandler(type: string): EffectHandler | undefined {
  return effectHandlers.get(type);
}
