import { SvelteSet } from "svelte/reactivity";
import { z } from "zod";
import { getAssetCategory, type AssetCategory } from "src/ts/media/assetUtils";
import type { AssetFolder, AssetTuple } from "src/ts/media/assetManagerUtils";

/** Sort modes supported by the asset manager gallery. 자산 관리자 갤러리가 지원하는 정렬 모드입니다. */
export type AssetManagerSortOption = "index" | "nameAsc" | "nameDesc" | "ext";

/** Preview target registered on an asset thumbnail element. 자산 썸네일 요소에 등록된 미리보기 대상입니다. */
export interface AssetManagerPreviewTarget {
  assetId: string;
  category: AssetCategory;
}

/** Viewport preview registration tracked per asset element. 자산 요소별로 추적되는 뷰포트 미리보기 등록 정보입니다. */
export interface AssetManagerPreviewRegistration {
  target: AssetManagerPreviewTarget;
  isNearViewport: boolean;
  activeAssetId: string | null;
  loadVersion: number;
}

/** Marquee selection rectangle in gallery scroll coordinates. 갤러리 스크롤 좌표계의 마퀴 선택 사각형입니다. */
export interface AssetManagerMarqueeRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Filtered asset row ready for gallery rendering. 갤러리 렌더링 준비가 된 필터링된 자산 행입니다. */
export interface AssetManagerProcessedAsset {
  item: AssetTuple;
  originalIndex: number;
  name: string;
  assetId: string;
  ext: string;
  category: AssetCategory;
}

/** Lightbox metadata for the currently inspected asset. 현재 검사 중인 자산의 라이트박스 메타데이터입니다. */
export interface AssetManagerInspectingAsset {
  originalIndex: number;
  name: string;
  assetId: string;
  ext: string;
  category: AssetCategory;
  isExcluded: boolean;
  defaultTag: string;
}

/** Per-category asset counts for filter chips. 필터 칩용 카테고리별 자산 개수입니다. */
export type AssetManagerCategoryCounts = Record<AssetCategory, number>;

/** Input used to build the filtered and sorted gallery list. 필터링 및 정렬된 갤러리 목록을 만드는 입력입니다. */
export interface BuildProcessedAssetsInput {
  rawAssets: AssetTuple[];
  assetFolderAssignments: Record<string, string>;
  validFolderIds: ReadonlySet<string>;
  currentFolderId: string | null;
  selectedCategory: AssetCategory;
  searchQuery: string;
  sortOption: AssetManagerSortOption;
}

/**
 * Resolves a lowercase asset extension from a legacy asset tuple.
 * 레거시 자산 튜플에서 소문자 자산 확장자를 확인합니다.
 *
 * @param asset - Legacy asset tuple. 레거시 자산 튜플입니다.
 * @returns Lowercase extension. 소문자 확장자입니다.
 */
export function getAssetTupleExtension(asset: AssetTuple): string {
  return (asset[2] || asset[1].split(".").pop() || "png").toLowerCase();
}

/**
 * Resolves a lowercase asset extension from an asset name.
 * 자산 이름에서 소문자 자산 확장자를 확인합니다.
 *
 * @param name - Asset name. 자산 이름입니다.
 * @returns Lowercase extension. 소문자 확장자입니다.
 */
export function getAssetExtensionFromName(name: string): string {
  return (name.split(".").pop() || "png").toLowerCase();
}

/**
 * Builds the filtered and sorted asset list shown in the gallery.
 * 갤러리에 표시되는 필터링 및 정렬된 자산 목록을 만듭니다.
 *
 * @param input - Current gallery filter state. 현재 갤러리 필터 상태입니다.
 * @returns Filtered asset rows. 필터링된 자산 행 목록입니다.
 */
