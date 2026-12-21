<script lang="ts">
    import type { Component } from "svelte";
    import {
        XIcon,
        PlusIcon,
        TrashIcon,
        CopyIcon,
        ImageIcon,
        ImageOffIcon,
        SearchIcon,
        MusicIcon,
        VideoIcon,
        FileTextIcon,
        LayoutGridIcon,
        ListIcon,
        ArrowUpDownIcon,
        FolderPlusIcon,
        LayersIcon,
        Edit3Icon,
    } from "@lucide/svelte";
    import * as m from "src/paraglide/messages";
    import type { AssetCategory } from "src/ts/media/assetUtils";
    import type { AssetFolder, AssetTuple, BatchRenamePreview } from "src/ts/media/assetManagerUtils";
    import {
        getFolderPathLabel,
        type AssetManagerCategoryCounts,
        type AssetManagerSortOption,
    } from "./AssetManagerModalUtils";

    interface CategoryFilterItem {
        id: AssetCategory;
        label: string;
        count: number;
        icon: Component<{ size?: number | string; class?: string }>;
    }

    interface Props {
        rawAssets: AssetTuple[];
        currentChar: { name: string } | null | undefined;
        viewMode: "grid" | "list";
        gridSize: "sm" | "md" | "lg";
        searchQuery: string;
        selectedCategory: AssetCategory;
        sortOption: AssetManagerSortOption;
        categoryCounts: AssetManagerCategoryCounts;
        assetFolders: AssetFolder[];
        currentFolderId: string | null;
        selectedIndices: ReadonlySet<number>;
        marqueePointerId: number | null;
        marqueeKeepBulkBar: boolean;
        batchRenameOpen: boolean;
        batchRenamePattern: string;
        batchRenameReplacement: string;
        batchRenameFlags: string;
        batchRenameStartAt: number;
        batchRenameScope: "selected" | "filtered";
        batchRenamePreview: BatchRenamePreview;
        processedAssetCount: number;
        closeModal: () => void;
        createFolder: () => void | Promise<void>;
        openBatchRename: () => void;
        handleAddFiles: () => void | Promise<void>;
        selectAll: () => void;
        deselectAll: () => void;
        invertSelection: () => void;
        moveSelectedToFolder: (folderId: string | null) => void;
        handleBatchCopyTags: () => void | Promise<void>;
        handleBatchExcludeToggle: () => void;
        handleBatchDelete: () => void | Promise<void>;
        handleApplyBatchRename: () => void | Promise<void>;
    }

    let {
        rawAssets,
        currentChar,
        viewMode = $bindable(),
        gridSize = $bindable(),
        searchQuery = $bindable(),
        selectedCategory = $bindable(),
        sortOption = $bindable(),
        categoryCounts,
        assetFolders,
        currentFolderId,
        selectedIndices,
        marqueePointerId,
        marqueeKeepBulkBar,
        batchRenameOpen = $bindable(),
        batchRenamePattern = $bindable(),
        batchRenameReplacement = $bindable(),
        batchRenameFlags = $bindable(),
        batchRenameStartAt = $bindable(),
        batchRenameScope = $bindable(),
        batchRenamePreview,
        processedAssetCount,
        closeModal,
        createFolder,
        openBatchRename,
        handleAddFiles,
        selectAll,
        deselectAll,
        invertSelection,
        moveSelectedToFolder,
        handleBatchCopyTags,
        handleBatchExcludeToggle,
        handleBatchDelete,
        handleApplyBatchRename,
    }: Props = $props();

    const categoryFilters = $derived.by((): CategoryFilterItem[] => [
        { id: "all", label: m.filterAll(), count: categoryCounts.all, icon: LayersIcon },
        { id: "image", label: m.filterImages(), count: categoryCounts.image, icon: ImageIcon },
        { id: "audio", label: m.filterAudio(), count: categoryCounts.audio, icon: MusicIcon },
        { id: "video", label: m.filterVideo(), count: categoryCounts.video, icon: VideoIcon },
        { id: "font", label: m.filterFonts(), count: categoryCounts.font + categoryCounts.other, icon: FileTextIcon },
    ]);

    /**
     * Returns the preview row text color class for a batch rename item.
     * 일괄 이름 변경 항목의 미리보기 행 텍스트 색상 클래스를 반환합니다.
     *
     * @param error - Item error message, if any. 항목 오류 메시지입니다.
     * @param changed - Whether the item name changed. 항목 이름 변경 여부입니다.
     * @returns Tailwind text color class. Tailwind 텍스트 색상 클래스입니다.
     */
    function getRenamePreviewItemClass(error: string | undefined, changed: boolean): string {
        if (error) return "text-red-400";
        if (changed) return "text-textcolor";
        return "text-textcolor2/50";
    }
