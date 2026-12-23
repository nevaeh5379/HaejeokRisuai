<script lang="ts">
    import {
        PlusIcon,
        TrashIcon,
        CopyIcon,
        CheckIcon,
        ImageIcon,
        ImageOffIcon,
        SearchIcon,
        MusicIcon,
        VideoIcon,
        FileTextIcon,
        UploadCloudIcon,
        CheckSquareIcon,
        SquareIcon,
        EyeIcon,
        ChevronRightIcon,
        Edit3Icon,
        FolderIcon,
        HomeIcon,
    } from "@lucide/svelte";
    import * as m from "src/paraglide/messages";
    import { getDefaultMacroTag } from "src/ts/media/assetUtils";
    import type { AssetFolder, AssetTuple } from "src/ts/media/assetManagerUtils";
    import {
        getAssetNameAt,
        type AssetManagerProcessedAsset,
        type AssetManagerMarqueeRect,
        type AssetManagerPreviewTarget,
    } from "./AssetManagerModalUtils";

    interface PreviewAction {
        update(nextTarget: AssetManagerPreviewTarget): void;
        destroy(): void;
    }

    interface Props {
        rawAssets: AssetTuple[];
        galleryEl: HTMLDivElement | null;
        marqueeRect: AssetManagerMarqueeRect | null;
        displayedAssets: AssetManagerProcessedAsset[];
        prebuiltAssetExclude: string[];
        processedAssetCount: number;
        visibleFolders: AssetFolder[];
        folderBreadcrumbs: AssetFolder[];
        selectedIndices: ReadonlySet<number>;
        selectAll: () => void;
        assetSrcMap: Record<string, string>;
        viewMode: "grid" | "list";
        gridSize: "sm" | "md" | "lg";
        displayLimit: number;
        inspectingIndex: number | null;
        copiedTagKey: string | null;
        observeAssetPreview: (node: HTMLElement, target: AssetManagerPreviewTarget) => PreviewAction;
        handleGalleryScroll: (e: UIEvent) => void;
        handleGalleryPointerDown: (e: PointerEvent) => void;
        handleGalleryPointerMove: (e: PointerEvent) => void;
        finishMarqueeSelection: (e: PointerEvent, cancelled?: boolean) => void;
        navigateToFolder: (folderId: string | null) => void;
        handleFolderDragOver: (e: DragEvent) => void;
        handleFolderDrop: (e: DragEvent, folderId: string | null) => void | Promise<void>;
        renameFolder: (folder: AssetFolder) => void | Promise<void>;
        deleteFolder: (folder: AssetFolder) => void | Promise<void>;
        handleAssetClick: (e: MouseEvent, originalIndex: number) => void;
        handleAssetDragStart: (e: DragEvent, originalIndex: number) => void;
        toggleSelect: (originalIndex: number, e?: MouseEvent) => void;
        handleCopyTag: (tag: string, keyIdentifier: string) => void | Promise<void>;
        handleDeleteSingle: (originalIndex: number) => void | Promise<void>;
        togglePromptExclude: (assetId: string) => void;
        handleAddFiles: () => void | Promise<void>;
        handleInlineRename: (originalIndex: number, value: string) => void;
    }

    let {
        rawAssets,
        galleryEl = $bindable(),
        marqueeRect,
        displayedAssets,
        prebuiltAssetExclude,
        processedAssetCount,
        visibleFolders,
        folderBreadcrumbs,
        selectedIndices,
        selectAll,
        assetSrcMap,
        viewMode,
        gridSize,
        displayLimit = $bindable(),
        inspectingIndex = $bindable(),
        copiedTagKey,
        observeAssetPreview,
        handleGalleryScroll,
        handleGalleryPointerDown,
        handleGalleryPointerMove,
        finishMarqueeSelection,
        navigateToFolder,
        handleFolderDragOver,
        handleFolderDrop,
        renameFolder,
        deleteFolder,
        handleAssetClick,
        handleAssetDragStart,
        toggleSelect,
        handleCopyTag,
        handleDeleteSingle,
        togglePromptExclude,
        handleAddFiles,
        handleInlineRename,
    }: Props = $props();

    const gridColumnsClass = $derived.by(() => {
        if (gridSize === "sm") {
            return "grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 xl:grid-cols-10";
        }
        if (gridSize === "lg") {
            return "grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5";
        }
        return "grid-cols-2 sm:grid-cols-3 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7";
    });