export function buildProcessedAssets(
  input: BuildProcessedAssetsInput,
): AssetManagerProcessedAsset[] {
  let list: AssetManagerProcessedAsset[] = input.rawAssets.map(
    (item, originalIndex) => {
      const ext = getAssetTupleExtension(item);
      return {
        item,
        originalIndex,
        name: item[0] || "",
        assetId: item[1] || "",
        ext,
        category: getAssetCategory(ext),
      };
    },
  );

  list = list.filter((asset) => {
    const assignedFolder = input.assetFolderAssignments[asset.name];
    const normalizedFolder =
      assignedFolder && input.validFolderIds.has(assignedFolder)
        ? assignedFolder
        : null;
    return normalizedFolder === input.currentFolderId;
  });

  if (input.selectedCategory !== "all") {
    list = list.filter((asset) => asset.category === input.selectedCategory);
  }

  const query = input.searchQuery.trim().toLowerCase();
  if (query) {
    list = list.filter(
      (asset) =>
        asset.name.toLowerCase().includes(query) ||
        asset.ext.toLowerCase().includes(query) ||
        asset.assetId.toLowerCase().includes(query),
    );
  }

  return sortProcessedAssets(list, input.sortOption);
}

/**
 * Sorts processed assets in place according to the selected sort option.
 * 선택한 정렬 옵션에 따라 처리된 자산을 제자리에서 정렬합니다.
 *
 * @param list - Asset list to sort. 정렬할 자산 목록입니다.
 * @param sortOption - Selected sort mode. 선택한 정렬 모드입니다.
 * @returns Sorted asset list. 정렬된 자산 목록입니다.
 */
function sortProcessedAssets(
  list: AssetManagerProcessedAsset[],
  sortOption: AssetManagerSortOption,
): AssetManagerProcessedAsset[] {
  if (sortOption === "nameAsc") {
    list.sort((a, b) => a.name.localeCompare(b.name));
  } else if (sortOption === "nameDesc") {
    list.sort((a, b) => b.name.localeCompare(a.name));
  } else if (sortOption === "ext") {
    list.sort(
      (a, b) => a.ext.localeCompare(b.ext) || a.name.localeCompare(b.name),
    );
  }
  return list;
}

/**
 * Counts assets per category for toolbar filter chips.
 * 도구 모음 필터 칩용으로 카테고리별 자산 수를 계산합니다.
 *
 * @param rawAssets - Legacy asset tuples. 레거시 자산 튜플 목록입니다.
 * @returns Category counts. 카테고리별 개수입니다.
 */
export function buildCategoryCounts(
  rawAssets: AssetTuple[],
): AssetManagerCategoryCounts {
  const counts: AssetManagerCategoryCounts = {
    all: rawAssets.length,
    image: 0,
    audio: 0,
    video: 0,
    font: 0,
    other: 0,
  };
  for (const asset of rawAssets) {
    const category = getAssetCategory(getAssetTupleExtension(asset));
    counts[category] += 1;
  }
  return counts;
}

/**
 * Builds the folder breadcrumb path for the current folder.
 * 현재 폴더의 폴더 탐색 경로를 만듭니다.
 *
 * @param folders - All asset folders. 모든 자산 폴더입니다.
 * @param currentFolderId - Current folder id or null. 현재 폴더 ID 또는 null입니다.
 * @returns Breadcrumb folders from root to current. 루트부터 현재까지의 탐색 폴더입니다.
 */
export function buildFolderBreadcrumbs(
  folders: AssetFolder[],
  currentFolderId: string | null,
): AssetFolder[] {
  const result: AssetFolder[] = [];
  let id = currentFolderId;
  const seen = new SvelteSet<string>();
  while (id && !seen.has(id)) {
    seen.add(id);
    const folder = folders.find((candidate) => candidate.id === id);
    if (!folder) break;
    result.unshift(folder);
    id = folder.parentId ?? null;
  }
  return result;
}

/**
 * Filters direct child folders for the current folder and search query.
 * 현재 폴더와 검색어에 맞는 바로 아래 하위 폴더를 필터링합니다.
 *
 * @param folders - All asset folders. 모든 자산 폴더입니다.
 * @param currentFolderId - Current folder id or null. 현재 폴더 ID 또는 null입니다.
 * @param searchQuery - Current folder search text. 현재 폴더 검색어입니다.
 * @returns Visible child folders. 표시되는 하위 폴더입니다.
 */
