<script lang="ts">
    import { onMount } from "svelte";
    import { UploadCloudIcon } from "@lucide/svelte";
    import { SvelteSet } from "svelte/reactivity";
    import { assetManagerModalStore } from "src/ts/core/stores.svelte";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import * as m from "src/paraglide/messages";
    import { selectMultipleFile } from "src/ts/util/util";
    import { alertConfirm, alertInput } from "src/ts/gui/alert";
    import { v4 as uuidv4 } from "uuid";
    import {
        getAssetCategory,
        getDefaultMacroTag,
        copyTextToClipboard,
        processAssetUploads,
        SUPPORTED_ASSET_EXTENSIONS,
        type AssetCategory
    } from "src/ts/media/assetUtils";
    import {
        applyBatchRenamePreview,
        buildBatchRenamePreview,
        collectAssetFolderSubtree,
        remapAssetFolderAssignments,
        selectAssetRange,
        type AssetFolder
    } from "src/ts/media/assetManagerUtils";
    import {
        applyAssetSelectionMode,
        buildBatchRenameTargetIndices,
        buildCategoryCounts,
        buildFolderBreadcrumbs,
        buildProcessedAssets,
        collectSelectedAssetValues,
        computeMarqueeSelection,
        filterVisibleFolders,
        getAssetClickMode,
        getAssetNameAt,
        getAssetTupleExtension,
        getGalleryPoint,
        invertAssetSelection,
        isGalleryScrollbarEvent,
        isInteractiveGalleryTarget,
        parseDroppedAssetIndices,
        renameAssetAt,
        type AssetManagerMarqueeRect,
        type AssetManagerSortOption,
    } from "./AssetManagerModalUtils";
    import { createAssetManagerPreviewController } from "./AssetManagerModalPreview.svelte";
    import { dispatchAssetManagerKeyAction } from "./AssetManagerModalKeyboard";
    import {
        closeAssetManagerModal,
        updateActiveCharacter,
        updateActiveChat,
    } from "./AssetManagerModalStorage";
    import AssetManagerModalHeader from "./AssetManagerModalHeader.svelte";
    import AssetManagerModalGallery from "./AssetManagerModalGallery.svelte";
    import AssetManagerModalLightbox from "./AssetManagerModalLightbox.svelte";

    // View & layout states
    let viewMode: "grid" | "list" = $state("grid");
    let gridSize: "sm" | "md" | "lg" = $state("md");
    let searchQuery = $state("");
    let selectedCategory: AssetCategory = $state(assetManagerModalStore.filterType);
    let sortOption: AssetManagerSortOption = $state("index");
    let selectedIndices = $state<Set<number>>(new Set());
    let selectionAnchor: number | null = $state(null);
    let currentFolderId: string | null = $state(null);

    let marqueeRect: AssetManagerMarqueeRect | null = $state(null);
    let marqueePointerId: number | null = $state(null);
    let marqueeStart = { x: 0, y: 0 };
    let marqueeInitialSelection: Set<number> = new Set<number>();
    let marqueeAdditive = false;
    let marqueeKeepBulkBar = $state(false);

    // Professional batch rename workspace
    let batchRenameOpen = $state(false);
    let batchRenamePattern = $state("");
    let batchRenameReplacement = $state("");
    let batchRenameFlags = $state("g");
    let batchRenameStartAt = $state(1);
    let batchRenameScope: "selected" | "filtered" = $state("selected");

    // Lightbox full-size preview state
    let inspectingIndex: number | null = $state(
        assetManagerModalStore.selectedAssetIndex >= 0 ? assetManagerModalStore.selectedAssetIndex : null
    );

    // Editing states in lightbox
    let isEditingName = $state(false);
    let renameInput = $state("");

    // Toast & feedback state
    let copiedTagKey: string | null = $state(null);
    let isDraggingFiles = $state(false);

    const lowSpecModeKeys = ["lowSpecMode"] as const;
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(lowSpecModeKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(lowSpecModeKeys);
        },
    });
    let lowSpecMode = $derived(settingsQuery.data?.lowSpecMode ?? false);

    const characterQuery = createSqlQuery({
        domains: ["character"],
        query: async () => {
            const chaId = activeSelection.chaId;
            if (!chaId) return null;
            const sql = await getSqlStorage();
            try {
                return await sql.character.read(
                    chaId,
                    "type",
                    "name",
                    "additionalAssets",
                    "additionalAssetFolders",
                    "additionalAssetFolderAssignments",
                    "prebuiltAssetExclude",
                );
            } catch {
                return null;
            }
        },
    });

    let currentChar = $derived(characterQuery.data);

    let rawAssets = $derived(currentChar?.additionalAssets ?? []);
    let currentPrebuiltExclude = $derived(currentChar?.prebuiltAssetExclude ?? []);
    let assetFolders = $derived(currentChar?.additionalAssetFolders ?? []);
    let assetFolderAssignments = $derived(currentChar?.additionalAssetFolderAssignments ?? {});
    let validFolderIds = $derived(new SvelteSet(assetFolders.map((folder) => folder.id)));
    let visibleFolders = $derived(filterVisibleFolders(assetFolders, currentFolderId, searchQuery));
    let folderBreadcrumbs = $derived(buildFolderBreadcrumbs(assetFolders, currentFolderId));

    // Category counts for filter badges
    let categoryCounts = $derived(buildCategoryCounts(rawAssets));

    // Keep only near-viewport original image URLs in component state so the
    // gallery does not retain every asset source while scrolling large libraries.
    let galleryEl = $state<HTMLDivElement | null>(null);
    let previewController = createAssetManagerPreviewController({
        getGalleryEl: () => galleryEl,
        getLowSpecMode: () => lowSpecMode,
    });
    const resolveAssetSrc = previewController.resolveAssetSrc.bind(previewController);
    const observeAssetPreview = previewController.observeAssetPreview.bind(previewController);

    // Processed and filtered list of assets
    let processedAssets = $derived(buildProcessedAssets({
        rawAssets,
        assetFolderAssignments,
        validFolderIds,
        currentFolderId,
        selectedCategory,
        searchQuery,
        sortOption,
    }));

    // Progressive rendering limit for instantaneous modal rendering with large asset lists
    let displayLimit = $state(48);

    $effect(() => {
        void selectedCategory;
        void searchQuery;
        void sortOption;
        void currentFolderId;
        displayLimit = 48;
    });

    $effect(() => {
        if (currentFolderId && !validFolderIds.has(currentFolderId)) currentFolderId = null;
    });

    let displayedAssets = $derived(processedAssets.slice(0, displayLimit));

    let batchRenameTargetIndices = $derived(buildBatchRenameTargetIndices(
        processedAssets,
        selectedIndices,
        batchRenameScope,
    ));

    let batchRenamePreview = $derived(
        buildBatchRenamePreview(rawAssets, batchRenameTargetIndices, {
            pattern: batchRenamePattern,
            replacement: batchRenameReplacement,
            flags: batchRenameFlags,
            startAt: batchRenameStartAt
        })
    );

    function handleGalleryScroll(e: UIEvent) {
        if (!(e.currentTarget instanceof HTMLElement)) return;
        const target = e.currentTarget;
        if (target.scrollTop + target.clientHeight < target.scrollHeight - 400) return;
        if (displayLimit >= processedAssets.length) return;
        displayLimit = Math.min(displayLimit + 48, processedAssets.length);
    }

    // Current inspecting asset item for lightbox
    let inspectingAsset = $derived.by(() => {
        if (inspectingIndex === null || !rawAssets[inspectingIndex]) return null;
        const item = rawAssets[inspectingIndex];
        const ext = getAssetTupleExtension(item);
        return {
            originalIndex: inspectingIndex,
            name: item[0],
            assetId: item[1],
            ext,
            category: getAssetCategory(ext),
            isExcluded: currentChar?.prebuiltAssetExclude?.includes(item[1]) ?? false,
            defaultTag: getDefaultMacroTag(ext, item[0])
        };
    });

    let inspectingSrcUrl = $state("");
    let inspectingLoadVersion = 0;

    $effect(() => {
        const assetId = inspectingAsset?.assetId;
        const version = ++inspectingLoadVersion;
        inspectingSrcUrl = "";
        if (!assetId) return;

        resolveAssetSrc(assetId)
            .then((url) => {
                if (version === inspectingLoadVersion) {
                    inspectingSrcUrl = url;
                }
            })
            .catch((error) => {
                console.error("Failed to load full asset preview", error);
            });

        return () => {
            inspectingLoadVersion++;
            inspectingSrcUrl = "";
        };
    });

    $effect(() => {
        if (inspectingAsset) {
            renameInput = inspectingAsset.name;
            isEditingName = false;
        }
    });

