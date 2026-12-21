import type { triggerEffect, triggerEffectV2 } from "@risuai/protocol/domain/triggers.ts";
import { safeStructuredClone } from "src/ts/util/polyfill";

/**
 * Gets the V2 effect view of an effect when it carries an indent field.
 * 이펙트가 indent 필드를 가지고 있을 때 V2 이펙트 뷰를 반환합니다.
 *
 * @param effect - Effect to inspect. / 검사할 이펙트입니다.
 * @returns The effect when it is a V2 effect, otherwise null. / V2 이펙트이면 해당 이펙트를, 아니면 null을 반환합니다.
 */
export function getV2Effect(effect: triggerEffect | undefined): triggerEffectV2 | null {
    if (!effect) return null;
    if ("indent" in effect) {
        return effect;
    }
    return null;
}

/**
 * Reads an effect indentation value safely.
 * 이펙트 들여쓰기 값을 안전하게 읽습니다.
 *
 * @param effect - Effect to inspect. / 검사할 이펙트입니다.
 * @returns Indentation value, or zero for effects without indentation. / 들여쓰기 값이며, 들여쓰기가 없는 이펙트는 0입니다.
 */
export function getEffectIndent(effect: triggerEffect | undefined): number {
    if (!effect) return 0;
    if ("indent" in effect) {
        return effect.indent;
    }
    return 0;
}

/**
 * Updates an effect indentation value when the effect supports it.
 * 이펙트가 들여쓰기를 지원할 때 들여쓰기 값을 갱신합니다.
 *
 * @param effect - Effect to update. / 갱신할 이펙트입니다.
 * @param indent - New indentation value. / 새 들여쓰기 값입니다.
 */
export function setEffectIndent(effect: triggerEffect, indent: number): void {
    const v2Effect = getV2Effect(effect);
    if (v2Effect) {
        v2Effect.indent = indent;
    }
}

/**
 * Checks whether a type opens a V2 block that has a matching end indent.
 * 일치하는 종료 들여쓰기가 있는 V2 블록을 여는 유형인지 확인합니다.
 *
 * @param type - Effect type key. / 이펙트 유형 키입니다.
 * @returns True for block-opening types. / 블록을 여는 유형이면 true입니다.
 */
export function isBlockOpeningType(type: string): boolean {
    return type === "v2If" || type === "v2IfAdvanced" || type === "v2Loop" || type === "v2LoopNTimes";
}

/**
 * Checks whether a type opens a block that should receive an end-indent marker.
 * 종료 들여쓰기 마커가 필요한 블록을 여는 유형인지 확인합니다.
 *
 * @param type - Effect type key. / 이펙트 유형 키입니다.
 * @returns True for block types including else. / else를 포함한 블록 유형이면 true입니다.
 */
export function isBlockWithEndType(type: string): boolean {
    return isBlockOpeningType(type) || type === "v2Else";
}

function isSwapForbiddenType(type: string): boolean {
    return type === "v2EndIndent" || type === "v2If" || type === "v2IfAdvanced" || type === "v2Loop" || type === "v2LoopNTimes";
}

function decrementEffectIndent(effect: triggerEffect): void {
    const v2Effect = getV2Effect(effect);
    if (v2Effect) {
        v2Effect.indent -= 1;
    }
}

function removeBlockAfterDeletion(effects: triggerEffect[], pointer: number, indent: number): void {
    let currentIndex = pointer;
    while (currentIndex < effects.length) {
        const current = effects.at(currentIndex);
        if (!current) return;
        const isMatchingEnd = current.type === "v2EndIndent" && getEffectIndent(current) === indent + 1;
        if (isMatchingEnd) {
            effects.splice(currentIndex, 1);
            const next = effects.at(currentIndex);
            if (next?.type === "v2Else") {
                effects.splice(currentIndex, 1);
                continue;
            }
            return;
        }
        decrementEffectIndent(current);
        currentIndex += 1;
    }
}

/**
 * Deletes an effect and repairs nested block indentation and closing markers.
 * 이펙트를 삭제하고 중첩 블록 들여쓰기와 종료 마커를 정리합니다.
 *
 * @param effects - Effect array to modify. / 수정할 이펙트 배열입니다.
 * @param index - Index of the effect to delete. / 삭제할 이펙트의 인덱스입니다.
 * @returns Adjusted selected effect index after deletion. / 삭제 후 조정된 선택 이펙트 인덱스입니다.
 */