export function filterVisibleFolders(
  folders: AssetFolder[],
  currentFolderId: string | null,
  searchQuery: string,
): AssetFolder[] {
  const query = searchQuery.trim().toLowerCase();
  return folders.filter(
    (folder) =>
      (folder.parentId ?? null) === currentFolderId &&
      (!query || folder.name.toLowerCase().includes(query)),
  );
}

/**
 * Builds a slash-separated path label for a folder.
 * 폴더의 슬래시 구분 경로 레이블을 만듭니다.
 *
 * @param folder - Target folder. 대상 폴더입니다.
 * @param folders - All asset folders. 모든 자산 폴더입니다.
 * @returns Folder path label. 폴더 경로 레이블입니다.
 */
export function getFolderPathLabel(
  folder: AssetFolder,
  folders: AssetFolder[],
): string {
  const parts = [folder.name];
  let parentId = folder.parentId;
  const seen = new SvelteSet<string>([folder.id]);
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = folders.find((candidate) => candidate.id === parentId);
    if (!parent) break;
    parts.unshift(parent.name);
    parentId = parent.parentId;
  }
  return parts.join(" / ");
}

/**
 * Collects indices targeted by batch rename in display order.
 * 일괄 이름 변경 대상 인덱스를 표시 순서대로 수집합니다.
 *
 * @param processedAssets - Filtered asset rows. 필터링된 자산 행입니다.
 * @param selectedIndices - Selected asset indices. 선택된 자산 인덱스입니다.
 * @param scope - Rename scope. 이름 변경 범위입니다.
 * @returns Target indices for rename. 이름 변경 대상 인덱스입니다.
 */
export function buildBatchRenameTargetIndices(
  processedAssets: AssetManagerProcessedAsset[],
  selectedIndices: ReadonlySet<number>,
  scope: "selected" | "filtered",
): number[] {
  if (scope === "filtered") {
    return processedAssets.map((asset) => asset.originalIndex);
  }
  const ordered = processedAssets
    .filter((asset) => selectedIndices.has(asset.originalIndex))
    .map((asset) => asset.originalIndex);
  const visibleSet = new SvelteSet(ordered);
  const hidden = Array.from(selectedIndices)
    .filter((index) => !visibleSet.has(index))
    .sort((a, b) => a - b);
  return [...ordered, ...hidden];
}

/**
 * Computes marquee-selected asset indices from a gallery selection rectangle.
 * 갤러리 선택 사각형에서 마퀴로 선택된 자산 인덱스를 계산합니다.
 *
 * @param galleryEl - Scrollable gallery element. 스크롤 가능한 갤러리 요소입니다.
 * @param rect - Marquee rectangle in scroll coordinates. 스크롤 좌표계의 마퀴 사각형입니다.
 * @param additive - Whether initial selection is preserved. 초기 선택을 유지할지 여부입니다.
 * @param initialSelection - Selection before the marquee started. 마퀴 시작 전 선택입니다.
 * @returns Selected asset indices. 선택된 자산 인덱스입니다.
 */
export function computeMarqueeSelection(
  galleryEl: HTMLDivElement,
  rect: AssetManagerMarqueeRect,
  additive: boolean,
  initialSelection: ReadonlySet<number>,
): Set<number> {
  const galleryBounds = galleryEl.getBoundingClientRect();
  const selectionBounds = {
    left: galleryBounds.left + rect.left - galleryEl.scrollLeft,
    top: galleryBounds.top + rect.top - galleryEl.scrollTop,
    right:
      galleryBounds.left + rect.left + rect.width - galleryEl.scrollLeft,
    bottom:
      galleryBounds.top + rect.top + rect.height - galleryEl.scrollTop,
  };
  const next = additive
    ? new SvelteSet(initialSelection)
    : new SvelteSet<number>();

  for (const element of galleryEl.querySelectorAll<HTMLElement>(
    "[data-asset-index]",
  )) {
    const index = Number(element.dataset.assetIndex);
    if (!Number.isInteger(index)) continue;
    const bounds = element.getBoundingClientRect();
    const intersects =
      selectionBounds.left <= bounds.right &&
      selectionBounds.right >= bounds.left &&
      selectionBounds.top <= bounds.bottom &&
      selectionBounds.bottom >= bounds.top;
    if (intersects) next.add(index);
  }
  return next;
}

