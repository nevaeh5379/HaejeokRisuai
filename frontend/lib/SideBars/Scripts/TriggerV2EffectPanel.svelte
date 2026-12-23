<script lang="ts">
    import * as m from "src/paraglide/messages";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import type { triggerEffect, triggerscript } from "@risuai/protocol/domain/triggers.ts";
    import { RISU_EFFECT_DRAG_TYPE } from "src/ts/gui/dragTypes";
    import { formatEffectDisplay } from "./TriggerV2EffectDisplay.ts";
    import TriggerV2EffectGuideLines from "./TriggerV2EffectGuideLines.svelte";
    import { applyHtmlContent } from "./TriggerV2HtmlAction.ts";
    import type { TriggerV2ScrollManager } from "./TriggerV2ScrollManager.ts";
    import { renameTriggerAndReferences } from "./TriggerV2TriggerHelpers.ts";

    interface Props {
        value?: triggerscript[];
        selectedIndex: number;
        selectedEffectIndex: number;
        selectedTriggerIndex: number;
        selectedEffectIndexSaved: number;
        menuMode: number;
        selectMode: number;
        guideLineKey: number;
        isMobileScreen: boolean;
        menu0Container: HTMLDivElement | null;
        lowLevelAble: boolean;
        scrollManager: TriggerV2ScrollManager;
        onMoveEffect: (fromIndex: number, toIndex: number) => void;
        onEffectContextMenu: (event: MouseEvent, effectIndex: number, effect: triggerEffect | null) => void;
    }

    let {
        value = $bindable([]),
        selectedIndex,
        selectedEffectIndex = $bindable(),
        selectedTriggerIndex = $bindable(),
        selectedEffectIndexSaved = $bindable(),
        menuMode = $bindable(),
        selectMode = $bindable(),
        guideLineKey,
        isMobileScreen,
        menu0Container = $bindable(),
        lowLevelAble,
        scrollManager,
        onMoveEffect,
        onEffectContextMenu,
    }: Props = $props();

    let lastClickTime = 0;
    let isEffectDragging = $state(false);
    let effectDragOverIndex = $state(-1);
    let effectElements = $state<HTMLButtonElement[]>([]);
    const currentTrigger = $derived(value.at(selectedIndex));
    const effects = $derived(currentTrigger?.effect ?? []);
    const triggerType = $derived(currentTrigger?.type);

    function handleNameChange(event: Event & { currentTarget: EventTarget & HTMLInputElement }): void {
        renameTriggerAndReferences(value, selectedIndex, event.currentTarget.value);
    }

    function handleEffectClick(index: number): void {
        if (selectedEffectIndex === index && lastClickTime + 500 > Date.now()) {
            if (selectedIndex > 0) {
                selectedTriggerIndex = selectedIndex;
                selectedEffectIndexSaved = selectedEffectIndex;
            }
            menuMode = 1;
        }
        selectMode = 1;
        lastClickTime = Date.now();
        selectedEffectIndex = index;
    }

    function handleAddEffectClick(): void {
        if (lastClickTime + 500 > Date.now()) {
            selectedEffectIndex = -1;
            if (selectedIndex > 0) {
                selectedTriggerIndex = selectedIndex;
                selectedEffectIndexSaved = selectedEffectIndex;
            }
            menuMode = 1;
        }
        lastClickTime = Date.now();
    }

    function isEffectDrag(event: DragEvent): boolean {
        return event.dataTransfer?.types.includes(RISU_EFFECT_DRAG_TYPE) ?? false;
    }

    function handleEffectAutoScroll(event: DragEvent): void {
        if (isMobileScreen || !isEffectDragging || !menu0Container || !isEffectDrag(event)) return;
        const rect = menu0Container.getBoundingClientRect();
        const direction = scrollManager.checkAutoScrollZone(event.clientY, rect);
        if (direction) {
            scrollManager.startAutoScroll(menu0Container, direction);
        } else {
            scrollManager.stopAutoScroll();
        }
    }

    function handleEffectDragOver(event: DragEvent): void {
        if (isMobileScreen || !isEffectDragging || !isEffectDrag(event)) return;
        handleEffectAutoScroll(event);
        event.preventDefault();
        event.stopPropagation();
        if (event.dataTransfer) {
            event.dataTransfer.dropEffect = "move";
        }
    }

    function markEffectDrag(event: DragEvent, index: number): void {
        if (!event.dataTransfer) return;
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", "effect");
        event.dataTransfer.setData(RISU_EFFECT_DRAG_TYPE, index.toString());
    }

    function handleEffectDrop(targetIndex: number, event: DragEvent): void {
        if (!isEffectDrag(event)) return;
        event.preventDefault();
        event.stopPropagation();
        const sourceIndex = parseInt(event.dataTransfer?.getData(RISU_EFFECT_DRAG_TYPE) || "0", 10);
        onMoveEffect(sourceIndex, targetIndex);
    }

    function handleContainerDragLeave(event: DragEvent & { currentTarget: EventTarget & HTMLDivElement }): void {
        if (isMobileScreen || !isEffectDragging) return;
        const rect = event.currentTarget.getBoundingClientRect();
        const outside = event.clientX < rect.left || event.clientX > rect.right ||
            event.clientY < rect.top || event.clientY > rect.bottom;
        if (outside) {
            effectDragOverIndex = -1;
            scrollManager.stopAutoScroll();
        }
    }

    function handleEffectDragStart(event: DragEvent, index: number, effect: triggerEffect): void {
        if (isMobileScreen) {
            event.preventDefault();
            return;
        }
        isEffectDragging = true;
        markEffectDrag(event, index);
        const dragElement = document.createElement("div");
        const label = formatEffectDisplay(effect, triggerType, lowLevelAble).replace(/<[^>]*>/g, "");
        dragElement.textContent = label || "Effect";
        dragElement.className = "absolute -top-96 -left-96 px-4 py-2 bg-darkbg text-textcolor2 rounded-sm text-sm whitespace-nowrap shadow-lg pointer-events-none z-50";
        document.body.appendChild(dragElement);
        event.dataTransfer?.setDragImage(dragElement, 10, 10);
        setTimeout(() => {
            document.body.removeChild(dragElement);
        }, 0);
    }

    function handleEffectDragEnd(): void {
        isEffectDragging = false;
        effectDragOverIndex = -1;
        scrollManager.stopAutoScroll();
    }

    function handleRowDragOver(event: DragEvent & { currentTarget: EventTarget & HTMLDivElement }, index: number): void {
        if (isMobileScreen || !isEffectDragging || !isEffectDrag(event)) return;
        handleEffectDragOver(event);
        const rect = event.currentTarget.getBoundingClientRect();
        const elementCenter = rect.top + rect.height / 2;
        effectDragOverIndex = event.clientY < elementCenter ? index : index + 1;
    }

    function handleRowDragLeave(event: DragEvent & { currentTarget: EventTarget & HTMLDivElement }): void {
        if (isMobileScreen || !isEffectDragging) return;
        const rect = event.currentTarget.getBoundingClientRect();
        const outside = event.clientX < rect.left || event.clientX > rect.right ||
            event.clientY < rect.top || event.clientY > rect.bottom;
        if (outside) {
            effectDragOverIndex = -1;
        }
    }

    function handleRowDrop(event: DragEvent): void {
        if (isMobileScreen || !isEffectDragging) return;
        handleEffectDrop(effectDragOverIndex, event);
        effectDragOverIndex = -1;
    }

    function handleEndDrop(event: DragEvent): void {
        if (isMobileScreen || !isEffectDragging) return;
        handleEffectDrop(effects.length, event);
        effectDragOverIndex = -1;
    }

    function handleEndDragOver(event: DragEvent): void {
        if (isMobileScreen || !isEffectDragging || !isEffectDrag(event)) return;
        handleEffectDragOver(event);
        effectDragOverIndex = effects.length;
    }