/**
 * Handles Escape by closing the batch panel, inspector, or modal.
 * Escape 키로 일괄 패널, 검사기 또는 모달을 닫습니다.
 */
    function handleEscapeKey() {
        if (batchRenameOpen) { batchRenameOpen = false; return; }
        if (inspectingIndex !== null) { inspectingIndex = null; return; }
        closeAssetManagerModal();
    }

    function handleKeyDown(e: KeyboardEvent) {
        dispatchAssetManagerKeyAction(e, {
            hasSelection: selectedIndices.size > 0,
            hasInspecting: inspectingIndex !== null,
        }, {
            onEscape: handleEscapeKey,
            onSelectAll: selectAll,
            onDelete: () => { void handleBatchDelete(); },
            onInspectorPrev: () => navigateInspector(-1),
            onInspectorNext: () => navigateInspector(1),
        });
    }

    function updateMarqueeSelection() {
        if (!galleryEl || !marqueeRect) return;
        selectedIndices = computeMarqueeSelection(
            galleryEl,
            marqueeRect,
            marqueeAdditive,
            marqueeInitialSelection,
        );
    }

/**
 * Starts marquee selection from a gallery pointer event and point.
 * 갤러리 포인터 이벤트와 좌표에서 마퀴 선택을 시작합니다.
 *
 * @param gallery - Scrollable gallery element. 스크롤 가능한 갤러리 요소입니다.
 * @param e - Pointer event that started selection. 선택을 시작한 포인터 이벤트입니다.
 * @param point - Starting point in gallery coordinates. 갤러리 좌표의 시작점입니다.
 */
    function beginMarqueeSelection(gallery: HTMLDivElement, e: PointerEvent, point: { x: number; y: number }) {
        e.preventDefault();
        marqueePointerId = e.pointerId;
        marqueeStart = point;
        marqueeInitialSelection = new Set(selectedIndices);
        marqueeAdditive = e.ctrlKey || e.metaKey;
        marqueeKeepBulkBar = selectedIndices.size > 0;
        if (!marqueeAdditive) selectedIndices = new Set();
        selectionAnchor = null;
        marqueeRect = { left: point.x, top: point.y, width: 0, height: 0 };
        gallery.setPointerCapture(e.pointerId);
    }

    function handleGalleryPointerDown(e: PointerEvent) {
        if (!galleryEl || e.pointerType !== "mouse" || e.button !== 0) return;
        if (isGalleryScrollbarEvent(galleryEl, e)) return;
        if (isInteractiveGalleryTarget(e.target)) return;
        beginMarqueeSelection(galleryEl, e, getGalleryPoint(galleryEl, e));
    }

    function handleGalleryPointerMove(e: PointerEvent) {
        if (!galleryEl || marqueePointerId !== e.pointerId) return;
        e.preventDefault();

        const bounds = galleryEl.getBoundingClientRect();
        const edge = 36;
        if (e.clientY < bounds.top + edge) galleryEl.scrollTop -= 14;
        else if (e.clientY > bounds.bottom - edge) galleryEl.scrollTop += 14;

        const point = getGalleryPoint(galleryEl, e);
        marqueeRect = {
            left: Math.min(marqueeStart.x, point.x),
            top: Math.min(marqueeStart.y, point.y),
            width: Math.abs(point.x - marqueeStart.x),
            height: Math.abs(point.y - marqueeStart.y)
        };
        updateMarqueeSelection();
    }

    function finishMarqueeSelection(e: PointerEvent, cancelled = false) {
        if (!galleryEl || marqueePointerId !== e.pointerId) return;
        if (cancelled) selectedIndices = new Set(marqueeInitialSelection);
        if (galleryEl.hasPointerCapture(e.pointerId)) {
            galleryEl.releasePointerCapture(e.pointerId);
        }
        marqueePointerId = null;
        marqueeRect = null;
        marqueeInitialSelection = new Set();
        marqueeAdditive = false;
        marqueeKeepBulkBar = false;
    }

    onMount(() => {
        window.addEventListener("keydown", handleKeyDown);
        return () => {
            window.removeEventListener("keydown", handleKeyDown);
        };
    });

    function assignNewAssetsToFolder(
        previousLength: number,
        updated: [string, string, string][],
        folderId: string | null
    ) {
        if (!currentChar || !folderId) return;
        const assignments = { ...(currentChar.additionalAssetFolderAssignments ?? {}) };
        for (const asset of updated.slice(previousLength)) assignments[asset[0]] = folderId;
        void updateActiveCharacter({ additionalAssetFolderAssignments: assignments });
    }

    async function handleAddFiles() {
        if (currentChar?.type !== "character") return;
        const files = await selectMultipleFile(SUPPORTED_ASSET_EXTENSIONS);
        if (!files || files.length === 0) return;

        const previousLength = currentChar.additionalAssets?.length ?? 0;
        const updated = await processAssetUploads(files, currentChar.additionalAssets ?? []);
        void updateActiveCharacter({ additionalAssets: updated });
        assignNewAssetsToFolder(previousLength, updated, currentFolderId);
    }

    async function handleDropFiles(e: DragEvent) {
        e.preventDefault();
        e.stopPropagation();
        isDraggingFiles = false;
        if (currentChar?.type !== "character") return;

        const files = e.dataTransfer?.files;
        if (!files || files.length === 0) return;

        const previousLength = currentChar.additionalAssets?.length ?? 0;
        const fileArray = Array.from(files);
        const updated = await processAssetUploads(fileArray, currentChar.additionalAssets ?? []);
        void updateActiveCharacter({ additionalAssets: updated });
        assignNewAssetsToFolder(previousLength, updated, currentFolderId);
    }

    function navigateToFolder(folderId: string | null) {
        currentFolderId = folderId;
        selectedIndices = new Set();
        selectionAnchor = null;
        displayLimit = 48;
    }

    async function createFolder() {
        if (!currentChar) return;
        const name = (await alertInput("Folder name")).trim();
        if (!name) return;
        const duplicate = assetFolders.some(
            (folder) => (folder.parentId ?? null) === currentFolderId && folder.name === name
        );
        if (duplicate) return;
        void updateActiveCharacter({
            additionalAssetFolders: [
                ...(currentChar.additionalAssetFolders ?? []),
                { id: uuidv4(), name, ...(currentFolderId ? { parentId: currentFolderId } : {}) }
            ],
        });
    }

    async function renameFolder(folder: AssetFolder) {
        if (!currentChar) return;
        const name = (await alertInput("Rename folder", undefined, folder.name)).trim();
        if (!name || name === folder.name) return;
        const duplicate = assetFolders.some(
            (candidate) => candidate.id !== folder.id &&
                (candidate.parentId ?? null) === (folder.parentId ?? null) &&
                candidate.name === name
        );
        if (duplicate) return;
        void updateActiveCharacter({
            additionalAssetFolders: assetFolders.map((candidate) =>
                candidate.id === folder.id ? { ...candidate, name } : candidate
            ),
        });
    }

    async function deleteFolder(folder: AssetFolder) {
        if (!currentChar) return;
        const confirmed = await alertConfirm(
            `Delete folder "${folder.name}"? Assets inside it will be moved to the parent folder.`
        );
        if (!confirmed) return;
        const removedIds = collectAssetFolderSubtree(assetFolders, folder.id);
        const assignments = { ...(currentChar.additionalAssetFolderAssignments ?? {}) };
        for (const [assetName, folderId] of Object.entries(assignments)) {
            if (!removedIds.has(folderId)) continue;
            if (folder.parentId) assignments[assetName] = folder.parentId;
            else delete assignments[assetName];
        }
        void updateActiveCharacter({
            additionalAssetFolderAssignments: assignments,
            additionalAssetFolders: assetFolders.filter((candidate) => !removedIds.has(candidate.id)),
        });
        if (currentFolderId && removedIds.has(currentFolderId)) navigateToFolder(folder.parentId ?? null);
    }

    function moveAssetIndicesToFolder(indices: Iterable<number>, folderId: string | null) {
        if (!currentChar?.additionalAssets) return;
        const assignments = { ...(currentChar.additionalAssetFolderAssignments ?? {}) };
        for (const index of indices) {
            const asset = currentChar.additionalAssets.at(index);
            if (!asset) continue;
            if (folderId) assignments[asset[0]] = folderId;
            else delete assignments[asset[0]];
        }
        void updateActiveCharacter({ additionalAssetFolderAssignments: assignments });
        selectedIndices = new Set();
        selectionAnchor = null;
    }

    function moveSelectedToFolder(folderId: string | null) {
        if (selectedIndices.size === 0) return;
        moveAssetIndicesToFolder(selectedIndices, folderId);
    }

    const INTERNAL_ASSET_DRAG_TYPE = "application/x-risu-additional-assets";

    function handleAssetDragStart(e: DragEvent, originalIndex: number) {
        if (!e.dataTransfer) return;
        const indices = selectedIndices.has(originalIndex)
            ? Array.from(selectedIndices)
            : [originalIndex];
        if (!selectedIndices.has(originalIndex)) {
            selectedIndices = new Set(indices);
            selectionAnchor = originalIndex;
        }
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData(INTERNAL_ASSET_DRAG_TYPE, JSON.stringify(indices));
    }

    function handleFolderDragOver(e: DragEvent) {
        const types = e.dataTransfer?.types;
        if (!types?.includes(INTERNAL_ASSET_DRAG_TYPE) && !types?.includes("Files")) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.dataTransfer) {
            e.dataTransfer.dropEffect = types.includes(INTERNAL_ASSET_DRAG_TYPE) ? "move" : "copy";
        }
    }