/**
 * Resolves the current asset name safely by index.
 * 인덱스로 현재 자산 이름을 안전하게 조회합니다.
 *
 * @param assets - Legacy asset tuples. 레거시 자산 튜플입니다.
 * @param index - Asset index. 자산 인덱스입니다.
 * @returns Asset name or empty string. 자산 이름 또는 빈 문자열입니다.
 */
export function getAssetNameAt(
  assets: AssetTuple[],
  index: number,
): string {
  const asset = assets.at(index);
  if (!asset) return "";
  return asset[0];
}

const droppedAssetIndicesSchema = z.array(z.number());

/**
 * Parses dropped internal asset indices from drag data.
 * 드래그 데이터에서 드롭된 내부 자산 인덱스를 파싱합니다.
 *
 * @param encoded - JSON-encoded drag payload. JSON으로 인코딩된 드래그 페이로드입니다.
 * @returns Integer indices, or null when invalid. 정수 인덱스이며 유효하지 않으면 null입니다.
 */
export function parseDroppedAssetIndices(encoded: string): number[] | null {
  try {
    const parsed: unknown = JSON.parse(encoded);
    const result = droppedAssetIndicesSchema.safeParse(parsed);
    if (!result.success) return null;
    return result.data.filter((index) => Number.isInteger(index));
  } catch (error) {
    console.error("Failed to parse dropped asset indices", error);
    return null;
  }
}

/**
 * Renames one asset tuple while preserving its id and extension.
 * 자산 튜플 하나의 이름을 바꾸면서 ID와 확장자를 유지합니다.
 *
 * @param assets - Legacy asset tuples. 레거시 자산 튜플입니다.
 * @param index - Asset index to rename. 이름을 바꿀 자산 인덱스입니다.
 * @param name - New display name. 새 표시 이름입니다.
 * @returns Updated asset tuple list. 갱신된 자산 튜플 목록입니다.
 */
export function renameAssetAt(
  assets: AssetTuple[],
  index: number,
  name: string,
): AssetTuple[] {
  return assets.map((asset, assetIndex): AssetTuple =>
    assetIndex === index ? [name, asset[1], asset[2]] : asset,
  );
}

/**
 * Collects non-empty string fields from selected asset tuples.
 * 선택된 자산 튜플에서 비어 있지 않은 문자열 필드를 수집합니다.
 *
 * @param assets - Legacy asset tuples. 레거시 자산 튜플입니다.
 * @param indices - Selected asset indices. 선택된 자산 인덱스입니다.
 * @param field - Tuple field to read (name or id). 읽을 튜플 필드(이름 또는 ID)입니다.
 * @returns Non-empty field values. 비어 있지 않은 필드 값입니다.
 */
export function collectSelectedAssetValues(
  assets: AssetTuple[],
  indices: ReadonlySet<number>,
  field: 0 | 1,
): string[] {
  const values: string[] = [];
  for (const index of indices) {
    const asset = assets.at(index);
    const value = asset?.[field];
    if (value) values.push(value);
  }
  return values;
}

/** Point in gallery scroll coordinates. 갤러리 스크롤 좌표계의 점입니다. */
export interface AssetManagerGalleryPoint {
  x: number;
  y: number;
}

/**
 * Converts a pointer event into gallery scroll coordinates.
 * 포인터 이벤트를 갤러리 스크롤 좌표로 변환합니다.
 *
 * @param gallery - Scrollable gallery element. 스크롤 가능한 갤러리 요소입니다.
 * @param event - Pointer event to convert. 변환할 포인터 이벤트입니다.
 * @returns Gallery point. 갤러리 좌표입니다.
 */
