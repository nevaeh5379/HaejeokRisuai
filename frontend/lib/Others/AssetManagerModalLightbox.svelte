<script lang="ts">
    import {
        XIcon,
        TrashIcon,
        CopyIcon,
        CheckIcon,
        ImageIcon,
        ImageOffIcon,
        MusicIcon,
        FileTextIcon,
        Edit3Icon,
        ChevronLeftIcon,
        ChevronRightIcon,
    } from "@lucide/svelte";
    import * as m from "src/paraglide/messages";
    import type {
        AssetManagerInspectingAsset,
        AssetManagerProcessedAsset,
    } from "./AssetManagerModalUtils";

    interface Props {
        inspectingAsset: AssetManagerInspectingAsset;
        inspectingSrcUrl: string;
        processedAssets: AssetManagerProcessedAsset[];
        isEditingName: boolean;
        renameInput: string;
        copiedTagKey: string | null;
        navigateInspector: (direction: -1 | 1) => void;
        handleRenameSave: () => void;
        closeLightbox: () => void;
        togglePromptExclude: (assetId: string) => void;
        handleDeleteSingle: (originalIndex: number) => void | Promise<void>;
        handleCopyTag: (tag: string, keyIdentifier: string) => void | Promise<void>;
    }

    let {
        inspectingAsset,
        inspectingSrcUrl,
        processedAssets,
        isEditingName = $bindable(),
        renameInput = $bindable(),
        copiedTagKey,
        navigateInspector,
        handleRenameSave,
        closeLightbox,
        togglePromptExclude,
        handleDeleteSingle,
        handleCopyTag,
    }: Props = $props();
</script>