export function deleteEffectAt(effects: triggerEffect[], index: number): number {
    const target = effects.at(index);
    if (!target) return index;
    effects.splice(index, 1);
    if (isBlockWithEndType(target.type)) {
        removeBlockAfterDeletion(effects, index, getEffectIndent(target));
    }
    return Math.max(0, index - 1);
}

function findElseBlockEnd(effects: triggerEffect[], firstEndIndex: number, indent: number): number {
    const next = effects.at(firstEndIndex + 1);
    if (!next || next.type !== "v2Else" || getEffectIndent(next) !== indent) {
        return firstEndIndex;
    }
    let pointer = firstEndIndex + 2;
    while (pointer < effects.length) {
        const current = effects.at(pointer);
        if (!current) return firstEndIndex;
        if (current.type === "v2EndIndent" && getEffectIndent(current) === indent + 1) {
            return pointer;
        }
        pointer += 1;
    }
    return firstEndIndex;
}

/**
 * Finds the inclusive range of a block effect, including a matching else branch.
 * 일치하는 else 분기를 포함한 블록 이펙트의 양 끝 범위를 찾습니다.
 *
 * @param effects - Effect array to inspect. / 검사할 이펙트 배열입니다.
 * @param startIndex - Index of the possible block start. / 블록 시작 후보의 인덱스입니다.
 * @returns Inclusive block range. / 양 끝을 포함한 블록 범위입니다.
 */
export function getBlockRange(effects: triggerEffect[], startIndex: number): { start: number; end: number } {
    const startEffect = effects.at(startIndex);
    if (!startEffect || !isBlockOpeningType(startEffect.type)) {
        return { start: startIndex, end: startIndex };
    }
    const indent = getEffectIndent(startEffect);
    let pointer = startIndex + 1;
    while (pointer < effects.length) {
        const current = effects.at(pointer);
        if (!current) break;
        if (current.type === "v2EndIndent" && getEffectIndent(current) === indent + 1) {
            return { start: startIndex, end: findElseBlockEnd(effects, pointer, indent) };
        }
        pointer += 1;
    }
    return { start: startIndex, end: startIndex };
}

/**
 * Finds the closing end-indent index for a block at a given indent level.
 * 지정한 들여쓰기 수준의 블록에 대한 종료 end-indent 인덱스를 찾습니다.
 *
 * @param effects - Effect array to inspect. / 검사할 이펙트 배열입니다.
 * @param startIndex - Index to start scanning from. / 검색을 시작할 인덱스입니다.
 * @param indent - Indentation of the block opening effect. / 블록 시작 이펙트의 들여쓰기입니다.
 * @returns Matching end-indent index, or -1 when not found. / 일치하는 end-indent 인덱스이며, 없으면 -1입니다.
 */
export function findEndIndentIndex(effects: triggerEffect[], startIndex: number, indent: number): number {
    let pointer = startIndex;
    while (pointer < effects.length) {
        const current = effects.at(pointer);
        if (!current) return -1;
        if (current.type === "v2EndIndent" && getEffectIndent(current) === indent + 1) {
            return pointer;
        }
        pointer += 1;
    }
    return -1;
}

/**
 * Collects a cloned effect or block for the internal clipboard.
 * 내부 클립보드에 넣을 이펙트 또는 블록의 복제본을 수집합니다.
 *
 * @param effects - Effect array to inspect. / 검사할 이펙트 배열입니다.
 * @param index - Index of the effect to copy. / 복사할 이펙트의 인덱스입니다.
 * @returns Cloned effects, or null for an else effect or missing index. / 복제된 이펙트 목록이며, else 또는 잘못된 인덱스이면 null입니다.
 */
export function collectEffectClipboard(effects: triggerEffect[], index: number): triggerEffect[] | null {
    const target = effects.at(index);
    if (!target) return null;
    if (isBlockOpeningType(target.type)) {
        const range = getBlockRange(effects, index);
        return safeStructuredClone(effects.slice(range.start, range.end + 1));
    }
    if (target.type === "v2Else") {
        return null;
    }
    return safeStructuredClone([target]);
}

