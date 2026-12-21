import type Sortable from "sortablejs";
import { SvelteSet } from "svelte/reactivity";
import type { loreBook } from "@risuai/protocol/domain/database.ts";

/**
 * Input needed to reorder a lorebook list after a drag operation.
 * 드래그 작업 후 로어북 목록을 재정렬하는 데 필요한 입력입니다.
 */
export interface LoreBookReorderInput {
  /** Current data array being dragged. 드래그 중인 현재 데이터 배열입니다. */
  currentArray: loreBook[];
  /** Source index reported by SortableJS. SortableJS가 보고한 원본 인덱스입니다. */
  oldIndex: number;
  /** Target index reported by SortableJS. SortableJS가 보고한 대상 인덱스입니다. */
  newIndex: number;
  /** Folder key of the source list. 원본 목록의 폴더 키입니다. */
  sourceFolder: string;
  /** Folder key of the target list. 대상 목록의 폴더 키입니다. */
  targetFolder: string;
}

/**
 * Restores SortableJS's DOM move so Svelte can render data changes cleanly.
 * Svelte가 데이터 변경을 깔끔하게 렌더링할 수 있도록 SortableJS의 DOM 이동을 복원합니다.
 *
 * @param event - SortableJS drag event. SortableJS 드래그 이벤트입니다.
 * @param originalIndex - Original index before dragging. 드래그 전 원본 인덱스입니다.
 */
export function revertSortableDomMove(
  event: Sortable.SortableEvent,
  originalIndex: number,
): void {
  const originalParent = event.from;
  if (event.item.parentNode === originalParent) return;
  const referenceNode = originalParent.children.item(originalIndex);
  if (referenceNode) {
    originalParent.insertBefore(event.item, referenceNode);
    return;
  }
  originalParent.appendChild(event.item);
}

/**
 * Appends a lorebook item followed by its folder children if it is a folder.
 * 로어북 항목이 폴더이면 해당 항목과 폴더의 자식 항목들을 이어서 추가합니다.
 *
 * @param item - Item to append. 추가할 항목입니다.
 * @param items - Full list being organized. 정리 중인 전체 목록입니다.
 * @param sortedArray - Output list receiving items. 항목을 받는 출력 목록입니다.
 * @param processedItems - Items already appended. 이미 추가된 항목 집합입니다.
 */
function appendWithFolderChildren(
  item: loreBook,
  items: loreBook[],
  sortedArray: loreBook[],
  processedItems: SvelteSet<loreBook>,
): void {
  if (processedItems.has(item)) return;
  sortedArray.push(item);
  processedItems.add(item);
  if (item.mode !== "folder") return;
  for (const subItem of items) {
    if (processedItems.has(subItem)) continue;
    if (subItem.folder === item.key) {
      sortedArray.push(subItem);
      processedItems.add(subItem);
    }
  }
}

/**
 * Reorganizes lorebook items so each folder is followed by its children.
 * 각 폴더 뒤에 자식 항목이 오도록 로어북 항목을 재구성합니다.
 *
 * @param items - Ordered items before folder grouping. 폴더 그룹화 전 정렬된 항목입니다.
 * @returns Items grouped by folder order. 폴더 순서대로 그룹화된 항목입니다.
 */
export function reorganizeLoreBooksByFolder(items: loreBook[]): loreBook[] {
  const sortedArray: loreBook[] = [];
  const processedItems = new SvelteSet<loreBook>();
  for (const item of items) {
    appendWithFolderChildren(item, items, sortedArray, processedItems);
  }
  return sortedArray;
}

/**
 * Applies a drag reorder and folder assignment to a lorebook array.
 * 로어북 배열에 드래그 재정렬과 폴더 지정을 적용합니다.
 *
 * @param input - Drag reorder details. 드래그 재정렬 세부 정보입니다.
 * @returns Reordered lorebooks, or null for an invalid source index. 재정렬된 로어북 또는 잘못된 원본 인덱스이면 null입니다.
 */
export function reorderLoreBooks(input: LoreBookReorderInput): loreBook[] | null {
  if (input.oldIndex < 0) return null;
  if (input.oldIndex >= input.currentArray.length) return null;
  const movedItem = input.currentArray[input.oldIndex];

  const newArray = [...input.currentArray];
  const updatedMovedItem = { ...movedItem };
  const folderChanged = input.sourceFolder !== input.targetFolder;
  if (folderChanged) {
    if (input.targetFolder) {
      updatedMovedItem.folder = input.targetFolder;
    } else {
      delete updatedMovedItem.folder;
    }
  }

  let finalNewIndex = input.newIndex;
  if (folderChanged && input.oldIndex < input.newIndex) {
    finalNewIndex -= 1;
  }

  newArray.splice(input.oldIndex, 1);
  const adjustedFinalIndex = Math.min(finalNewIndex, newArray.length);
  newArray.splice(adjustedFinalIndex, 0, updatedMovedItem);
  return reorganizeLoreBooksByFolder(newArray);
}