</script>

        <!-- Top Header Bar -->
        <header class="flex items-center justify-between px-5 py-3.5 border-b border-darkborderc bg-bgcolor/40 shrink-0">
            <div class="flex items-center gap-3">
                <div class="p-2 rounded-xl bg-selected/20 text-selected border border-selected/30">
                    <LayersIcon size={20} />
                </div>
                <div class="flex flex-col">
                    <div class="flex items-center gap-2">
                        <h2 class="text-base sm:text-lg font-bold text-textcolor">
                            {m.assetManager()}
                        </h2>
                        <span class="text-xs px-2.5 py-0.5 rounded-full bg-selected/20 text-selected border border-selected/30 font-medium">
                            {rawAssets.length}
                        </span>
                    </div>
                    {#if currentChar}
                        <span class="text-xs text-textcolor2">
                            {currentChar.name || "Unnamed Character"}
                        </span>
                    {/if}
                </div>
            </div>

            <div class="flex items-center gap-2">
                <!-- View Mode Switcher -->
                <div class="flex items-center bg-darkbg border border-darkborderc rounded-lg p-0.5">
                    <button
                        type="button"
                        class="p-1.5 rounded-md transition-colors cursor-pointer {viewMode === 'grid' ? 'bg-selected text-white shadow-sm' : 'text-textcolor2 hover:text-textcolor'}"
                        title={m.viewGrid()}
                        onclick={() => { viewMode = "grid"; }}
                    >
                        <LayoutGridIcon size={16} />
                    </button>
                    <button
                        type="button"
                        class="p-1.5 rounded-md transition-colors cursor-pointer {viewMode === 'list' ? 'bg-selected text-white shadow-sm' : 'text-textcolor2 hover:text-textcolor'}"
                        title={m.viewList()}
                        onclick={() => { viewMode = "list"; }}
                    >
                        <ListIcon size={16} />
                    </button>
                </div>

                <!-- Grid size switcher (when grid view) -->
                {#if viewMode === "grid"}
                    <div class="hidden sm:flex items-center bg-darkbg border border-darkborderc rounded-lg p-0.5 text-xs">
                        <button
                            type="button"
                            class="px-2.5 py-1 rounded transition-colors cursor-pointer {gridSize === 'sm' ? 'bg-selected text-white font-semibold' : 'text-textcolor2 hover:text-textcolor'}"
                            onclick={() => { gridSize = "sm"; }}
                        >
                            {m.smallSize()}
                        </button>
                        <button
                            type="button"
                            class="px-2.5 py-1 rounded transition-colors cursor-pointer {gridSize === 'md' ? 'bg-selected text-white font-semibold' : 'text-textcolor2 hover:text-textcolor'}"
                            onclick={() => { gridSize = "md"; }}
                        >
                            {m.mediumSize()}
                        </button>
                        <button
                            type="button"
                            class="px-2.5 py-1 rounded transition-colors cursor-pointer {gridSize === 'lg' ? 'bg-selected text-white font-semibold' : 'text-textcolor2 hover:text-textcolor'}"
                            onclick={() => { gridSize = "lg"; }}
                        >
                            {m.largeSize()}
                        </button>
                    </div>
                {/if}

                <!-- Close button -->
                <button
                    type="button"
                    class="p-1.5 rounded-lg text-textcolor2 hover:text-textcolor hover:bg-textcolor/10 transition-colors cursor-pointer"
                    onclick={closeModal}
                    aria-label="Close"
                >
                    <XIcon size={20} />
                </button>
            </div>
        </header>

        <!-- Secondary Toolbar: Search, Filters, Sort, and Upload -->
        <div class="flex flex-wrap items-center justify-between gap-2.5 px-5 py-3 border-b border-darkborderc/80 bg-bgcolor/20 shrink-0">
            <!-- Search Bar -->
            <div class="relative flex-1 min-w-[200px] max-w-md">
                <div class="absolute left-3 top-1/2 -translate-y-1/2 text-textcolor2 pointer-events-none">
                    <SearchIcon size={15} />
                </div>
                <input
                    type="text"
                    bind:value={searchQuery}
                    placeholder={m.searchAssets()}
                    class="w-full bg-darkbg border border-darkborderc rounded-lg pl-9 pr-8 py-1.5 text-xs sm:text-sm text-textcolor placeholder-textcolor2/50 focus:outline-none focus:border-selected transition-colors"
                />
                {#if searchQuery}
                    <button
                        type="button"
                        class="absolute right-2.5 top-1/2 -translate-y-1/2 text-textcolor2 hover:text-textcolor cursor-pointer"
                        onclick={() => { searchQuery = ""; }}
                    >
                        <XIcon size={14} />
                    </button>
                {/if}
            </div>

            <!-- Category Filter Chips -->
            <div class="flex items-center gap-1.5 overflow-x-auto scrollbar-none">
                {#each categoryFilters as cat (cat.id)}
                    <button
                        type="button"
                        class="px-2.5 py-1.5 rounded-lg text-xs transition-all whitespace-nowrap flex items-center gap-1.5 cursor-pointer {selectedCategory === cat.id ? 'bg-selected text-white font-semibold shadow' : 'bg-darkbg text-textcolor2 hover:text-textcolor border border-darkborderc'}"
                        onclick={() => { selectedCategory = cat.id; }}
                    >
                        <cat.icon size={13} />
                        <span>{cat.label}</span>
                        <span class="text-[10px] opacity-80 px-1.5 py-0.2 rounded-full {selectedCategory === cat.id ? 'bg-black/30' : 'bg-textcolor/10'}">
                            {cat.count}
                        </span>
                    </button>
                {/each}
            </div>

            <!-- Right Actions: Sort, Rename, Upload -->
            <div class="flex items-center gap-2 ml-auto">
                <!-- Sort Dropdown -->
                <div class="flex items-center bg-darkbg border border-darkborderc rounded-lg px-2 py-1 text-xs gap-1.5">
                    <ArrowUpDownIcon size={13} class="text-textcolor2" />
                    <select
                        bind:value={sortOption}
                        class="bg-transparent text-textcolor focus:outline-none cursor-pointer text-xs"
                    >
                        <option value="index" class="bg-darkbg">{m.sortIndex()}</option>
                        <option value="nameAsc" class="bg-darkbg">{m.sortNameAsc()}</option>
                        <option value="nameDesc" class="bg-darkbg">{m.sortNameDesc()}</option>
                        <option value="ext" class="bg-darkbg">{m.sortExtension()}</option>
                    </select>
                </div>

                <button
                    type="button"
                    class="p-2 rounded-lg border bg-darkbg text-textcolor2 hover:text-textcolor hover:border-selected border-darkborderc transition-colors cursor-pointer flex items-center gap-1 text-xs"
                    title="Create folder"
                    onclick={createFolder}
                >
                    <FolderPlusIcon size={15} />
                    <span class="hidden lg:inline">New Folder</span>
                </button>

                <!-- Regex batch rename -->
                <button
                    type="button"
                    class="p-2 rounded-lg border bg-darkbg text-textcolor2 hover:text-textcolor hover:border-selected border-darkborderc transition-colors cursor-pointer flex items-center gap-1 text-xs"
                    title="Regex batch rename"
                    onclick={openBatchRename}
                >
                    <Edit3Icon size={15} />
                    <span class="hidden lg:inline">Regex Rename</span>
                </button>

                <!-- Add Files Button -->
                <button
                    type="button"
                    class="px-3 py-1.5 rounded-lg bg-selected hover:bg-selected/90 text-white font-medium transition-all shadow-sm flex items-center gap-1.5 text-xs cursor-pointer"
                    onclick={handleAddFiles}
                >
                    <PlusIcon size={15} />
                    <span>{m.addAsset()}</span>
                </button>
            </div>
        </div>

        <!-- Bulk Actions Floating Bar (when items are selected) -->
        {#if selectedIndices.size > 0 || (marqueePointerId !== null && marqueeKeepBulkBar)}
            <div class="flex flex-wrap items-center justify-between gap-3 px-5 py-2.5 bg-selected/10 border-b border-selected/20 animate-in slide-in-from-top-2 duration-150 shrink-0">
                <div class="flex items-center gap-3">
                    <span class="text-xs font-semibold text-selected">
                        {selectedIndices.size} selected
                    </span>
                    <button
                        type="button"
                        class="text-xs text-textcolor2 hover:text-textcolor underline cursor-pointer"
                        onclick={selectAll}
                    >
                        {m.selectAll()}
                    </button>
                    <button
                        type="button"
                        class="text-xs text-textcolor2 hover:text-textcolor underline cursor-pointer"
                        onclick={deselectAll}
                    >
                        {m.deselectAll()}
                    </button>
                    <button
                        type="button"
                        class="text-xs text-textcolor2 hover:text-textcolor underline cursor-pointer"
                        onclick={invertSelection}
                    >
                        Invert
                    </button>
                </div>

                <div class="flex items-center gap-2">
                    <select
                        aria-label="Move selected assets"
                        class="px-2 py-1 rounded-md bg-darkbg border border-darkborderc text-textcolor text-xs cursor-pointer"
                        value=""
                        onchange={(e) => {
                            if (!e.currentTarget.value) return;
                            moveSelectedToFolder(e.currentTarget.value === "__root__" ? null : e.currentTarget.value);
                            e.currentTarget.value = "";
                        }}
                    >
                        <option value="">Move to…</option>
                        <option value="__root__" disabled={currentFolderId === null}>Assets (root)</option>
                        {#each assetFolders.filter((folder) => folder.id !== currentFolderId) as folder (folder.id)}
                            <option value={folder.id}>{getFolderPathLabel(folder, assetFolders)}</option>
                        {/each}
                    </select>

                    <button
                        type="button"
                        disabled={selectedIndices.size === 0}
                        class="px-2.5 py-1 rounded-md bg-darkbg border border-darkborderc hover:bg-textcolor/10 text-textcolor text-xs transition-colors disabled:opacity-40 cursor-pointer flex items-center gap-1.5"
                        onclick={handleBatchCopyTags}
                    >
                        <CopyIcon size={13} />
                        <span>{m.copyTag()}</span>
                    </button>

                    <button
                        type="button"
                        disabled={selectedIndices.size === 0}
                        class="px-2.5 py-1 rounded-md bg-darkbg border border-darkborderc hover:bg-textcolor/10 text-textcolor text-xs transition-colors disabled:opacity-40 cursor-pointer flex items-center gap-1.5"
                        onclick={handleBatchExcludeToggle}
                    >
                        <ImageOffIcon size={13} />
                        <span>{m.batchExclude()}</span>
                    </button>

                    <button
                        type="button"
                        disabled={selectedIndices.size === 0}
                        class="px-2.5 py-1 rounded-md bg-red-500/20 border border-red-500/40 hover:bg-red-500/30 text-red-300 text-xs transition-colors disabled:opacity-40 cursor-pointer flex items-center gap-1.5"
                        onclick={handleBatchDelete}
                    >
                        <TrashIcon size={13} />
                        <span>{m.batchDelete()}</span>
                    </button>
                </div>
            </div>
        {/if}

        {#if batchRenameOpen}
            <div class="shrink-0 border-b border-selected/30 bg-bgcolor/70 px-5 py-3.5">
                <div class="flex flex-wrap items-start gap-3">
                    <div class="min-w-[180px] flex-1">
                        <label for="asset-batch-regex" class="mb-1 block text-[11px] font-semibold text-textcolor2">Regular expression</label>
                        <input
                            id="asset-batch-regex"
                            type="text"
                            bind:value={batchRenamePattern}
                            placeholder="^prefix_(.*)$"
                            class="w-full rounded-lg border border-darkborderc bg-darkbg px-2.5 py-1.5 font-mono text-xs text-textcolor focus:border-selected focus:outline-none"
                        />
                    </div>
                    <div class="min-w-[180px] flex-1">
                        <label for="asset-batch-replacement" class="mb-1 block text-[11px] font-semibold text-textcolor2">Replacement</label>
                        <input
                            id="asset-batch-replacement"
                            type="text"
                            bind:value={batchRenameReplacement}
                            placeholder="renamed_$1_&#123;n:03&#125;"
                            class="w-full rounded-lg border border-darkborderc bg-darkbg px-2.5 py-1.5 font-mono text-xs text-textcolor focus:border-selected focus:outline-none"
                        />
                    </div>
                    <div class="w-20">
                        <label for="asset-batch-flags" class="mb-1 block text-[11px] font-semibold text-textcolor2">Flags</label>
                        <input
                            id="asset-batch-flags"
                            type="text"
                            bind:value={batchRenameFlags}
                            placeholder="gi"
                            class="w-full rounded-lg border border-darkborderc bg-darkbg px-2.5 py-1.5 font-mono text-xs text-textcolor focus:border-selected focus:outline-none"
                        />
                    </div>
                    <div class="w-24">
                        <label for="asset-batch-start" class="mb-1 block text-[11px] font-semibold text-textcolor2">Start #</label>
                        <input
                            id="asset-batch-start"
                            type="number"
                            bind:value={batchRenameStartAt}
                            class="w-full rounded-lg border border-darkborderc bg-darkbg px-2.5 py-1.5 text-xs text-textcolor focus:border-selected focus:outline-none"
                        />
                    </div>
                    <div class="min-w-[150px]">
                        <label for="asset-batch-scope" class="mb-1 block text-[11px] font-semibold text-textcolor2">Scope</label>
                        <select
                            id="asset-batch-scope"
                            bind:value={batchRenameScope}
                            class="w-full rounded-lg border border-darkborderc bg-darkbg px-2.5 py-1.5 text-xs text-textcolor focus:border-selected focus:outline-none"
                        >
                            <option value="selected" disabled={selectedIndices.size === 0}>Selected ({selectedIndices.size})</option>
                            <option value="filtered">Filtered ({processedAssetCount})</option>
                        </select>
                    </div>
                </div>

                <div class="mt-3 flex flex-wrap items-center justify-between gap-3">
                    <div class="text-[11px] text-textcolor2">
                        JS replacement groups such as <code>$1</code> are supported.
                        Use <code>&#123;n&#125;</code>/<code>&#123;n:03&#125;</code> for sequence numbers and
                        <code>&#123;index&#125;</code> for the original asset index.
                    </div>
                    <div class="flex items-center gap-2">
                        {#if batchRenamePreview.error}
                            <span class="max-w-[360px] truncate text-xs text-red-400" title={batchRenamePreview.error}>
                                {batchRenamePreview.error}
                            </span>
                        {:else if batchRenamePreview.conflictCount > 0}
                            <span class="text-xs font-semibold text-red-400">
                                {batchRenamePreview.conflictCount} conflict(s)
                            </span>
                        {:else}
                            <span class="text-xs text-textcolor2">
                                {batchRenamePreview.changedCount} change(s)
                            </span>
                        {/if}
                        <button
                            type="button"
                            class="rounded-lg border border-darkborderc bg-darkbg px-3 py-1.5 text-xs text-textcolor2 hover:text-textcolor cursor-pointer"
                            onclick={() => { batchRenameOpen = false; }}
                        >Cancel</button>
                        <button
                            type="button"
                            disabled={batchRenamePreview.changedCount === 0 || batchRenamePreview.conflictCount > 0 || Boolean(batchRenamePreview.error)}
                            class="rounded-lg bg-selected px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40 cursor-pointer"
                            onclick={handleApplyBatchRename}
                        >Apply Rename</button>
                    </div>
                </div>

                {#if batchRenamePreview.items.length > 0}
                    <div class="mt-3 max-h-32 overflow-auto rounded-lg border border-darkborderc bg-darkbg/70">
                        {#each batchRenamePreview.items.slice(0, 40) as item (item.originalIndex)}
                            <div class="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 border-b border-darkborderc/50 px-2.5 py-1 text-[11px] last:border-b-0">
                                <span class="truncate font-mono text-textcolor2" title={item.oldName}>{item.oldName}</span>
                                <span class="text-textcolor2/50">→</span>
                                <span class="truncate font-mono {getRenamePreviewItemClass(item.error, item.changed)}" title={item.error || item.newName}>
                                    {item.newName || "(empty)"}{item.error ? ` — ${item.error}` : ""}
                                </span>
                            </div>
                        {/each}
                        {#if batchRenamePreview.items.length > 40}
                            <div class="px-2.5 py-1.5 text-center text-[10px] text-textcolor2">
                                +{batchRenamePreview.items.length - 40} more
                            </div>
                        {/if}
                    </div>
                {/if}
            </div>
        {/if}

