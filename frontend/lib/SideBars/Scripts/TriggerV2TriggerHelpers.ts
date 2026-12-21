import type { triggerEffect, triggerscript } from "@risuai/protocol/domain/triggers.ts";
import { z } from "zod";
import { triggerscriptSchema } from "src/ts/character/cards/importTriggerSchema";
import { downloadFile } from "src/ts/files/downloadFile";
import { safeStructuredClone } from "src/ts/util/polyfill";

/** Internal clipboard payload for copied triggers or effects. / 복사된 트리거 또는 이펙트를 위한 내부 클립보드 페이로드입니다. */
export type TriggerV2Clipboard =
    | { type: "trigger"; value: triggerscript[] }
    | { type: "effect"; value: triggerEffect[] };

/**
 * Imports validated trigger entries from JSON text into a trigger list.
 * 검증된 트리거 항목을 JSON 텍스트에서 읽어 트리거 목록에 추가합니다.
 *
 * @param value - Trigger list to append to. / 항목을 추가할 트리거 목록입니다.
 * @param text - JSON text to parse. / 파싱할 JSON 텍스트입니다.
 */
export function importTriggerText(value: triggerscript[], text: string): void {
    const raw: unknown = JSON.parse(text);
    const parsed = z.array(triggerscriptSchema).safeParse(raw);
    if (!parsed.success) return;
    for (const trigger of parsed.data) {
        value.push(trigger);
    }
}

async function handleImportFileChange(value: triggerscript[], event: Event): Promise<void> {
    if (!(event.currentTarget instanceof HTMLInputElement)) return;
    const file = event.currentTarget.files?.item(0);
    if (!file) return;
    try {
        const text = await file.text();
        importTriggerText(value, text);
    } catch (error) {
        console.error("Import error:", error);
    }
}

/**
 * Opens a file picker for importing trigger JSON into the list.
 * 트리거 JSON을 목록으로 가져오기 위한 파일 선택기를 엽니다.
 *
 * @param value - Trigger list to append imported triggers to. / 가져온 트리거를 추가할 트리거 목록입니다.
 */
export function openTriggerImportDialog(value: triggerscript[]): void {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json";
    input.onchange = (event) => {
        void handleImportFileChange(value, event);
    };
    input.click();
}

/**
 * Downloads all user triggers except the header entry as a JSON file.
 * 헤더 항목을 제외한 모든 사용자 트리거를 JSON 파일로 다운로드합니다.
 *
 * @param value - Trigger list to export. / 내보낼 트리거 목록입니다.
 */
export async function exportTriggersToFile(value: triggerscript[]): Promise<void> {
    const triggersToExport = value.slice(1);
    const jsonData = JSON.stringify(triggersToExport, null, 2);
    await downloadFile(`triggers-${new Date().getTime()}.json`, jsonData);
}

/**
 * Creates a clipboard payload from the selected triggers.
 * 선택된 트리거로 클립보드 페이로드를 생성합니다.
 *
 * @param value - Trigger list to copy from. / 복사할 트리거 목록입니다.
 * @param selectedIndex - Currently selected trigger index. / 현재 선택된 트리거 인덱스입니다.
 * @param selectedTriggerIndices - Indices of multi-selected triggers. / 다중 선택된 트리거 인덱스 목록입니다.
 * @returns Cloned clipboard payload. / 복제된 클립보드 페이로드입니다.
 */
export function createTriggerClipboard(
    value: triggerscript[],
    selectedIndex: number,
    selectedTriggerIndices: number[],
): TriggerV2Clipboard {
    if (selectedTriggerIndices.length > 0) {
        const selectedTriggers: triggerscript[] = [];
        for (const index of selectedTriggerIndices) {
            const trigger = value.at(index);
            if (trigger) selectedTriggers.push(trigger);
        }
        return { type: "trigger", value: safeStructuredClone(selectedTriggers) };
    }
    const current = value.at(selectedIndex);
    const triggers = current ? [current] : [];
    return { type: "trigger", value: safeStructuredClone(triggers) };
}

/**
 * Pastes cloned triggers into the trigger list.
 * 복제된 트리거를 트리거 목록에 붙여넣습니다.
 *
 * @param value - Trigger list to modify. / 수정할 트리거 목록입니다.
 * @param triggers - Trigger entries to paste. / 붙여넣을 트리거 항목입니다.
 * @param insertIndex - Index at which pasting starts. / 붙여넣기를 시작할 인덱스입니다.
 * @returns New selected trigger index. / 새로 선택될 트리거 인덱스입니다.
 */
export function pasteTriggers(value: triggerscript[], triggers: triggerscript[], insertIndex: number): number {
    let nextIndex = insertIndex;
    for (const trigger of triggers) {
        value.splice(nextIndex, 0, safeStructuredClone(trigger));
        nextIndex += 1;
    }
    return nextIndex - 1;
}