</script>

<div class="md:flex-1 bg-darkbg flex-col flex h-svh min-h-svh md:h-auto md:min-h-0">
    <div class="mb-0 grid grid-cols-2 items-stretch"
        role="button"
        tabindex="0"
        onclick={() => {
            selectMode = 1;
            selectedEffectIndex = -1;
        }}
        onkeydown={(event) => {
            if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
                event.preventDefault();
                selectMode = 1;
                selectedEffectIndex = -1;
            }
        }}>
        <div class="p-2 flex flex-col h-full min-h-18">
            <span class="block text-textcolor2">{m.name()}</span>
            <div class="flex-1 min-h-10 flex">
                <TextInput className="flex-1" value={currentTrigger ? (currentTrigger.comment || '') : ''} onchange={handleNameChange} />
            </div>
        </div>
        <div class="p-2 flex flex-col h-full min-h-18">
            <span class="block text-textcolor2">{m.triggerOn()}</span>
            {#if currentTrigger}
                <div class="flex-1 min-h-10 flex">
                    <SelectInput className="flex-1" bind:value={value[selectedIndex].type}>
                        <OptionInput value="start">{m.triggerStart()}</OptionInput>
                        <OptionInput value="output">{m.triggerOutput()}</OptionInput>
                        <OptionInput value="input">{m.triggerInput()}</OptionInput>
                        <OptionInput value="manual">{m.triggerManual()}</OptionInput>
                        <OptionInput value="display">{m.editDisplay()}</OptionInput>
                        <OptionInput value="request">{m.editProcess()}</OptionInput>
                    </SelectInput>
                </div>
            {/if}
        </div>
    </div>

    <div class="border border-darkborderc mx-2 mb-2 rounded-md flex-1 overflow-x-hidden overflow-y-auto relative" bind:this={menu0Container}
         role="list"
         onscroll={scrollManager.handleMenu0Scroll}
         ondragover={handleEffectDragOver}
         ondragleave={handleContainerDragLeave}>
        <TriggerV2EffectGuideLines {effects} {effectElements} {menu0Container} {guideLineKey} />

        {#each effects as effect, i (i)}
            <div class="w-full h-0.5 min-h-0.5 transition-all duration-200"
                class:hover:bg-gray-600={!isMobileScreen && !isEffectDragging}
                class:h-0.5={!isEffectDragging || effectDragOverIndex !== i}
                class:h-1={isEffectDragging && effectDragOverIndex === i}
                class:bg-blue-500={isEffectDragging && effectDragOverIndex === i}
                class:shadow-lg={isEffectDragging && effectDragOverIndex === i}
                role="listitem"
                ondragover={handleEffectDragOver}
                ondrop={(event) => {
                    if (!isMobileScreen && isEffectDragging) {
                        handleEffectDrop(i, event);
                        effectDragOverIndex = -1;
                    }
                }}>
            </div>

            <div class="flex items-center w-full relative"
                class:hover:bg-selected={selectedEffectIndex !== i}
                class:bg-selected={selectedEffectIndex === i}
                role="listitem"
                ondragover={(event) => handleRowDragOver(event, i)}
                ondragleave={handleRowDragLeave}
                ondrop={handleRowDrop}>
                <button class="flex-1 p-2 text-start text-purple-500 relative break-all whitespace-normal overflow-hidden"
                    bind:this={effectElements[i]}
                    onclick={() => handleEffectClick(i)}
                    oncontextmenu={(event) => onEffectContextMenu(event, i, effect)}
                >
                    {#if effect.type === 'v2EndIndent'}
                        <div class="text-textcolor" style:margin-left={effect.indent + 'rem'}>...</div>
                    {:else}
                        <div style="display: contents" use:applyHtmlContent={formatEffectDisplay(effect, triggerType, lowLevelAble)}></div>
                    {/if}
                </button>

                {#if effect.type !== 'v2EndIndent' && effect.type !== 'v2Else'}
                    <button type="button"
                         class="w-8 h-full flex items-center justify-center cursor-move opacity-30 hover:opacity-70 transition-opacity"
                         draggable={!isMobileScreen}
                         onclick={(event) => {
                             event.stopPropagation();
                         }}
                         oncontextmenu={(event) => {
                             event.stopPropagation();
                             event.preventDefault();
                         }}
                         ondragstart={(event) => handleEffectDragStart(event, i, effect)}
                         ondragend={handleEffectDragEnd}>
                        <div class="text-textcolor2 text-xs select-none">⋮⋮</div>
                    </button>
                {:else}
                    <div class="w-8 h-full flex items-center justify-center">
                        <div class="text-textcolor2 opacity-20 text-xs select-none"></div>
                    </div>
                {/if}
            </div>
        {/each}

        <div class="w-full h-0.5 min-h-0.5 transition-all duration-200"
            class:hover:bg-gray-600={!isMobileScreen && !isEffectDragging}
            class:h-0.5={!isEffectDragging || effectDragOverIndex !== effects.length}
            class:h-1={isEffectDragging && effectDragOverIndex === effects.length}
            class:bg-blue-500={isEffectDragging && effectDragOverIndex === effects.length}
            class:shadow-lg={isEffectDragging && effectDragOverIndex === effects.length}
            role="listitem"
            ondragover={handleEndDragOver}
            ondrop={handleEndDrop}>
        </div>

        <button class="p-2 w-full text-start hover:bg-selected" onclick={handleAddEffectClick}
            oncontextmenu={(event) => onEffectContextMenu(event, -1, null)}>
            ...
        </button>
    </div>
</div>