<!-- Immersive High-Res Lightbox Preview Overlay -->
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
        class="fixed inset-0 z-[930] flex flex-col items-center justify-between bg-black/90 backdrop-blur-xl p-3 sm:p-5 animate-in fade-in duration-150 select-none"
        onclick={() => { closeLightbox(); }}
    >
        <!-- Lightbox Top Navigation & Info Bar -->
        <div
            class="flex items-center justify-between w-full max-w-6xl px-4 py-2 bg-darkbg/80 border border-darkborderc/80 rounded-2xl backdrop-blur-md shrink-0 shadow-lg text-textcolor"
            onclick={(e) => e.stopPropagation()}
        >
            <!-- Left: Asset Name (editable) -->
            <div class="flex items-center gap-2 max-w-[60%]">
                {#if isEditingName}
                    <input
                        type="text"
                        bind:value={renameInput}
                        onkeydown={(e) => { if (e.key === "Enter") handleRenameSave(); }}
                        class="bg-darkbg border border-selected rounded-lg px-2.5 py-1 text-sm text-textcolor focus:outline-none"
                    />
                    <button
                        type="button"
                        class="px-2.5 py-1 rounded-lg bg-selected text-white text-xs font-semibold cursor-pointer"
                        onclick={handleRenameSave}
                    >
                        Save
                    </button>
                    <button
                        type="button"
                        class="px-2 py-1 rounded-lg text-textcolor2 hover:text-textcolor text-xs cursor-pointer"
                        onclick={() => { isEditingName = false; }}
                    >
                        Cancel
                    </button>
                {:else}
                    <span class="text-sm sm:text-base font-bold truncate text-textcolor" title={inspectingAsset.name}>
                        {inspectingAsset.name}
                    </span>
                    <button
                        type="button"
                        class="p-1 rounded-md text-textcolor2 hover:text-textcolor hover:bg-textcolor/10 transition-colors cursor-pointer"
                        title={m.renameAsset()}
                        onclick={() => { isEditingName = true; }}
                    >
                        <Edit3Icon size={14} />
                    </button>
                {/if}
                <span class="px-1.5 py-0.5 text-[10px] font-mono uppercase bg-textcolor/10 text-textcolor2 rounded">
                    {inspectingAsset.ext}
                </span>
            </div>

            <!-- Right: Item Index & Prev/Next/Close -->
            <div class="flex items-center gap-2">
                <span class="text-xs text-textcolor2 font-medium font-mono hidden sm:inline">
                    {processedAssets.findIndex((a) => a.originalIndex === inspectingAsset.originalIndex) + 1} / {processedAssets.length}
                </span>

                <button
                    type="button"
                    class="p-1.5 rounded-lg bg-bgcolor/80 hover:bg-textcolor/20 text-textcolor transition-colors cursor-pointer"
                    title="Previous (Left Arrow)"
                    onclick={() => navigateInspector(-1)}
                >
                    <ChevronLeftIcon size={18} />
                </button>
                <button
                    type="button"
                    class="p-1.5 rounded-lg bg-bgcolor/80 hover:bg-textcolor/20 text-textcolor transition-colors cursor-pointer"
                    title="Next (Right Arrow)"
                    onclick={() => navigateInspector(1)}
                >
                    <ChevronRightIcon size={18} />
                </button>
                <button
                    type="button"
                    class="p-1.5 rounded-lg bg-bgcolor/80 hover:bg-textcolor/20 text-textcolor transition-colors cursor-pointer ml-1"
                    title="Close (ESC)"
                    onclick={() => { closeLightbox(); }}
                >
                    <XIcon size={18} />
                </button>
            </div>
        </div>

        <!-- Lightbox Center Content (Large Image / Media Player) -->
        <div
            class="relative flex-1 flex items-center justify-center w-full max-w-6xl my-3 overflow-hidden"
            onclick={(e) => e.stopPropagation()}
        >
            <!-- Large Left Arrow Floating Button -->
            <button
                type="button"
                class="absolute left-2 top-1/2 -translate-y-1/2 z-10 p-3 rounded-full bg-black/60 hover:bg-black/90 text-white/80 hover:text-white backdrop-blur-md transition-all shadow-xl cursor-pointer"
                title="Previous (Left Arrow)"
                onclick={() => navigateInspector(-1)}
            >
                <ChevronLeftIcon size={24} />
            </button>

            <!-- Media Preview -->
            {#if inspectingAsset.category === "image" && inspectingSrcUrl}
                <img
                    src={inspectingSrcUrl}
                    alt={inspectingAsset.name}
                    class="max-h-[75vh] max-w-[85vw] object-contain rounded-xl shadow-2xl animate-in zoom-in-95 duration-150"
                />
            {:else if inspectingAsset.category === "audio" && inspectingSrcUrl}
                <div class="flex flex-col items-center justify-center gap-6 p-8 bg-darkbg border border-darkborderc rounded-2xl shadow-2xl max-w-md w-full">
                    <div class="p-6 rounded-full bg-purple-500/20 text-purple-400">
                        <MusicIcon size={64} />
                    </div>
                    <audio src={inspectingSrcUrl} controls class="w-full" autoplay></audio>
                </div>
            {:else if inspectingAsset.category === "video" && inspectingSrcUrl}
                <!-- svelte-ignore a11y_media_has_caption -->
                <video
                    src={inspectingSrcUrl}
                    controls
                    class="max-h-[75vh] max-w-[85vw] rounded-xl shadow-2xl"
                    autoplay
                ></video>
            {:else}
                <div class="flex flex-col items-center justify-center p-8 bg-darkbg border border-darkborderc rounded-2xl shadow-2xl text-textcolor2 gap-3">
                    <FileTextIcon size={64} class="text-yellow-400" />
                    <span class="text-base font-bold text-textcolor">{inspectingAsset.name}</span>
                </div>
            {/if}

            <!-- Large Right Arrow Floating Button -->
            <button
                type="button"
                class="absolute right-2 top-1/2 -translate-y-1/2 z-10 p-3 rounded-full bg-black/60 hover:bg-black/90 text-white/80 hover:text-white backdrop-blur-md transition-all shadow-xl cursor-pointer"
                title="Next (Right Arrow)"
                onclick={() => navigateInspector(1)}
            >
                <ChevronRightIcon size={24} />
            </button>
        </div>

        <!-- Lightbox Bottom Quick Action Bar -->
        <div
            class="flex items-center justify-between w-full max-w-2xl px-5 py-2.5 bg-darkbg/90 border border-darkborderc/80 rounded-2xl backdrop-blur-md shrink-0 shadow-lg text-textcolor gap-3"
            onclick={(e) => e.stopPropagation()}
        >
            <!-- Copy Tag Button -->
            <button
                type="button"
                class="flex-1 py-1.5 px-3 rounded-xl bg-selected/20 hover:bg-selected/30 border border-selected/40 text-selected font-mono text-xs font-semibold transition-all flex items-center justify-center gap-2 cursor-pointer truncate"
                onclick={() => { void handleCopyTag(inspectingAsset.defaultTag, "lightbox-tag"); }}
            >
                {#if copiedTagKey === "lightbox-tag"}
                    <CheckIcon size={15} class="text-green-400" />
                    <span class="text-green-400">{m.tagCopied()}</span>
                {:else}
                    <CopyIcon size={15} />
                    <span class="truncate">{inspectingAsset.defaultTag}</span>
                {/if}
            </button>

            <!-- Toggle Exclude Button -->
            <button
                type="button"
                class="py-1.5 px-3 rounded-xl border text-xs font-medium transition-all flex items-center gap-1.5 cursor-pointer {inspectingAsset.isExcluded ? 'bg-red-500/20 text-red-300 border-red-500/40' : 'bg-darkbg hover:bg-textcolor/10 border-darkborderc text-textcolor2 hover:text-textcolor'}"
                onclick={() => togglePromptExclude(inspectingAsset.assetId)}
            >
                {#if inspectingAsset.isExcluded}
                    <ImageOffIcon size={15} />
                    <span>{m.promptExcluded()}</span>
                {:else}
                    <ImageIcon size={15} />
                    <span>{m.promptIncluded()}</span>
                {/if}
            </button>

            <!-- Delete Button -->
            <button
                type="button"
                class="py-1.5 px-3 rounded-xl bg-red-500/10 hover:bg-red-500/20 text-red-400 border border-red-500/30 text-xs font-medium transition-colors flex items-center gap-1.5 cursor-pointer"
                onclick={() => { void handleDeleteSingle(inspectingAsset.originalIndex); }}
            >
                <TrashIcon size={15} />
                <span>{m.delete()}</span>
            </button>
        </div>
    </div>