/**
 * Deletes the selected trigger or triggers while preserving the header entry.
 * 헤더 항목을 유지하면서 선택된 트리거를 삭제합니다.
 *
 * @param value - Trigger list to modify. / 수정할 트리거 목록입니다.
 * @param selectedTriggerIndices - Indices of selected triggers. / 선택된 트리거 인덱스 목록입니다.
 * @param selectedIndex - Currently selected trigger index. / 현재 선택된 트리거 인덱스입니다.
 * @returns New selected trigger index, or null when deletion is not allowed. / 삭제할 수 없으면 null이며, 아니면 새 선택 인덱스입니다.
 */
export function deleteSelectedTriggers(
    value: triggerscript[],
    selectedTriggerIndices: number[],
    selectedIndex: number,
): number | null {
    if (selectedTriggerIndices.length > 0) {
        if (selectedTriggerIndices.length >= value.length - 1) {
            return null;
        }
        const sortedIndices = [...selectedTriggerIndices].sort((a, b) => b - a);
        for (const index of sortedIndices) {
            if (index > 0 && index < value.length) {
                value.splice(index, 1);
            }
        }
        return Math.max(1, Math.min(selectedIndex, value.length - 1));
    }
    if (value.length <= 2) return null;
    value.splice(selectedIndex, 1);
    return Math.max(1, selectedIndex - 1);
}

/**
 * Moves a single trigger to another position.
 * 단일 트리거를 다른 위치로 이동합니다.
 *
 * @param value - Trigger list to copy. / 복사할 트리거 목록입니다.
 * @param fromIndex - Source trigger index. / 원본 트리거 인덱스입니다.
 * @param toIndex - Target insertion index. / 대상 삽입 인덱스입니다.
 * @param selectedIndex - Current selected trigger index. / 현재 선택된 트리거 인덱스입니다.
 * @returns Updated trigger list and selection, or null when the source is missing. / 갱신된 목록과 선택 인덱스이며, 원본이 없으면 null입니다.
 */
export function moveSingleTrigger(
    value: triggerscript[],
    fromIndex: number,
    toIndex: number,
    selectedIndex: number,
): { value: triggerscript[]; selectedIndex: number } | null {
    const triggers = [...value];
    const movedItem = triggers.splice(fromIndex, 1).at(0);
    if (!movedItem) return null;
    const adjustedToIndex = fromIndex < toIndex ? toIndex - 1 : toIndex;
    triggers.splice(adjustedToIndex, 0, movedItem);
    let nextSelected = selectedIndex;
    if (selectedIndex === fromIndex) {
        nextSelected = adjustedToIndex;
    } else if (fromIndex < selectedIndex && adjustedToIndex >= selectedIndex) {
        nextSelected = selectedIndex - 1;
    } else if (fromIndex > selectedIndex && adjustedToIndex <= selectedIndex) {
        nextSelected = selectedIndex + 1;
    }
    return { value: triggers, selectedIndex: nextSelected };
}

/**
 * Moves multiple selected triggers to a target insertion index.
 * 선택된 여러 트리거를 대상 삽입 인덱스로 이동합니다.
 *
 * @param value - Trigger list to copy. / 복사할 트리거 목록입니다.
 * @param selectedTriggerIndices - Indices of selected triggers. / 선택된 트리거 인덱스 목록입니다.
 * @param toIndex - Target insertion index. / 대상 삽입 인덱스입니다.
 * @returns Updated trigger list, selection indices, and active selection. / 갱신된 트리거 목록, 선택 인덱스 목록, 활성 선택 인덱스입니다.
 */
function collectTriggersAtIndices(value: triggerscript[], sortedIndices: number[]): triggerscript[] {
    const triggersToMove: triggerscript[] = [];
    for (const index of sortedIndices) {
        const trigger = value.at(index);
        if (trigger) triggersToMove.push(trigger);
    }
    return triggersToMove;
}

function removeTriggersAtIndices(triggers: triggerscript[], sortedIndices: number[]): void {
    for (let index = sortedIndices.length - 1; index >= 0; index -= 1) {
        triggers.splice(sortedIndices[index] ?? 0, 1);
    }
}

function computeMultipleInsertIndex(sortedIndices: number[], toIndex: number): number {
    let insertIndex = toIndex;
    for (const sortedIndex of sortedIndices) {
        if (sortedIndex < toIndex) insertIndex -= 1;
    }
    return Math.max(1, insertIndex);
}

function createSelectedRange(insertIndex: number, count: number): number[] {
    const selected: number[] = [];
    for (let index = 0; index < count; index += 1) {
        selected.push(insertIndex + index);
    }
    return selected;
}

