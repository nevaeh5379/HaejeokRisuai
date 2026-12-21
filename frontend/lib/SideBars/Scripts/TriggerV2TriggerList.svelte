<script lang="ts">
    import { PlusIcon, DownloadIcon, UploadIcon } from "@lucide/svelte";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import type { triggerscript } from "@risuai/protocol/domain/triggers.ts";
    import { RISU_TRIGGER_DRAG_TYPE } from "src/ts/gui/dragTypes";
    import type { TriggerV2ScrollManager } from "./TriggerV2ScrollManager.ts";

    interface Props {
        value: triggerscript[];
        selectedIndex: number;
        selectedTriggerIndices: number[];
        isMobileScreen: boolean;
        scrollManager: TriggerV2ScrollManager;
        triggerScrollRef: HTMLDivElement | null;
        isDragging: boolean;
        dragOverIndex: number;
        onAddTrigger: () => void;
        onExport: () => void;
        onImport: () => void;
        onClose: () => void;
        onTriggerClick: (index: number, event: MouseEvent) => void;
        onTriggerContextMenu: (event: MouseEvent, index: number) => void;
        onMoveTrigger: (fromIndex: number, toIndex: number) => void;
    }

    let {
        value,
        selectedIndex,
        selectedTriggerIndices,
        isMobileScreen,
        scrollManager,
        triggerScrollRef = $bindable(),
        isDragging = $bindable(),
        dragOverIndex = $bindable(),
        onAddTrigger,
        onExport,
        onImport,
        onClose,
        onTriggerClick,
        onTriggerContextMenu,
        onMoveTrigger,
    }: Props = $props();

    function isTriggerSelected(index: number): boolean {
        return selectedTriggerIndices.includes(index);
    }

    function isMultipleSelected(): boolean {
        return selectedTriggerIndices.length > 0;
    }

    function isTriggerDrag(event: DragEvent): boolean {
        return event.dataTransfer?.types.includes(RISU_TRIGGER_DRAG_TYPE) ?? false;
    }

    function handleTriggerAutoScroll(event: DragEvent): void {
        if (isMobileScreen || !isDragging || !triggerScrollRef || !isTriggerDrag(event)) return;
        const rect = triggerScrollRef.getBoundingClientRect();
        const direction = scrollManager.checkAutoScrollZone(event.clientY, rect);
        if (direction) {
            scrollManager.startAutoScroll(triggerScrollRef, direction);
        } else {
            scrollManager.stopAutoScroll();
        }
    }

    function handleTriggerDragOver(event: DragEvent): void {
        if (isMobileScreen || !isTriggerDrag(event)) return;
        handleTriggerAutoScroll(event);
        event.preventDefault();
        event.stopPropagation();
        if (event.dataTransfer) {
            event.dataTransfer.dropEffect = "move";
        }
    }

    function markTriggerDrag(event: DragEvent, index: number): void {
        if (!event.dataTransfer) return;
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", "trigger");
        event.dataTransfer.setData(RISU_TRIGGER_DRAG_TYPE, index.toString());
    }

    function handleTriggerDrop(targetIndex: number, event: DragEvent): void {
        if (!isTriggerDrag(event)) return;
        event.preventDefault();
        event.stopPropagation();
        const sourceIndex = parseInt(event.dataTransfer?.getData(RISU_TRIGGER_DRAG_TYPE) || "0", 10);
        onMoveTrigger(sourceIndex, targetIndex);
    }

    function handleContainerDragLeave(event: DragEvent & { currentTarget: EventTarget & HTMLDivElement }): void {
        if (isMobileScreen) return;
        const rect = event.currentTarget.getBoundingClientRect();
        const outside = event.clientX < rect.left || event.clientX > rect.right ||
            event.clientY < rect.top || event.clientY > rect.bottom;
        if (outside) {
            dragOverIndex = -1;
            scrollManager.stopAutoScroll();
        }
    }

    function handleDragStart(event: DragEvent, index: number, trigger: triggerscript): void {
        if (isMobileScreen) {
            event.preventDefault();
            return;
        }
        isDragging = true;
        markTriggerDrag(event, index);
        const dragElement = document.createElement("div");
        if (isMultipleSelected() && isTriggerSelected(index)) {
            dragElement.textContent = `${selectedTriggerIndices.length} triggers selected`;
        } else {
            dragElement.textContent = trigger.comment || "Unnamed Trigger";
        }
        dragElement.className = "absolute -top-96 -left-96 px-4 py-2 bg-darkbg text-textcolor2 rounded-sm text-sm whitespace-nowrap shadow-lg pointer-events-none z-50";
        document.body.appendChild(dragElement);
        event.dataTransfer?.setDragImage(dragElement, 10, 10);
        setTimeout(() => {
            document.body.removeChild(dragElement);
        }, 0);
    }

    function handleDragEnd(): void {
        isDragging = false;
        dragOverIndex = -1;
        scrollManager.stopAutoScroll();
    }

    function handleItemDragOver(event: DragEvent & { currentTarget: EventTarget & HTMLButtonElement }, index: number): void {
        if (isMobileScreen || !isTriggerDrag(event)) return;
        handleTriggerDragOver(event);
        const rect = event.currentTarget.getBoundingClientRect();
        const elementCenter = rect.top + rect.height / 2;
        dragOverIndex = event.clientY < elementCenter ? index : index + 1;
    }

    function handleItemDragLeave(event: DragEvent & { currentTarget: EventTarget & HTMLButtonElement }): void {
        if (isMobileScreen) return;
        const rect = event.currentTarget.getBoundingClientRect();
        const outside = event.clientX < rect.left || event.clientX > rect.right ||
            event.clientY < rect.top || event.clientY > rect.bottom;
        if (outside) {
            dragOverIndex = -1;
        }
    }

    function handleItemDrop(event: DragEvent): void {
        if (isMobileScreen) return;
        handleTriggerDrop(dragOverIndex, event);
        dragOverIndex = -1;
    }

    function handleEndDrop(event: DragEvent): void {
        if (isMobileScreen) return;
        handleTriggerDrop(value.length, event);
        dragOverIndex = -1;
    }

    function handleEndDragOver(event: DragEvent): void {
        if (isMobileScreen || !isTriggerDrag(event)) return;
        handleTriggerDragOver(event);
        dragOverIndex = value.length;
    }

    function handleCloseClick(event: MouseEvent): void {
        event.stopPropagation();
        onClose();
    }