function getAppendIndent(effects: triggerEffect[]): number {
    if (effects.length === 0) return 0;
    const lastEffect = effects.at(-1);
    if (!lastEffect) return 0;
    const indent = getEffectIndent(lastEffect);
    return lastEffect.type === "v2EndIndent" ? indent - 1 : indent;
}

function getInsertIndentAfterPrevious(previous: triggerEffect | undefined): number | null {
    if (!previous) return null;
    if (isBlockOpeningType(previous.type) || previous.type === "v2Else") {
        return getEffectIndent(previous) + 1;
    }
    if (previous.type === "v2EndIndent") {
        return getEffectIndent(previous) - 1;
    }
    return getEffectIndent(previous);
}

/**
 * Computes the indentation for an effect inserted at a position.
 * 지정한 위치에 삽입될 이펙트의 들여쓰기를 계산합니다.
 *
 * @param effects - Effect array to inspect. / 검사할 이펙트 배열입니다.
 * @param insertIndex - Index where the effect will be inserted. / 이펙트가 삽입될 인덱스입니다.
 * @returns Computed indentation value. / 계산된 들여쓰기 값입니다.
 */
export function getInsertIndent(effects: triggerEffect[], insertIndex: number): number {
    if (insertIndex === 0) return 0;
    if (insertIndex >= effects.length) return getAppendIndent(effects);
    const target = effects.at(insertIndex);
    if (!target) return 0;
    if (target.type === "v2EndIndent" || target.type === "v2Else") {
        return getEffectIndent(target);
    }
    const previous = insertIndex > 0 ? effects.at(insertIndex - 1) : undefined;
    const previousIndent = getInsertIndentAfterPrevious(previous);
    if (previousIndent !== null) return previousIndent;
    return getEffectIndent(target);
}

/**
 * Pastes cloned effects into an effect array with adjusted indentation.
 * 복제된 이펙트들을 들여쓰기를 조정하여 이펙트 배열에 붙여넣습니다.
 *
 * @param effects - Effect array to modify. / 수정할 이펙트 배열입니다.
 * @param clipboardEffects - Effects to paste. / 붙여넣을 이펙트 목록입니다.
 * @param insertIndex - Insertion index. / 삽입 인덱스입니다.
 * @returns New selected effect index after insertion. / 삽입 후 새로 선택될 이펙트 인덱스입니다.
 */
export function pasteClipboardEffects(
    effects: triggerEffect[],
    clipboardEffects: triggerEffect[],
    insertIndex: number,
): number {
    const targetIndent = getInsertIndent(effects, insertIndex);
    const firstEffect = clipboardEffects.at(0);
    const isBlock = firstEffect ? isBlockOpeningType(firstEffect.type) : false;
    const baseIndent = firstEffect ? getEffectIndent(firstEffect) : 0;
    const indentDifference = targetIndent - baseIndent;
    let nextIndex = insertIndex;
    for (const source of clipboardEffects) {
        const cloned = safeStructuredClone(source);
        const nextIndent = isBlock ? getEffectIndent(source) + indentDifference : targetIndent;
        setEffectIndent(cloned, nextIndent);
        effects.splice(nextIndex, 0, cloned);
        nextIndex += 1;
    }
    return nextIndex - 1;
}

function isValidMoveIndex(effects: triggerEffect[], fromIndex: number, toIndex: number): boolean {
    if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0) return false;
    return fromIndex < effects.length && toIndex <= effects.length;
}

function isMoveInsideOwnBlock(effects: triggerEffect[], fromIndex: number, toIndex: number): boolean {
    const fromEffect = effects.at(fromIndex);
    if (!fromEffect || !isBlockOpeningType(fromEffect.type)) return false;
    const range = getBlockRange(effects, fromIndex);
    return toIndex > range.start && toIndex <= range.end + 1;
}

function hasMatchingIfBefore(effects: triggerEffect[], startIndex: number, blockIndent: number): boolean {
    let pointer = startIndex;
    while (pointer >= 0) {
        const candidate = effects.at(pointer);
        if (!candidate) return false;
        if (getEffectIndent(candidate) === blockIndent) {
            return candidate.type === "v2If" || candidate.type === "v2IfAdvanced";
        }
        pointer -= 1;
    }
    return false;
}