</script>

        <!-- Workspace Gallery (Full Width Clean Layout) -->
        <div
            bind:this={galleryEl}
            role="region"
            class="relative flex-1 overflow-y-auto p-5 scrollbar-thin"
            onscroll={handleGalleryScroll}
            onpointerdown={handleGalleryPointerDown}
            onpointermove={handleGalleryPointerMove}
            onpointerup={(e) => finishMarqueeSelection(e)}
            onpointercancel={(e) => finishMarqueeSelection(e, true)}
        >
            {#if marqueeRect}
                <div
                    class="absolute z-40 pointer-events-none border border-selected bg-selected/15 shadow-sm"
                    style="left: {marqueeRect.left}px; top: {marqueeRect.top}px; width: {marqueeRect.width}px; height: {marqueeRect.height}px;"
                ></div>
            {/if}

            <div class="mb-4 flex flex-wrap items-center gap-1.5 text-xs text-textcolor2">
                <button
                    type="button"
                    class="flex items-center gap-1 rounded-md px-2 py-1 hover:bg-textcolor/10 hover:text-textcolor cursor-pointer"
                    onclick={() => navigateToFolder(null)}
                    ondragover={handleFolderDragOver}
                    ondrop={(e) => handleFolderDrop(e, null)}
                >
                    <HomeIcon size={13} />
                    <span>Assets</span>
                </button>
                {#each folderBreadcrumbs as folder (folder.id)}
                    <ChevronRightIcon size={12} class="opacity-50" />
                    <button
                        type="button"
                        class="rounded-md px-2 py-1 hover:bg-textcolor/10 hover:text-textcolor cursor-pointer"
                        onclick={() => navigateToFolder(folder.id)}
                        ondragover={handleFolderDragOver}
                        ondrop={(e) => handleFolderDrop(e, folder.id)}
                    >{folder.name}</button>
                {/each}
            </div>

            {#if visibleFolders.length > 0}
                <div class="mb-5 grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                    {#each visibleFolders as folder (folder.id)}
                        <div
                            data-folder-id={folder.id}
                            role="group"
                            class="group relative flex items-center gap-2 rounded-xl border border-darkborderc bg-bgcolor/70 p-2.5 hover:border-selected/70 hover:bg-bgcolor transition-colors"
                            ondragover={handleFolderDragOver}
                            ondrop={(e) => handleFolderDrop(e, folder.id)}
                        >
                            <button
                                type="button"
                                class="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
                                onclick={() => navigateToFolder(folder.id)}
                            >
                                <FolderIcon size={22} class="shrink-0 text-selected" />
                                <span class="truncate text-xs font-semibold text-textcolor" title={folder.name}>{folder.name}</span>
                            </button>
                            <div class="flex shrink-0 gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                                <button
                                    type="button"
                                    class="rounded p-1 text-textcolor2 hover:bg-textcolor/10 hover:text-textcolor cursor-pointer"
                                    title="Rename folder"
                                    onclick={() => renameFolder(folder)}
                                ><Edit3Icon size={12} /></button>
                                <button
                                    type="button"
                                    class="rounded p-1 text-textcolor2 hover:bg-red-500/15 hover:text-red-400 cursor-pointer"
                                    title="Delete folder"
                                    onclick={() => deleteFolder(folder)}
                                ><TrashIcon size={12} /></button>
                            </div>
                        </div>
                    {/each}
                </div>
            {/if}

            {#if rawAssets.length === 0 && visibleFolders.length === 0}
                <!-- Empty State -->
                <div class="flex flex-col items-center justify-center h-full min-h-[300px] text-center text-textcolor2 gap-4">
                    <div class="p-6 rounded-2xl bg-bgcolor/50 border border-darkborderc">
                        <UploadCloudIcon size={48} class="opacity-50 text-selected" />
                    </div>
                    <div class="flex flex-col gap-1 max-w-sm">
                        <span class="text-base font-semibold text-textcolor">{m.noAssetsFound()}</span>
                        <span class="text-xs text-textcolor2">{m.dropFilesToUpload()}</span>
                    </div>
                    <button
                        type="button"
                        class="px-4 py-2 rounded-xl bg-selected hover:bg-selected/90 text-white font-medium text-xs transition-all shadow cursor-pointer flex items-center gap-2"
                        onclick={handleAddFiles}
                    >
                        <PlusIcon size={16} />
                        <span>{m.addAsset()}</span>
                    </button>
                </div>
            {:else if processedAssetCount === 0 && visibleFolders.length === 0}
                <div class="flex flex-col items-center justify-center h-full min-h-[300px] text-center text-textcolor2 gap-2">
                    <SearchIcon size={36} class="opacity-40" />
                    <span class="text-sm font-medium">{m.noAssetsFound()}</span>
                </div>
            {:else if viewMode === "grid"}
                <!-- Full-Width Responsive Grid View -->
                <div class="grid gap-3 sm:gap-4 {gridColumnsClass}">
                    {#each displayedAssets as { originalIndex, name, assetId, ext, category } (originalIndex)}
                        {@const srcUrl = assetSrcMap[assetId]}
                        {@const isExcluded = prebuiltAssetExclude.includes(assetId)}
                        {@const isSelected = selectedIndices.has(originalIndex)}

                        <div
                            data-asset-index={originalIndex}
                            role="button"
                            tabindex="0"
                            draggable="true"
                            class="group relative flex flex-col rounded-xl bg-bgcolor/80 border transition-all duration-150 overflow-hidden cursor-pointer {isSelected ? 'border-selected ring-2 ring-selected/40 shadow-lg' : 'border-darkborderc hover:border-selected/80 hover:shadow-md'}"
                            onclick={(e) => handleAssetClick(e, originalIndex)}
                            onkeydown={(e) => {
                                if (e.key !== "Enter" && e.key !== " ") return;
                                e.preventDefault();
                                handleAssetClick(
                                    new MouseEvent("click", {
                                        ctrlKey: e.ctrlKey,
                                        metaKey: e.metaKey,
                                        shiftKey: e.shiftKey,
                                    }),
                                    originalIndex,
                                );
                            }}
                            ondragstart={(e) => handleAssetDragStart(e, originalIndex)}
                        >
                            <!-- Card Thumbnail Container -->
                            <div
                                class="relative w-full aspect-square bg-black/40 flex items-center justify-center overflow-hidden"
                                use:observeAssetPreview={{ assetId, category }}
                            >
                                {#if category === "image" && srcUrl}
                                    <img src={srcUrl} alt={name} class="w-full h-full object-cover transition-transform duration-200 group-hover:scale-105" loading="lazy" />
                                {:else if category === "image"}
                                    <div class="flex items-center justify-center w-full h-full text-textcolor2/40 animate-pulse">
                                        <ImageIcon size={32} />
                                    </div>
                                {:else if category === "audio"}
                                    <div class="flex flex-col items-center justify-center gap-1 text-purple-400 p-2">
                                        <MusicIcon size={32} />
                                    </div>
                                {:else if category === "video"}
                                    <div class="flex flex-col items-center justify-center gap-1 text-blue-400">
                                        <VideoIcon size={32} />
                                    </div>
                                {:else}
                                    <div class="flex flex-col items-center justify-center gap-1 text-yellow-400">
                                        <FileTextIcon size={32} />
                                    </div>
                                {/if}

                                <!-- Top Extension Badge -->
                                <span class="absolute top-2 right-2 px-1.5 py-0.5 text-[9px] uppercase font-bold bg-black/80 backdrop-blur-sm text-white rounded-md border border-white/10 pointer-events-none">
                                    {ext}
                                </span>

                                <!-- Selection Checkbox -->
                                <button
                                    type="button"
                                    class="absolute top-2 left-2 p-1 rounded-md bg-black/70 text-white backdrop-blur-sm transition-opacity cursor-pointer {isSelected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}"
                                    onclick={(e) => toggleSelect(originalIndex, e)}
                                >
                                    {#if isSelected}
                                        <CheckSquareIcon size={16} class="text-selected" />
                                    {:else}
                                        <SquareIcon size={16} />
                                    {/if}
                                </button>

                                <!-- Excluded Badge -->
                                {#if isExcluded}
                                    <div class="absolute bottom-2 left-2 px-1.5 py-0.5 rounded text-[10px] bg-red-950/80 text-red-300 border border-red-500/30 flex items-center gap-1 pointer-events-none">
                                        <ImageOffIcon size={10} />
                                    </div>
                                {/if}

                                <!-- Hover Action Bar Overlay -->
                                <div class="absolute inset-x-0 bottom-0 p-1.5 bg-gradient-to-t from-black/90 via-black/60 to-transparent flex items-center justify-end gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                                    <!-- Copy tag -->
                                    <button
                                        type="button"
                                        class="p-1 rounded-md bg-white/15 hover:bg-white/30 text-white transition-colors cursor-pointer"
                                        title={m.copyTag()}
                                        onclick={(e) => {
                                            e.stopPropagation();
                                            void handleCopyTag(getDefaultMacroTag(ext, name), `card-${originalIndex}`);
                                        }}
                                    >
                                        {#if copiedTagKey === `card-${originalIndex}`}
                                            <CheckIcon size={13} class="text-green-400" />
                                        {:else}
                                            <CopyIcon size={13} />
                                        {/if}
                                    </button>

                                    <!-- Toggle Exclude -->
                                    <button
                                        type="button"
                                        class="p-1 rounded-md bg-white/15 hover:bg-white/30 text-white transition-colors cursor-pointer {isExcluded ? 'text-red-400' : 'text-blue-300'}"
                                        title={isExcluded ? m.promptExcluded() : m.promptIncluded()}
                                        onclick={(e) => {
                                            e.stopPropagation();
                                            togglePromptExclude(assetId);
                                        }}
                                    >
                                        {#if isExcluded}
                                            <ImageOffIcon size={13} />
                                        {:else}
                                            <ImageIcon size={13} />
                                        {/if}
                                    </button>

                                    <!-- Delete -->
                                    <button
                                        type="button"
                                        class="p-1 rounded-md bg-white/15 hover:bg-red-500 text-white transition-colors cursor-pointer"
                                        title={m.delete()}
                                        onclick={(e) => {
                                            e.stopPropagation();
                                            void handleDeleteSingle(originalIndex);
                                        }}
                                    >
                                        <TrashIcon size={13} />
                                    </button>
                                </div>
                            </div>

                            <!-- Card Footer: Name & Tag Info -->
                            <div class="p-2 flex flex-col gap-0.5 bg-darkbg border-t border-darkborderc/50">
                                <span class="text-xs font-semibold text-textcolor truncate" title={name}>
                                    {name}
                                </span>
                            </div>
                        </div>
                    {/each}
                </div>
            {:else}
                <!-- List / Table View -->
                <div class="w-full border border-darkborderc rounded-xl overflow-hidden bg-darkbg">
                    <table class="w-full text-left text-xs border-collapse">
                        <thead>
                            <tr class="border-b border-darkborderc bg-bgcolor/50 text-textcolor2 font-medium">
                                <th class="py-2.5 px-3 w-8 text-center">
                                    <button
                                        type="button"
                                        class="cursor-pointer"
                                        onclick={selectAll}
                                    >
                                        <SquareIcon size={14} />
                                    </button>
                                </th>
                                <th class="py-2.5 px-3 w-16">{m.viewScreen()}</th>
                                <th class="py-2.5 px-3">{m.assetKey()}</th>
                                <th class="py-2.5 px-3 w-32">{m.macroFormats()}</th>
                                <th class="py-2.5 px-3 w-28 text-center">{m.promptInclusion()}</th>
                                <th class="py-2.5 px-3 w-28 text-right">{m.editDisplay()}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {#each displayedAssets as { originalIndex, name, assetId, ext, category } (originalIndex)}
                                {@const srcUrl = assetSrcMap[assetId]}
                                {@const isExcluded = prebuiltAssetExclude.includes(assetId)}
                                {@const isSelected = selectedIndices.has(originalIndex)}

                                <tr
                                    data-asset-index={originalIndex}
                                    draggable="true"
                                    class="border-b border-darkborderc/60 hover:bg-bgcolor/40 transition-colors {isSelected ? 'bg-selected/10' : ''}"
                                    ondragstart={(e) => handleAssetDragStart(e, originalIndex)}
                                >
                                    <!-- Checkbox -->
                                    <td class="py-2 px-3 text-center">
                                        <button
                                            type="button"
                                            class="cursor-pointer text-textcolor2 hover:text-textcolor"
                                            onclick={(e) => toggleSelect(originalIndex, e)}
                                        >
                                            {#if isSelected}
                                                <CheckSquareIcon size={15} class="text-selected" />
                                            {:else}
                                                <SquareIcon size={15} />
                                            {/if}
                                        </button>
                                    </td>

                                    <!-- Thumbnail (click to open Lightbox) -->
                                    <td class="py-2 px-3">
                                        <button
                                            type="button"
                                            class="w-12 h-12 rounded bg-black/40 border border-darkborderc flex items-center justify-center overflow-hidden cursor-pointer"
                                            onclick={() => { inspectingIndex = originalIndex; }}
                                            use:observeAssetPreview={{ assetId, category }}
                                        >
                                            {#if category === "image" && srcUrl}
                                                <img src={srcUrl} alt={name} class="w-full h-full object-cover" />
                                            {:else if category === "image"}
                                                <div class="flex items-center justify-center w-full h-full text-textcolor2/40 animate-pulse">
                                                    <ImageIcon size={18} />
                                                </div>
                                            {:else if category === "audio"}
                                                <MusicIcon size={18} class="text-purple-400" />
                                            {:else if category === "video"}
                                                <VideoIcon size={18} class="text-blue-400" />
                                            {:else}
                                                <FileTextIcon size={18} class="text-yellow-400" />
                                            {/if}
                                        </button>
                                    </td>

                                    <!-- Asset Key (Name & Extension) -->
                                    <td class="py-2 px-3 font-medium">
                                        <div class="flex items-center gap-2">
                                            <input
                                                type="text"
                                                value={getAssetNameAt(rawAssets, originalIndex)}
                                                onchange={(e) => {
                                                    handleInlineRename(originalIndex, e.currentTarget.value);
                                                    e.currentTarget.value = getAssetNameAt(rawAssets, originalIndex);
                                                }}
                                                class="bg-transparent text-textcolor font-medium hover:bg-bgcolor focus:bg-bgcolor rounded px-1.5 py-0.5 border border-transparent focus:border-selected text-xs transition-colors max-w-sm truncate"
                                            />
                                            <span class="px-1.5 py-0.5 text-[10px] font-mono uppercase bg-textcolor/10 text-textcolor2 rounded">
                                                {ext}
                                            </span>
                                        </div>
                                    </td>

                                    <!-- Quick Macro Copy -->
                                    <td class="py-2 px-3">
                                        <button
                                            type="button"
                                            class="px-2 py-1 rounded bg-darkbg border border-darkborderc hover:border-selected text-textcolor2 hover:text-textcolor font-mono text-[11px] flex items-center gap-1.5 cursor-pointer transition-colors"
                                            onclick={() => { void handleCopyTag(getDefaultMacroTag(ext, name), `list-${originalIndex}`); }}
                                        >
                                            {#if copiedTagKey === `list-${originalIndex}`}
                                                <CheckIcon size={12} class="text-green-400" />
                                                <span class="text-green-400">{m.copied()}</span>
                                            {:else}
                                                <CopyIcon size={12} />
                                                <span class="truncate max-w-[130px]">{getDefaultMacroTag(ext, name)}</span>
                                            {/if}
                                        </button>
                                    </td>

                                    <!-- Prompt Inclusion Toggle -->
                                    <td class="py-2 px-3 text-center">
                                        <button
                                            type="button"
                                            class="p-1 rounded text-xs transition-colors cursor-pointer {isExcluded ? 'text-textcolor2/50 hover:text-textcolor2' : 'text-blue-400 hover:text-blue-300'}"
                                            title={isExcluded ? m.promptExcluded() : m.promptIncluded()}
                                            onclick={() => togglePromptExclude(assetId)}
                                        >
                                            {#if isExcluded}
                                                <ImageOffIcon size={16} />
                                            {:else}
                                                <ImageIcon size={16} />
                                            {/if}
                                        </button>
                                    </td>

                                    <!-- Action Buttons -->
                                    <td class="py-2 px-3 text-right">
                                        <div class="flex items-center justify-end gap-1.5">
                                            <button
                                                type="button"
                                                class="p-1.5 rounded hover:bg-textcolor/10 text-textcolor2 hover:text-textcolor transition-colors cursor-pointer"
                                                title={m.viewScreen()}
                                                onclick={() => { inspectingIndex = originalIndex; }}
                                            >
                                                <EyeIcon size={15} />
                                            </button>
                                            <button
                                                type="button"
                                                class="p-1.5 rounded hover:bg-red-500/20 text-textcolor2 hover:text-red-400 transition-colors cursor-pointer"
                                                title={m.delete()}
                                                onclick={() => { void handleDeleteSingle(originalIndex); }}
                                            >
                                                <TrashIcon size={15} />
                                            </button>
                                        </div>
                                    </td>
                                </tr>
                            {/each}
                        </tbody>
                    </table>
                </div>
            {/if}

            <!-- Progressive Load Indicator when more assets are available -->
            {#if displayLimit < processedAssetCount}
                <div class="flex justify-center items-center py-4 text-xs text-textcolor2">
                    <button
                        type="button"
                        class="px-4 py-1.5 rounded-lg bg-darkbg border border-darkborderc hover:bg-bgcolor text-textcolor transition-colors cursor-pointer"
                        onclick={() => { displayLimit = Math.min(displayLimit + 48, processedAssetCount); }}
                    >
                        Load More ({displayedAssets.length} / {processedAssetCount})
                    </button>
                </div>
            {/if}
        </div>