/**
 * Handles internal asset indices dropped onto a folder.
 * 폴더에 드롭된 내부 자산 인덱스를 처리합니다.
 *
 * @param e - Drop event. 드롭 이벤트입니다.
 * @param encoded - JSON-encoded index payload. JSON으로 인코딩된 인덱스 페이로드입니다.
 * @param folderId - Destination folder id or null. 대상 폴더 ID 또는 null입니다.
 * @returns Whether valid indices were processed. 유효한 인덱스가 처리되었는지 여부입니다.
 */
    function handleEncodedFolderDrop(e: DragEvent, encoded: string, folderId: string | null): boolean {
        const indices = parseDroppedAssetIndices(encoded);
        if (!indices) return false;
        e.preventDefault();
        e.stopPropagation();
        moveAssetIndicesToFolder(indices, folderId);
        return true;
    }

/**
 * Processes files dropped onto a folder and assigns them to that folder.
 * 폴더에 드롭된 파일을 처리하고 해당 폴더에 배정합니다.
 *
 * @param e - Drop event. 드롭 이벤트입니다.
 * @param dataTransfer - Drag data transfer. 드래그 데이터 전송 객체입니다.
 * @param folderId - Destination folder id or null. 대상 폴더 ID 또는 null입니다.
 */
    async function handleDroppedFiles(
        e: DragEvent,
        dataTransfer: DataTransfer,
        folderId: string | null,
    ) {
        const hasFiles = dataTransfer.types.includes("Files") && dataTransfer.files.length > 0;
        if (!hasFiles) return;
        e.preventDefault();
        e.stopPropagation();
        isDraggingFiles = false;
        if (currentChar?.type !== "character") return;
        const previousLength = currentChar.additionalAssets?.length ?? 0;
        const updated = await processAssetUploads(
            Array.from(dataTransfer.files),
            currentChar.additionalAssets ?? []
        );
        void updateActiveCharacter({ additionalAssets: updated });
        assignNewAssetsToFolder(previousLength, updated, folderId);
    }

    async function handleFolderDrop(e: DragEvent, folderId: string | null) {
        const dataTransfer = e.dataTransfer;
        if (!dataTransfer) return;
        const encoded = dataTransfer.getData(INTERNAL_ASSET_DRAG_TYPE);
        if (encoded) {
            handleEncodedFolderDrop(e, encoded, folderId);
            return;
        }
        await handleDroppedFiles(e, dataTransfer, folderId);
    }

    async function handleCopyTag(tag: string, keyIdentifier: string) {
        const success = await copyTextToClipboard(tag);
        if (success) {
            copiedTagKey = keyIdentifier;
            setTimeout(() => {
                if (copiedTagKey === keyIdentifier) copiedTagKey = null;
            }, 1500);
        }
    }

    function togglePromptExclude(assetId: string) {
        if (!currentChar) return;
        const exclude = currentChar.prebuiltAssetExclude ?? [];
        const next = exclude.includes(assetId)
            ? exclude.filter((id) => id !== assetId)
            : [...exclude, assetId];
        void updateActiveCharacter({ prebuiltAssetExclude: next });
    }