function isElseInsertionBlocked(effects: triggerEffect[], toIndex: number): boolean {
    if (toIndex <= 0 || toIndex >= effects.length) return false;
    const target = effects.at(toIndex);
    if (!target || target.type !== "v2Else") return false;
    const previous = effects.at(toIndex - 1);
    if (!previous || previous.type !== "v2EndIndent") return false;
    const blockIndent = getEffectIndent(previous) - 1;
    return hasMatchingIfBefore(effects, toIndex - 2, blockIndent);
}

function isEndIndentBeforeElse(effects: triggerEffect[], toIndex: number): boolean {
    if (toIndex <= 0 || toIndex >= effects.length) return false;
    const previous = effects.at(toIndex - 1);
    const target = effects.at(toIndex);
    if (!previous || !target) return false;
    return previous.type === "v2EndIndent" && target.type === "v2Else";
}

function isValidTargetIndent(effects: triggerEffect[], toIndex: number): boolean {
    try {
        const targetIndent = getInsertIndent(effects, toIndex);
        return targetIndent >= 0 && targetIndent <= 10;
    } catch {
        return false;
    }
}

/**
 * Checks whether an effect can be moved to another index.
 * 이펙트를 다른 인덱스로 이동할 수 있는지 확인합니다.
 *
 * @param effects - Effect array to inspect. / 검사할 이펙트 배열입니다.
 * @param fromIndex - Source effect index. / 원본 이펙트 인덱스입니다.
 * @param toIndex - Target insertion index. / 대상 삽입 인덱스입니다.
 * @returns True when the move is allowed. / 이동이 허용되면 true입니다.
 */
export function canMoveEffect(effects: triggerEffect[], fromIndex: number, toIndex: number): boolean {
    if (!isValidMoveIndex(effects, fromIndex, toIndex)) return false;
    const fromEffect = effects.at(fromIndex);
    if (!fromEffect) return false;
    if (fromEffect.type === "v2EndIndent" || fromEffect.type === "v2Else") return false;
    if (isMoveInsideOwnBlock(effects, fromIndex, toIndex)) return false;
    if (isElseInsertionBlocked(effects, toIndex)) return false;
    if (isEndIndentBeforeElse(effects, toIndex)) return false;
    return isValidTargetIndent(effects, toIndex);
}

function adjustSelectionAfterMove(
    selectedIndex: number,
    fromStart: number,
    adjustedToIndex: number,
    size: number,
): number {
    const fromEnd = fromStart + size - 1;
    if (selectedIndex >= fromStart && selectedIndex <= fromEnd) {
        return adjustedToIndex + (selectedIndex - fromStart);
    }
    if (fromStart < selectedIndex && adjustedToIndex >= selectedIndex) {
        return selectedIndex - size;
    }
    if (fromStart > selectedIndex && adjustedToIndex <= selectedIndex) {
        return selectedIndex + size;
    }
    return selectedIndex;
}

function moveBlockEffect(
    effects: triggerEffect[],
    fromIndex: number,
    toIndex: number,
    selectedEffectIndex: number,
): { effects: triggerEffect[]; selectedEffectIndex: number } | null {
    const range = getBlockRange(effects, fromIndex);
    const blockSize = range.end - range.start + 1;
    const targetIndent = getInsertIndent(effects, toIndex);
    const movedBlock = effects.splice(range.start, blockSize);
    if (movedBlock.length === 0) return null;
    const adjustedToIndex = range.start < toIndex ? toIndex - blockSize : toIndex;
    const firstMoved = movedBlock.at(0);
    const originalIndent = firstMoved ? getEffectIndent(firstMoved) : targetIndent;
    const indentDifference = targetIndent - originalIndent;
    for (const effect of movedBlock) {
        setEffectIndent(effect, getEffectIndent(effect) + indentDifference);
    }
    effects.splice(adjustedToIndex, 0, ...movedBlock);
    const selected = adjustSelectionAfterMove(
        selectedEffectIndex,
        range.start,
        adjustedToIndex,
        blockSize,
    );
    return { effects, selectedEffectIndex: selected };
}