</script>

<div class="pr-2 md:w-96 flex flex-col md:h-full mt-2 md:mt-0">
    <div class="flex-1 flex flex-col overflow-y-auto" bind:this={triggerScrollRef}
         role="list"
         onscroll={scrollManager.handleTriggerScroll}
         ondragover={handleTriggerDragOver}
         ondragleave={handleContainerDragLeave}>
        {#each value as trigger, i (i)}
            {#if i === 0}
                <!-- Header, skip the first trigger -->
            {:else}
                <div class="w-full h-0.5 min-h-0.5 transition-all duration-200"
                    class:hover:bg-gray-600={!isMobileScreen && !isDragging}
                    class:h-0.5={!isDragging || dragOverIndex !== i}
                    class:h-1={isDragging && dragOverIndex === i}
                    class:bg-blue-500={isDragging && dragOverIndex === i}
                    class:shadow-lg={isDragging && dragOverIndex === i}
                    role="listitem"
                    ondragover={handleTriggerDragOver}
                    ondrop={(event) => {
                        if (!isMobileScreen) {
                            handleTriggerDrop(i, event);
                            dragOverIndex = -1;
                        }
                    }}>
                </div>

                <button
                    class="p-2 text-start trigger-item select-none"
                    class:hover:cursor-grab={!isMobileScreen}
                    class:active:cursor-grabbing={!isMobileScreen}
                    class:text-textcolor2={!isTriggerSelected(i) && selectedIndex !== i}
                    class:text-textcolor={isTriggerSelected(i) || selectedIndex === i}
                    class:hover:text-textcolor={!isTriggerSelected(i) && selectedIndex !== i}
                    class:bg-darkbg={selectedIndex === i && !isMultipleSelected()}
                    class:bg-selected={isTriggerSelected(i)}
                    style="user-select: none;"
                    draggable={!isMobileScreen}
                    ondragstart={(event) => handleDragStart(event, i, trigger)}
                    ondragend={handleDragEnd}
                    ondragover={(event) => handleItemDragOver(event, i)}
                    ondragleave={handleItemDragLeave}
                    ondrop={handleItemDrop}
                    onclick={(event) => onTriggerClick(i, event)}
                    oncontextmenu={(event) => {
                        event.preventDefault();
                        onTriggerContextMenu(event, i);
                    }}
                >
                    {trigger.comment || 'Unnamed Trigger'}
                </button>
            {/if}
        {/each}

        <div class="w-full h-0.5 min-h-0.5 transition-all duration-200"
            class:hover:bg-gray-600={!isMobileScreen && !isDragging}
            class:h-0.5={!isDragging || dragOverIndex !== value.length}
            class:h-1={isDragging && dragOverIndex === value.length}
            class:bg-blue-500={isDragging && dragOverIndex === value.length}
            class:shadow-lg={isDragging && dragOverIndex === value.length}
            role="listitem"
            ondragover={handleEndDragOver}
            ondrop={handleEndDrop}>
        </div>
    </div>
    <div class="flex gap-2">
        <button class="p-2 border-t-darkborderc text-start text-textcolor2 hover:text-textcolor focus:bg-bgcolor" onclick={onAddTrigger}>
            <PlusIcon />
        </button>
        <button class="p-2 border-t-darkborderc text-start text-textcolor2 hover:text-textcolor focus:bg-bgcolor" onclick={onExport}>
            <DownloadIcon />
        </button>
        <button class="p-2 border-t-darkborderc text-start text-textcolor2 hover:text-textcolor focus:bg-bgcolor" onclick={onImport}>
            <UploadIcon />
        </button>
    </div>
    <Button className="mt-2" onclick={handleCloseClick}>Close</Button>
</div>