/**
 * Removes folder assignment metadata for a deleted asset name.
 * 삭제된 자산 이름의 폴더 배정 메타데이터를 제거합니다.
 *
 * @param assetName - Deleted asset name. 삭제된 자산 이름입니다.
 */
    function removeDeletedAssetAssignment(assetName: string) {
        if (!currentChar?.additionalAssetFolderAssignments?.[assetName]) return;
        const assignments = { ...currentChar.additionalAssetFolderAssignments };
        delete assignments[assetName];
        void updateActiveCharacter({ additionalAssetFolderAssignments: assignments });
    }

/**
 * Adjusts selected indices, anchor, and inspector after deleting one asset.
 * 자산 하나를 삭제한 후 선택 인덱스, 앵커 및 검사기를 조정합니다.
 *
 * @param originalIndex - Deleted asset index. 삭제된 자산 인덱스입니다.
 */
    function adjustSelectionAfterDelete(originalIndex: number) {
        if (inspectingIndex === originalIndex) {
            inspectingIndex = null;
        } else if (inspectingIndex !== null && inspectingIndex > originalIndex) {
            inspectingIndex--;
        }
        const nextSelection = new SvelteSet<number>();
        for (const index of selectedIndices) {
            if (index === originalIndex) continue;
            nextSelection.add(index > originalIndex ? index - 1 : index);
        }
        selectedIndices = nextSelection;
        if (selectionAnchor === originalIndex) {
            selectionAnchor = null;
        } else if (selectionAnchor !== null && selectionAnchor > originalIndex) {
            selectionAnchor--;
        }
    }

    async function handleDeleteSingle(originalIndex: number) {
        const assetName = getAssetNameAt(rawAssets, originalIndex);
        const confirmed = await alertConfirm(
            `${m.deleteAssetConfirm()}\n(${assetName})`
        );
        if (!confirmed) return;

        if (currentChar?.type !== "character" || !currentChar.additionalAssets) return;
        if (activeSelection.chatId) {
            void updateActiveChat({ fmIndex: -1 });
        }

        const updated = [...currentChar.additionalAssets];
        updated.splice(originalIndex, 1);
        void updateActiveCharacter({ additionalAssets: updated });
        if (assetName) removeDeletedAssetAssignment(assetName);
        adjustSelectionAfterDelete(originalIndex);
    }

    function applySelectionMode(originalIndex: number, mode: "select" | "deselect") {
        selectedIndices = applyAssetSelectionMode(selectedIndices, originalIndex, mode);
    }

    function toggleSelect(originalIndex: number, e?: MouseEvent) {
        e?.stopPropagation();
        if (e?.shiftKey && selectionAnchor !== null) {
            const range = selectAssetRange(
                processedAssets.map((asset) => asset.originalIndex),
                selectionAnchor,
                originalIndex
            );
            const next = e.ctrlKey || e.metaKey ? new SvelteSet(selectedIndices) : new SvelteSet<number>();
            for (const index of range) next.add(index);
            selectedIndices = next;
            return;
        }

        applySelectionMode(
            originalIndex,
            selectedIndices.has(originalIndex) ? "deselect" : "select"
        );
        selectionAnchor = originalIndex;
    }

    function handleAssetClick(e: MouseEvent, originalIndex: number) {
        if (getAssetClickMode(e) === "toggle") toggleSelect(originalIndex, e);
        else inspectingIndex = originalIndex;
    }

    function selectAll() {
        selectedIndices = new Set(processedAssets.map((item) => item.originalIndex));
        selectionAnchor = processedAssets[0]?.originalIndex ?? null;
    }

    function deselectAll() {
        selectedIndices = new Set();
        selectionAnchor = null;
    }

    function invertSelection() {
        selectedIndices = invertAssetSelection(
            selectedIndices,
            processedAssets.map((item) => item.originalIndex),
        );
        selectionAnchor = null;
    }