function moveSingleEffect(
    effects: triggerEffect[],
    fromIndex: number,
    toIndex: number,
    selectedEffectIndex: number,
): { effects: triggerEffect[]; selectedEffectIndex: number } | null {
    const targetIndent = getInsertIndent(effects, toIndex);
    const movedItem = effects.splice(fromIndex, 1).at(0);
    if (!movedItem) return null;
    const adjustedToIndex = fromIndex < toIndex ? toIndex - 1 : toIndex;
    setEffectIndent(movedItem, targetIndent);
    effects.splice(adjustedToIndex, 0, movedItem);
    const selected = adjustSelectionAfterMove(
        selectedEffectIndex,
        fromIndex,
        adjustedToIndex,
        1,
    );
    return { effects, selectedEffectIndex: selected };
}

/**
 * Moves an effect and returns a new effect array with updated selection.
 * 이펙트를 이동하고 갱신된 선택 인덱스와 새 이펙트 배열을 반환합니다.
 *
 * @param effects - Effect array to copy. / 복사할 이펙트 배열입니다.
 * @param fromIndex - Source effect index. / 원본 이펙트 인덱스입니다.
 * @param toIndex - Target insertion index. / 대상 삽입 인덱스입니다.
 * @param selectedEffectIndex - Current selected effect index. / 현재 선택된 이펙트 인덱스입니다.
 * @returns Updated array and selection, or null when the move is invalid. / 이동 결과이며, 유효하지 않으면 null입니다.
 */
export function moveEffectInArray(
    effects: triggerEffect[],
    fromIndex: number,
    toIndex: number,
    selectedEffectIndex: number,
): { effects: triggerEffect[]; selectedEffectIndex: number } | null {
    if (!canMoveEffect(effects, fromIndex, toIndex)) return null;
    const nextEffects = [...effects];
    const fromEffect = nextEffects.at(fromIndex);
    if (!fromEffect) return null;
    if (isBlockOpeningType(fromEffect.type)) {
        return moveBlockEffect(nextEffects, fromIndex, toIndex, selectedEffectIndex);
    }
    return moveSingleEffect(nextEffects, fromIndex, toIndex, selectedEffectIndex);
}

/**
 * Swaps two adjacent effects when both are safe to reorder at the same indentation.
 * 두 인접 이펙트가 같은 들여쓰기에서 안전하게 재정렬 가능할 때 서로 교환합니다.
 *
 * @param effects - Effect array to modify. / 수정할 이펙트 배열입니다.
 * @param indexA - First effect index. / 첫 번째 이펙트 인덱스입니다.
 * @param indexB - Second effect index. / 두 번째 이펙트 인덱스입니다.
 */
export function swapEffectPair(effects: triggerEffect[], indexA: number, indexB: number): void {
    const effectA = effects.at(indexA);
    const effectB = effects.at(indexB);
    if (!effectA || !effectB) return;
    if (isSwapForbiddenType(effectA.type) || isSwapForbiddenType(effectB.type)) return;
    if (getEffectIndent(effectA) !== getEffectIndent(effectB)) return;
    effects[indexA] = effectB;
    effects[indexB] = effectA;
}

/**
 * Checks whether an if effect already has a matching else branch.
 * if 이펙트에 이미 일치하는 else 분기가 있는지 확인합니다.
 *
 * @param effects - Effect array to inspect. / 검사할 이펙트 배열입니다.
 * @param index - Index of the if effect. / if 이펙트의 인덱스입니다.
 * @returns True when an else branch follows the if block. / if 블록 뒤에 else 분기가 있으면 true입니다.
 */
export function hasExistingElse(effects: triggerEffect[], index: number): boolean {
    const current = effects.at(index);
    if (!current) return false;
    if (current.type !== "v2If" && current.type !== "v2IfAdvanced") return false;
    const indent = getEffectIndent(current);
    const endIndex = findEndIndentIndex(effects, index + 1, indent);
    if (endIndex === -1) return false;
    const next = effects.at(endIndex + 1);
    return next?.type === "v2Else" && getEffectIndent(next) === indent;
}