export function getGalleryPoint(
  gallery: HTMLDivElement,
  event: PointerEvent,
): AssetManagerGalleryPoint {
  const bounds = gallery.getBoundingClientRect();
  return {
    x: event.clientX - bounds.left + gallery.scrollLeft,
    y: event.clientY - bounds.top + gallery.scrollTop,
  };
}

/**
 * Checks whether a pointer event landed on the gallery scrollbars.
 * 포인터 이벤트가 갤러리 스크롤바에 발생했는지 확인합니다.
 *
 * @param gallery - Scrollable gallery element. 스크롤 가능한 갤러리 요소입니다.
 * @param event - Pointer event to check. 확인할 포인터 이벤트입니다.
 * @returns Whether the event targets scrollbar gutters. 스크롤바 여백 대상 여부입니다.
 */
export function isGalleryScrollbarEvent(
  gallery: HTMLDivElement,
  event: PointerEvent,
): boolean {
  const bounds = gallery.getBoundingClientRect();
  const verticalScrollbarWidth = gallery.offsetWidth - gallery.clientWidth;
  const horizontalScrollbarHeight = gallery.offsetHeight - gallery.clientHeight;
  const onVertical =
    verticalScrollbarWidth > 0 &&
    event.clientX >= bounds.right - verticalScrollbarWidth;
  const onHorizontal =
    horizontalScrollbarHeight > 0 &&
    event.clientY >= bounds.bottom - horizontalScrollbarHeight;
  return onVertical || onHorizontal;
}

/**
 * Checks whether a pointer event targets an interactive gallery control.
 * 포인터 이벤트가 상호작용 가능한 갤러리 컨트롤을 대상으로 하는지 확인합니다.
 *
 * @param target - Event target to inspect. 확인할 이벤트 대상입니다.
 * @returns Whether the target is interactive. 상호작용 대상 여부입니다.
 */
export function isInteractiveGalleryTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest(
      "[data-asset-index], [data-folder-id], button, input, textarea, select, a, table",
    ),
  );
}

/**
 * Applies one selection toggle to a copied selection set.
 * 복사한 선택 집합에 선택 토글 하나를 적용합니다.
 *
 * @param current - Current selected indices. 현재 선택된 인덱스입니다.
 * @param index - Asset index to update. 갱신할 자산 인덱스입니다.
 * @param mode - Select or deselect mode. 선택 또는 선택 해제 모드입니다.
 * @returns Updated selection set. 갱신된 선택 집합입니다.
 */
export function applyAssetSelectionMode(
  current: ReadonlySet<number>,
  index: number,
  mode: "select" | "deselect",
): Set<number> {
  const next = new SvelteSet(current);
  if (mode === "select") next.add(index);
  else next.delete(index);
  return next;
}

/**
 * Computes an inverted selection over the provided asset indices.
 * 제공된 자산 인덱스에 대해 반전된 선택을 계산합니다.
 *
 * @param selected - Current selected indices. 현재 선택된 인덱스입니다.
 * @param assetIndices - Candidate asset indices. 후보 자산 인덱스입니다.
 * @returns Inverted selection set. 반전된 선택 집합입니다.
 */
export function invertAssetSelection(
  selected: ReadonlySet<number>,
  assetIndices: number[],
): Set<number> {
  const next = new SvelteSet<number>();
  for (const index of assetIndices) {
    if (!selected.has(index)) next.add(index);
  }
  return next;
}

/**
 * Resolves whether an asset click toggles selection or opens the inspector.
 * 자산 클릭이 선택을 토글할지 검사기를 열지 해석합니다.
 *
 * @param event - Click event modifiers. 클릭 이벤트 보조키입니다.
 * @returns Click mode. 클릭 모드입니다.
 */
export function getAssetClickMode(
  event: Pick<MouseEvent, "shiftKey" | "ctrlKey" | "metaKey">,
): "toggle" | "inspect" {
  if (event.shiftKey || event.ctrlKey || event.metaKey) return "toggle";
  return "inspect";
}