/**
 * Moves multiple selected triggers to a target insertion index.
 * 선택된 여러 트리거를 대상 삽입 인덱스로 이동합니다.
 *
 * @param value - Trigger list to copy. / 복사할 트리거 목록입니다.
 * @param selectedTriggerIndices - Indices of selected triggers. / 선택된 트리거 인덱스 목록입니다.
 * @param toIndex - Target insertion index. / 대상 삽입 인덱스입니다.
 * @returns Updated trigger list, selection indices, and active selection. / 갱신된 트리거 목록, 선택 인덱스 목록, 활성 선택 인덱스입니다.
 */
export function moveMultipleTriggersArray(
    value: triggerscript[],
    selectedTriggerIndices: number[],
    toIndex: number,
): {
    value: triggerscript[];
    selectedTriggerIndices: number[];
    selectedIndex: number;
    lastSelectedTriggerIndex: number;
} {
    const sortedIndices = [...selectedTriggerIndices].sort((a, b) => a - b);
    const triggersToMove = collectTriggersAtIndices(value, sortedIndices);
    const triggers = [...value];
    removeTriggersAtIndices(triggers, sortedIndices);
    const insertIndex = computeMultipleInsertIndex(sortedIndices, toIndex);
    for (let index = 0; index < triggersToMove.length; index += 1) {
        const trigger = triggersToMove.at(index);
        if (trigger) triggers.splice(insertIndex + index, 0, trigger);
    }
    const newSelectedIndices = createSelectedRange(insertIndex, triggersToMove.length);
    const firstSelected = newSelectedIndices.at(0) ?? 0;
    return {
        value: triggers,
        selectedTriggerIndices: newSelectedIndices,
        selectedIndex: firstSelected,
        lastSelectedTriggerIndex: firstSelected,
    };
}

/**
 * Updates a trigger name and retargets references to the old name.
 * 트리거 이름을 갱신하고 이전 이름을 참조하던 대상들을 새 이름으로 변경합니다.
 *
 * @param value - Trigger list to modify. / 수정할 트리거 목록입니다.
 * @param selectedIndex - Index of the trigger being renamed. / 이름을 변경할 트리거의 인덱스입니다.
 * @param comment - New trigger name. / 새 트리거 이름입니다.
 */
export function renameTriggerAndReferences(value: triggerscript[], selectedIndex: number, comment: string): void {
    const current = value.at(selectedIndex);
    if (!current) return;
    const previous = current.comment;
    for (let triggerIndex = 1; triggerIndex < value.length; triggerIndex += 1) {
        const trigger = value.at(triggerIndex);
        if (!trigger) continue;
        for (const effect of trigger.effect) {
            if (effect.type === "v2RunTrigger" && effect.target === previous) {
                effect.target = comment;
            }
        }
    }
    current.comment = comment;
}

/**
 * Builds the positioning CSS for a context menu within the viewport.
 * 뷰포트 내에서 컨텍스트 메뉴의 위치 지정 CSS를 생성합니다.
 *
 * @param clientX - Pointer X coordinate. / 포인터 X 좌표입니다.
 * @param clientY - Pointer Y coordinate. / 포인터 Y 좌표입니다.
 * @param innerWidth - Viewport width. / 뷰포트 너비입니다.
 * @param innerHeight - Viewport height. / 뷰포트 높이입니다.
 * @returns Combined vertical and horizontal CSS position declarations. / 세로 및 가로 CSS 위치 선언을 합친 문자열입니다.
 */
export function buildContextMenuStyle(
    clientX: number,
    clientY: number,
    innerWidth: number,
    innerHeight: number,
): string {
    const yPosition = clientY > innerHeight * 0.75
        ? `bottom: ${innerHeight - clientY}px;`
        : `top: ${clientY}px;`;
    const xPosition = clientX > innerWidth * 0.75
        ? `right: ${innerWidth - clientX}px;`
        : `left: ${clientX}px;`;
    return `${yPosition} ${xPosition}`;
}

/**
 * Creates a selected index range for shift-click trigger selection.
 * Shift 클릭 트리거 선택을 위한 선택 인덱스 범위를 생성합니다.
 *
 * @param startIndex - Anchor trigger index. / 기준 트리거 인덱스입니다.
 * @param endIndex - Clicked trigger index. / 클릭한 트리거 인덱스입니다.
 * @returns Selected trigger indices excluding the header. / 헤더를 제외한 선택된 트리거 인덱스 목록입니다.
 */
export function createTriggerSelectionRange(startIndex: number, endIndex: number): number[] {
    const start = Math.min(startIndex, endIndex);
    const end = Math.max(startIndex, endIndex);
    const range: number[] = [];
    for (let index = start; index <= end; index += 1) {
        if (index > 0) range.push(index);
    }
    return range;
}
