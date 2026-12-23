import type { triggerEffect, triggerEffectV2, triggerscript } from "@risuai/protocol/domain/triggers.ts";
import {
    findEndIndentIndex,
    getEffectIndent,
    getV2Effect,
    isBlockOpeningType,
    isBlockWithEndType,
} from "./TriggerV2EffectHelpers.ts";

function isLoopType(type: string): boolean {
    return type === "v2Loop" || type === "v2LoopNTimes";
}

function createEndIndent(effect: triggerEffectV2, endOfLoop: boolean): triggerEffectV2 {
    return {
        type: "v2EndIndent",
        indent: effect.indent + 1,
        endOfLoop,
    };
}

function appendBlockMarkers(effects: triggerEffect[], effect: triggerEffectV2, addElse: boolean): void {
    if (!isBlockWithEndType(effect.type)) return;
    effects.push(createEndIndent(effect, isLoopType(effect.type)));
    if (!addElse) return;
    effects.push({ type: "v2Else", indent: effect.indent });
    effects.push({ type: "v2EndIndent", indent: effect.indent + 1 });
}

function insertBlockMarkers(
    effects: triggerEffect[],
    index: number,
    effect: triggerEffectV2,
    addElse: boolean,
): void {
    if (!isBlockWithEndType(effect.type)) return;
    effects.splice(index, 0, createEndIndent(effect, isLoopType(effect.type)));
    if (!addElse) return;
    effects.splice(index, 0, { type: "v2Else", indent: effect.indent });
    effects.splice(index, 0, { type: "v2EndIndent", indent: effect.indent + 1 });
}

function removeExistingElseBranch(effects: triggerEffect[], elseIndex: number, indent: number): void {
    const elseEndIndex = findEndIndentIndex(effects, elseIndex + 1, indent);
    if (elseEndIndex !== -1) {
        effects.splice(elseIndex, elseEndIndex - elseIndex + 1);
    }
}

function syncIfElseBranch(
    effects: triggerEffect[],
    selectedEffectIndex: number,
    originalEffect: triggerEffectV2,
    addElse: boolean,
): void {
    const indent = originalEffect.indent;
    const endIndentIndex = findEndIndentIndex(effects, selectedEffectIndex + 1, indent);
    const nextEffect = endIndentIndex === -1 ? undefined : effects.at(endIndentIndex + 1);
    const elseIndex = nextEffect?.type === "v2Else" && getEffectIndent(nextEffect) === indent
        ? endIndentIndex + 1
        : -1;
    if (addElse && elseIndex === -1) {
        effects.splice(endIndentIndex + 1, 0, { type: "v2Else", indent });
        effects.splice(endIndentIndex + 2, 0, { type: "v2EndIndent", indent: indent + 1 });
        return;
    }
    if (!addElse && elseIndex !== -1) {
        removeExistingElseBranch(effects, elseIndex, indent);
    }
}

function replaceEffectWithElseSync(
    effects: triggerEffect[],
    selectedEffectIndex: number,
    editTrigger: triggerEffectV2,
    addElse: boolean,
): void {
    const originalEffect = getV2Effect(effects.at(selectedEffectIndex));
    const isIfType = editTrigger.type === "v2If" || editTrigger.type === "v2IfAdvanced";
    if (isIfType && originalEffect) {
        syncIfElseBranch(effects, selectedEffectIndex, originalEffect, addElse);
    }
    effects[selectedEffectIndex] = editTrigger;
}

/** Parameters for saving an edited trigger effect. 편집된 트리거 이펙트 저장 매개변수. */
export interface SaveEditedEffectParams {
    /** Trigger list containing the active trigger. 활성 트리거를 포함한 트리거 목록. */
    value: triggerscript[];
    /** Index of the active trigger. 활성 트리거 인덱스. */
    selectedIndex: number;
    /** Index of the edited effect, or -1 when appending. 편집 중인 이펙트 인덱스, 추가 시 -1. */
    selectedEffectIndex: number;
    /** Current editor mode determining insert, replace, or append behavior. 삽입, 교체, 추가 동작을 결정하는 현재 에디터 모드. */
    menuMode: number;
    /** Effect value to save. 저장할 이펙트 값. */
    editTrigger: triggerEffectV2;
    /** Whether an else branch should be added or removed. else 분기 추가/제거 여부. */
    addElse: boolean;
}

/**
 * Saves the currently edited effect into the selected trigger.
 * 현재 편집 중인 이펙트를 선택된 트리거에 저장함.
 *
 * @param params - Save operation parameters. 저장 작업 매개변수.
 * @returns True when the effect was saved. 이펙트 저장 여부.
 */
export function saveEditedEffect(params: SaveEditedEffectParams): boolean {
    const { value, selectedIndex, selectedEffectIndex, menuMode, editTrigger, addElse } = params;
    const trigger = value.at(selectedIndex);
    if (!trigger) return false;
    const effects = trigger.effect;
    if (selectedEffectIndex === -1) {
        effects.push(editTrigger);
        appendBlockMarkers(effects, editTrigger, addElse);
        return true;
    }
    if (menuMode === 2) {
        const target = effects.at(selectedEffectIndex);
        if (target) {
            editTrigger.indent = getEffectIndent(target);
        }
        insertBlockMarkers(effects, selectedEffectIndex, editTrigger, addElse);
        effects.splice(selectedEffectIndex, 0, editTrigger);
        return true;
    }
    if (menuMode === 3) {
        replaceEffectWithElseSync(effects, selectedEffectIndex, editTrigger, addElse);
        return true;
    }
    effects[selectedEffectIndex] = editTrigger;
    return true;
}

/**
 * Checks whether an effect is a block-opening effect suitable for an else branch.
 * 이펙트가 else 분기에 적합한 블록 시작 이펙트인지 확인함.
 *
 * @param type - Effect type key. 이펙트 유형 키.
 * @returns True for block-opening effect types. 블록 시작 이펙트 유형이면 true.
 */
export function isEditableBlockOpeningType(type: string): boolean {
    return isBlockOpeningType(type);
}
