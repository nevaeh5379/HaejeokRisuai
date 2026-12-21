import type { triggerEffectV2 } from "@risuai/protocol/domain/triggers.ts";
import { triggerV2DefaultEffects1 } from "./TriggerV2DefaultEffects1.ts";
import { triggerV2DefaultEffects2 } from "./TriggerV2DefaultEffects2.ts";
import { triggerV2DefaultEffects3 } from "./TriggerV2DefaultEffects3.ts";
import { triggerV2DefaultEffects4 } from "./TriggerV2DefaultEffects4.ts";
import { triggerV2DefaultEffects5 } from "./TriggerV2DefaultEffects5.ts";

const defaultEffectFactories: Partial<Record<string, () => triggerEffectV2>> = {
    ...triggerV2DefaultEffects1,
    ...triggerV2DefaultEffects2,
    ...triggerV2DefaultEffects3,
    ...triggerV2DefaultEffects4,
    ...triggerV2DefaultEffects5,
};

/**
 * Creates the default editor data for a trigger effect type.
 * 트리거 이펙트 유형에 대한 기본 에디터 데이터를 생성합니다.
 *
 * @param type - Trigger effect type key. / 트리거 이펙트 유형 키입니다.
 * @returns Fresh default effect data, or null when the type is unknown. / 새 기본 이펙트 데이터이며, 알 수 없는 유형이면 null입니다.
 */
export function createDefaultEffect(type: string): triggerEffectV2 | null {
    const factory = defaultEffectFactories[type];
    return factory ? factory() : null;
}