/**
 * Removes folder assignments for all deleted asset names.
 * 삭제된 모든 자산 이름의 폴더 배정을 제거합니다.
 *
 * @param names - Deleted asset names. 삭제된 자산 이름들입니다.
 */
    function removeDeletedNameAssignments(names: string[]) {
        if (!currentChar?.additionalAssetFolderAssignments) return;
        const assignments = { ...currentChar.additionalAssetFolderAssignments };
        for (const name of names) delete assignments[name];
        void updateActiveCharacter({ additionalAssetFolderAssignments: assignments });
    }

    async function handleBatchDelete() {
        const assets = currentChar?.additionalAssets;
        if (selectedIndices.size === 0 || !assets) return;
        const confirmed = await alertConfirm(
            `${m.deleteAssetConfirm()} (${selectedIndices.size})`
        );
        if (!confirmed) return;

        if (activeSelection.chatId) {
            void updateActiveChat({ fmIndex: -1 });
        }

        const deletedNames = collectSelectedAssetValues(assets, selectedIndices, 0);
        const updated = assets.filter((_, idx) => !selectedIndices.has(idx));
        void updateActiveCharacter({ additionalAssets: updated });
        removeDeletedNameAssignments(deletedNames);
        selectedIndices = new Set();
        selectionAnchor = null;
        inspectingIndex = null;
    }

    function handleBatchExcludeToggle() {
        const assets = currentChar?.additionalAssets;
        if (!currentChar || selectedIndices.size === 0 || !assets) return;
        const exclude = currentChar.prebuiltAssetExclude ?? [];
        const selectedAssetIds = collectSelectedAssetValues(assets, selectedIndices, 1);
        const allExcluded = selectedAssetIds.every((id) => exclude.includes(id));
        const next = allExcluded
            ? exclude.filter((id) => !selectedAssetIds.includes(id))
            : Array.from(new SvelteSet([...exclude, ...selectedAssetIds]));
        void updateActiveCharacter({ prebuiltAssetExclude: next });
    }

    async function handleBatchCopyTags() {
        const assets = currentChar?.additionalAssets;
        if (!assets || selectedIndices.size === 0) return;
        const tags = Array.from(selectedIndices)
            .map((idx) => {
                const asset = assets.at(idx);
                if (!asset) return "";
                return getDefaultMacroTag(getAssetTupleExtension(asset), asset[0]);
            })
            .filter(Boolean)
            .join("\n");

        await handleCopyTag(tags, "batch-tags");
    }

    function openBatchRename() {
        batchRenameScope = selectedIndices.size > 0 ? "selected" : "filtered";
        batchRenameOpen = true;
    }

    async function handleApplyBatchRename() {
        if (
            !currentChar?.additionalAssets ||
            batchRenamePreview.error ||
            batchRenamePreview.conflictCount > 0 ||
            batchRenamePreview.changedCount === 0
        ) return;

        const confirmed = await alertConfirm(
            `Rename ${batchRenamePreview.changedCount} asset${batchRenamePreview.changedCount === 1 ? "" : "s"}?`
        );
        if (!confirmed) return;

        void updateActiveCharacter({
            additionalAssetFolderAssignments: remapAssetFolderAssignments(
                currentChar.additionalAssetFolderAssignments,
                batchRenamePreview.items
                    .filter((item) => item.changed)
                    .map((item) => ({ oldName: item.oldName, newName: item.newName }))
            ),
            additionalAssets: applyBatchRenamePreview(
                currentChar.additionalAssets,
                batchRenamePreview
            ),
        });
        batchRenameOpen = false;
    }

    function handleInlineRename(originalIndex: number, value: string) {
        if (!currentChar?.additionalAssets?.[originalIndex]) return;
        const trimmed = value.trim();
        if (!trimmed) return;
        const collision = currentChar.additionalAssets.some(
            (asset, index) => index !== originalIndex && asset[0] === trimmed
        );
        if (collision) return;
        const oldName = currentChar.additionalAssets[originalIndex][0];
        const renamedAssets = renameAssetAt(currentChar.additionalAssets, originalIndex, trimmed);
        void updateActiveCharacter({
            additionalAssetFolderAssignments: remapAssetFolderAssignments(
                currentChar.additionalAssetFolderAssignments,
                [{ oldName, newName: trimmed }]
            ),
            additionalAssets: renamedAssets,
        });
    }

    function handleRenameSave() {
        if (!inspectingAsset || !currentChar?.additionalAssets) return;
        const trimmed = renameInput.trim();
        if (!trimmed) return;

        const collision = currentChar.additionalAssets.some(
            (a, idx) => idx !== inspectingAsset.originalIndex && a[0] === trimmed
        );
        if (collision) return;

        const renameIndex = inspectingAsset.originalIndex;
        const oldName = currentChar.additionalAssets[renameIndex][0];
        const renamedAssets = renameAssetAt(currentChar.additionalAssets, renameIndex, trimmed);
        void updateActiveCharacter({
            additionalAssetFolderAssignments: remapAssetFolderAssignments(
                currentChar.additionalAssetFolderAssignments,
                [{ oldName, newName: trimmed }]
            ),
            additionalAssets: renamedAssets,
        });
        isEditingName = false;
    }

    function navigateInspector(direction: -1 | 1) {
        if (inspectingIndex === null || processedAssets.length === 0) return;
        const currentPos = processedAssets.findIndex((a) => a.originalIndex === inspectingIndex);
        if (currentPos === -1) return;
        const nextPos = (currentPos + direction + processedAssets.length) % processedAssets.length;
        inspectingIndex = processedAssets[nextPos].originalIndex;
    }
</script>

<!-- Backdrop Modal Overlay -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
    class="fixed inset-0 z-[920] flex items-center justify-center bg-black/75 backdrop-blur-md p-2 sm:p-4 md:p-6 animate-in fade-in duration-200 select-none"
    onclick={closeAssetManagerModal}
>
    <!-- Modal Dialog Window -->
    <div
        class="relative flex flex-col w-full max-w-7xl h-[92vh] max-h-[920px] bg-darkbg border border-darkborderc rounded-2xl shadow-2xl overflow-hidden text-textcolor"
        onclick={(e) => e.stopPropagation()}
        ondragover={(e) => {
            if (!e.dataTransfer?.types.includes("Files")) return;
            e.preventDefault();
            e.stopPropagation();
            isDraggingFiles = true;
        }}
        ondragleave={(e) => {
            if (!e.dataTransfer?.types.includes("Files")) return;
            e.preventDefault();
            e.stopPropagation();
            isDraggingFiles = false;
        }}
        ondrop={handleDropFiles}
    >
        <!-- Drag & Drop Full Window Overlay Feedback -->
        {#if isDraggingFiles}
            <div class="absolute inset-0 z-50 flex flex-col items-center justify-center bg-black/85 backdrop-blur-sm border-2 border-dashed border-blue-400 rounded-2xl text-blue-400 gap-4 pointer-events-none animate-in fade-in duration-150">
                <UploadCloudIcon size={64} class="animate-bounce" />
                <span class="text-xl font-bold">{m.dropFilesToUpload()}</span>
            </div>
        {/if}

        <AssetManagerModalHeader
            {rawAssets}
            {currentChar}
            bind:viewMode
            bind:gridSize
            bind:searchQuery
            bind:selectedCategory
            bind:sortOption
            {categoryCounts}
            {assetFolders}
            {currentFolderId}
            {selectedIndices}
            {marqueePointerId}
            {marqueeKeepBulkBar}
            bind:batchRenameOpen
            bind:batchRenamePattern
            bind:batchRenameReplacement
            bind:batchRenameFlags
            bind:batchRenameStartAt
            bind:batchRenameScope
            {batchRenamePreview}
            processedAssetCount={processedAssets.length}
            closeModal={closeAssetManagerModal}
            {createFolder}
            {openBatchRename}
            {handleAddFiles}
            {selectAll}
            {deselectAll}
            {invertSelection}
            {moveSelectedToFolder}
            {handleBatchCopyTags}
            {handleBatchExcludeToggle}
            {handleBatchDelete}
            {handleApplyBatchRename}
        />

        <AssetManagerModalGallery
            {rawAssets}
            bind:galleryEl
            {marqueeRect}
            {displayedAssets}
            prebuiltAssetExclude={currentPrebuiltExclude}
            processedAssetCount={processedAssets.length}
            {visibleFolders}
            {folderBreadcrumbs}
            {selectedIndices}
            {selectAll}
            assetSrcMap={previewController.assetSrcMap}
            {viewMode}
            {gridSize}
            bind:displayLimit
            bind:inspectingIndex
            {copiedTagKey}
            {observeAssetPreview}
            {handleGalleryScroll}
            {handleGalleryPointerDown}
            {handleGalleryPointerMove}
            {finishMarqueeSelection}
            {navigateToFolder}
            {handleFolderDragOver}
            {handleFolderDrop}
            {renameFolder}
            {deleteFolder}
            {handleAssetClick}
            {handleAssetDragStart}
            {toggleSelect}
            {handleCopyTag}
            {handleDeleteSingle}
            {togglePromptExclude}
            {handleAddFiles}
            {handleInlineRename}
        />
    </div>
</div>

<!-- Immersive High-Res Lightbox Preview Overlay -->
{#if inspectingAsset}
    <AssetManagerModalLightbox
        {inspectingAsset}
        {inspectingSrcUrl}
        {processedAssets}
        bind:isEditingName
        bind:renameInput
        {copiedTagKey}
        {navigateInspector}
        {handleRenameSave}
        closeLightbox={() => { inspectingIndex = null; }}
        {togglePromptExclude}
        {handleDeleteSingle}
        {handleCopyTag}
    />
{/if}
