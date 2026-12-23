<script lang="ts">
    import * as m from "src/paraglide/messages";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import Portal from "src/lib/UI/GUI/Portal.svelte";
    import type { triggerEffect, triggerEffectV2, triggerscript } from "@risuai/protocol/domain/triggers.ts";
    import { onDestroy, onMount } from "svelte";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import TriggerV2ContextMenu from "./TriggerV2ContextMenu.svelte";
    import TriggerV2EffectEditor from "./TriggerV2EffectEditor.svelte";
    import TriggerV2EffectPanel from "./TriggerV2EffectPanel.svelte";
    import {
        collectEffectClipboard,
        deleteEffectAt,
        getV2Effect,
        hasExistingElse,
        moveEffectInArray,
        pasteClipboardEffects,
        swapEffectPair,
    } from "./TriggerV2EffectHelpers.ts";
    import { createDefaultEffect } from "./TriggerV2DefaultEffects.ts";
    import { getAvailableTriggerCategories } from "./TriggerV2Metadata.ts";
    import { createTriggerV2ScrollManager } from "./TriggerV2ScrollManager.ts";
    import {
        buildContextMenuStyle,
        createTriggerClipboard,
        createTriggerSelectionRange,
        deleteSelectedTriggers,
        exportTriggersToFile,
        moveMultipleTriggersArray,
        moveSingleTrigger,
        openTriggerImportDialog,
        pasteTriggers,
        type TriggerV2Clipboard,
    } from "./TriggerV2TriggerHelpers.ts";
    import TriggerV2TriggerList from "./TriggerV2TriggerList.svelte";
    import TriggerV2TriggerTypePicker from "./TriggerV2TriggerTypePicker.svelte";

    const rootKeys = ["showDeprecatedTriggerV2"] as const;
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(rootKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(rootKeys);
        },
    });
    const settings = $derived({
        showDeprecatedTriggerV2: false,
        ...(settingsQuery.data ?? {}),
    });

    interface Props {
        value?: triggerscript[];
        lowLevelAble?: boolean;
    }

    let { value = $bindable([]), lowLevelAble = false }: Props = $props();
    let selectedIndex = $state(0);
    let selectedEffectIndex = $state(-1);
    let selectedTriggerIndices = $state<number[]>([]);
    let lastSelectedTriggerIndex = $state(-1);
    let menuMode = $state(0);
    let isDragging = $state(false);
    let dragOverIndex = $state(-1);
    let editTrigger: triggerEffectV2 = $state({ type: "v2Else", indent: 0 });
    let addElse = $state(false);
    let selectMode = $state(0);
    let contextMenu = $state(false);
    let contextMenuLoc = $state({ x: 0, y: 0, style: "" });
    let selectedTriggerIndex = $state(0);
    let selectedEffectIndexSaved = $state(-1);
    let guideLineKey = $state(0);
    let selectedCategory = $state("Control");
    let isMobileScreen = $state(false);
    let previousMenuMode = $state(0);
    let menu0Container = $state<HTMLDivElement | null>(null);
    let triggerScrollRef = $state<HTMLDivElement | null>(null);
    let isRestoringMode = $state(false);
    let previousSelectedTriggerIndex = $state(-1);
    let clipboard: TriggerV2Clipboard | null = $state(null);
    const currentEffect = $derived(value.at(selectedIndex)?.effect.at(selectedEffectIndex));

    const scrollManager = createTriggerV2ScrollManager({
        getMenuMode: () => menuMode,
        getMenu0Container: () => menu0Container,
        getTriggerScrollRef: () => triggerScrollRef,
    });

    $effect(() => {
        if (value.length === 0) {
            value = [{
                comment: "",
                type: "start",
                conditions: [],
                effect: [],
            }];
        }
    });

    $effect(() => {
        if (value.length > 0) {
            if (selectedIndex >= value.length) {
                selectedIndex = Math.max(0, value.length - 1);
                selectedTriggerIndex = selectedIndex;
            } else if (selectedIndex < 0) {
                selectedIndex = 0;
                selectedTriggerIndex = 0;
            }
        }
    });

    function restoreSelectionFromSaved(): void {
        const savedTrigger = value.at(selectedTriggerIndex);
        if (savedTrigger) {
            selectedIndex = selectedTriggerIndex;
            if (selectedEffectIndexSaved >= 0 && selectedEffectIndexSaved < savedTrigger.effect.length) {
                selectedEffectIndex = selectedEffectIndexSaved;
            }
            return;
        }
        if (value.length > 1) {
            selectedIndex = 1;
            selectedTriggerIndex = 1;
            return;
        }
        selectedIndex = 0;
        selectedTriggerIndex = 0;
    }

    function restoreTriggerSelectionAfterModeChange(): void {
        addElse = false;
        isRestoringMode = true;
        scrollManager.restoreMode0ScrollPositions();
        if (selectedTriggerIndex > 0) {
            setTimeout(() => {
                try {
                    restoreSelectionFromSaved();
                } catch (error) {
                    console.warn("Failed to restore trigger selection:", error);
                }
                setTimeout(() => {
                    isRestoringMode = false;
                }, 10);
            }, 15);
        } else {
            setTimeout(() => {
                isRestoringMode = false;
            }, 25);
        }
    }

    function savePreviousMenuScroll(previous: number, next: number): void {
        if (previous === 0 && next !== 0) {
            scrollManager.saveMode0ScrollPositions();
        } else if (previous !== 0) {
            scrollManager.saveOtherModeScrollPositions(previous);
        }
    }

    function handleMenuModeTransition(previous: number, next: number): void {
        savePreviousMenuScroll(previous, next);
        if (next === 0 && previous !== 0) {
            restoreTriggerSelectionAfterModeChange();
        } else if (next !== 0) {
            scrollManager.restoreOtherModeScrollPositions(next);
            if (previous === 0) {
                clearTriggerSelection();
            }
        }
        if (next === 0) {
            previousSelectedTriggerIndex = selectedTriggerIndex;
        }
        previousMenuMode = next;
    }

    $effect(() => {
        if (previousMenuMode !== menuMode) {
            handleMenuModeTransition(previousMenuMode, menuMode);
        }
    });

    $effect(() => {
        if (menuMode === 0 && selectedIndex !== selectedTriggerIndex && selectedIndex >= 0 && value.length > selectedIndex) {
            selectedTriggerIndex = selectedIndex;
            selectedEffectIndex = -1;
        }
    });

    $effect(() => {
        if (menuMode === 0 && selectedTriggerIndex >= 0 && !isRestoringMode && previousSelectedTriggerIndex !== selectedTriggerIndex) {
            scrollManager.resetEffectScrollInMode0();
            previousSelectedTriggerIndex = selectedTriggerIndex;
        }
    });

    $effect(() => {
        if (menuMode === 0 && selectedIndex >= 0 && value.length > selectedIndex) {
            setTimeout(() => updateGuideLines(), 10);
            setTimeout(() => updateGuideLines(), 50);
        }
    });

    $effect(() => {
        const effects = value.at(selectedIndex)?.effect;
        if (selectedIndex >= 0 && effects) {
            const effectCount = effects.length;
            if (menuMode === 0 && effectCount >= 0) {
                setTimeout(() => updateGuideLines(), 10);
                setTimeout(() => updateGuideLines(), 100);
            }
        }
    });

    function getAvailableCategories(): string[] {
        const triggerType = value.at(selectedIndex)?.type;
        return getAvailableTriggerCategories(settings.showDeprecatedTriggerV2, triggerType, lowLevelAble);
    }

    $effect(() => {
        const availableCategories = getAvailableCategories();
        if (availableCategories.length === 0) return;
        if (availableCategories.includes(selectedCategory)) return;
        const firstCategory = availableCategories.at(0);
        if (firstCategory) {
            selectedCategory = firstCategory;
        }
    });

    function updateGuideLines(): void {
        guideLineKey += 1;
    }

    function close(): void {
        selectedIndex = 0;
        selectedTriggerIndex = 0;
        selectedEffectIndexSaved = -1;
    }

    function clearTriggerSelection(): void {
        selectedTriggerIndices = [];
        lastSelectedTriggerIndex = -1;
    }

    function handleOpenEditor(event: MouseEvent): void {
        event.stopPropagation();
        menuMode = 0;
        selectedIndex = 1;
        selectedTriggerIndices = [1];
        lastSelectedTriggerIndex = 1;
        selectedTriggerIndex = 1;
    }

    function handleAddTrigger(): void {
        value.push({
            comment: "",
            type: "manual",
            conditions: [],
            effect: [],
        });
        selectedIndex = value.length - 1;
    }

    function handleExportTriggers(): void {
        void exportTriggersToFile(value);
    }

    function handleImportTriggers(): void {
        openTriggerImportDialog(value);
    }

    function handleTriggerClick(index: number, event: MouseEvent): void {
        event.preventDefault();
        event.stopPropagation();
        if (event.shiftKey && lastSelectedTriggerIndex !== -1) {
            selectedTriggerIndices = createTriggerSelectionRange(lastSelectedTriggerIndex, index);
        } else {
            selectedTriggerIndices = [index];
            lastSelectedTriggerIndex = index;
            selectedIndex = index;
            selectedTriggerIndex = index;
        }
        selectMode = 0;
    }

    function handleTriggerContextMenu(event: MouseEvent, index: number): void {
        handleContextMenu(event, 0, index);
    }

    function handleEffectPanelContextMenu(event: MouseEvent, effectIndex: number, effect: triggerEffect | null): void {
        handleContextMenu(event, 1, effectIndex, effect);
    }

    function handleContextMenu(
        event: MouseEvent,
        mode: number,
        effectIndex = -1,
        effect: triggerEffect | null = null,
    ): void {
        contextMenu = true;
        selectMode = mode;
        const clickX = event.clientX;
        const clickY = event.clientY;
        contextMenuLoc = {
            x: clickX,
            y: clickY,
            style: buildContextMenuStyle(clickX, clickY, window.innerWidth, window.innerHeight),
        };
        if (mode === 1) {
            selectedEffectIndex = effectIndex;
            if (effect) {
                const v2Effect = getV2Effect(effect);
                if (v2Effect) editTrigger = v2Effect;
            }
        } else if (mode === 0 && !selectedTriggerIndices.includes(effectIndex)) {
            selectedTriggerIndices = [effectIndex];
            lastSelectedTriggerIndex = effectIndex;
            selectedIndex = effectIndex;
        }
        event.preventDefault();
        event.stopPropagation();
    }

    function copySelectedEffect(): void {
        const effects = value.at(selectedIndex)?.effect;
        if (!effects) return;
        const copied = collectEffectClipboard(effects, selectedEffectIndex);
        if (!copied) return;
        clipboard = { type: "effect", value: copied };
    }

    function pasteEffectFromClipboard(): void {
        if (clipboard?.type !== "effect") return;
        const effects = value.at(selectedIndex)?.effect;
        if (!effects) return;
        const insertIndex = selectedEffectIndex === -1 ? effects.length : selectedEffectIndex;
        selectedEffectIndex = pasteClipboardEffects(effects, clipboard.value, insertIndex);
        updateGuideLines();
    }

    function deleteSelectedEffect(): void {
        const trigger = value.at(selectedIndex);
        if (!trigger) return;
        selectedEffectIndex = deleteEffectAt(trigger.effect, selectedEffectIndex);
        updateGuideLines();
    }

    function copyTrigger(): void {
        clipboard = createTriggerClipboard(value, selectedIndex, selectedTriggerIndices);
    }

    function pasteTriggerFromClipboard(): void {
        if (clipboard?.type !== "trigger") return;
        selectedIndex = pasteTriggers(value, clipboard.value, selectedIndex);
        clearTriggerSelection();
    }

    function deleteTrigger(): void {
        const nextSelected = deleteSelectedTriggers(value, selectedTriggerIndices, selectedIndex);
        if (nextSelected === null) return;
        clearTriggerSelection();
        selectedIndex = nextSelected;
    }

    function isValidTriggerMove(fromIndex: number, toIndex: number): boolean {
        const rangeValid = fromIndex >= 0 && fromIndex < value.length && toIndex >= 0 && toIndex <= value.length;
        if (!rangeValid) return false;
        if (fromIndex === 0 || toIndex === 0 || fromIndex === toIndex) return false;
        return value.at(fromIndex) !== undefined;
    }

    function applyMultipleTriggerMove(fromIndex: number, toIndex: number): void {
        const result = moveMultipleTriggersArray(value, selectedTriggerIndices, toIndex);
        value = result.value;
        selectedTriggerIndices = result.selectedTriggerIndices;
        selectedIndex = result.selectedIndex;
        lastSelectedTriggerIndex = result.lastSelectedTriggerIndex;
    }

    function moveTrigger(fromIndex: number, toIndex: number): void {
        if (!isValidTriggerMove(fromIndex, toIndex)) return;
        if (selectedTriggerIndices.length > 0 && selectedTriggerIndices.includes(fromIndex)) {
            applyMultipleTriggerMove(fromIndex, toIndex);
            return;
        }
        const result = moveSingleTrigger(value, fromIndex, toIndex, selectedIndex);
        if (result) {
            value = result.value;
            selectedIndex = result.selectedIndex;
        }
    }

    function moveEffect(fromIndex: number, toIndex: number): void {
        const trigger = value.at(selectedIndex);
        if (!trigger) return;
        const moved = moveEffectInArray(trigger.effect, fromIndex, toIndex, selectedEffectIndex);
        if (!moved) return;
        trigger.effect = moved.effects;
        selectedEffectIndex = moved.selectedEffectIndex;
        updateGuideLines();
    }

    function editEffectFromMenu(): void {
        contextMenu = false;
        const trigger = value.at(selectedIndex);
        if (!trigger) return;
        const effect = trigger.effect.at(selectedEffectIndex);
        if (!effect) return;
        if (effect.type === "v2If" || effect.type === "v2IfAdvanced") {
            addElse = hasExistingElse(trigger.effect, selectedEffectIndex);
        }
        if (selectedIndex > 0) {
            selectedTriggerIndex = selectedIndex;
            selectedEffectIndexSaved = selectedEffectIndex;
        }
        menuMode = 3;
    }

    function copyEffectFromMenu(): void {
        copySelectedEffect();
        contextMenu = false;
    }

    function deleteEffectFromMenu(): void {
        deleteSelectedEffect();
        contextMenu = false;
    }

    function pasteEffectFromMenu(): void {
        pasteEffectFromClipboard();
        contextMenu = false;
    }

    function copyTriggerFromMenu(): void {
        copyTrigger();
        contextMenu = false;
    }

    function pasteTriggerFromMenu(): void {
        pasteTriggerFromClipboard();
        contextMenu = false;
    }

    function deleteTriggerFromMenu(): void {
        deleteTrigger();
        contextMenu = false;
    }

    function handlePickerBack(): void {
        if (selectedIndex > 0) {
            selectedTriggerIndex = selectedIndex;
            selectedEffectIndexSaved = selectedEffectIndex;
        }
        menuMode = 0;
    }

    function handleSelectTriggerType(type: string): void {
        const nextEffect = createDefaultEffect(type);
        if (nextEffect) {
            editTrigger = nextEffect;
        }
        if (selectedIndex > 0) {
            selectedTriggerIndex = selectedIndex;
            selectedEffectIndexSaved = selectedEffectIndex;
        }
        menuMode = 2;
    }

    function handleEscapeKey(): void {
        if (contextMenu) {
            contextMenu = false;
            return;
        }
        if (menuMode === 0) {
            close();
            return;
        }
        if (selectedIndex > 0) {
            selectedTriggerIndex = selectedIndex;
            selectedEffectIndexSaved = selectedEffectIndex;
        }
        menuMode = 0;
    }

    function moveEffectSelectionUp(event: KeyboardEvent, effects: triggerEffect[]): void {
        if (selectedEffectIndex > 0) {
            selectedEffectIndex -= 1;
            if (event.altKey) {
                swapEffectPair(effects, selectedEffectIndex, selectedEffectIndex + 1);
            }
        }
        event.preventDefault();
    }

    function moveEffectSelectionDown(event: KeyboardEvent, effects: triggerEffect[]): void {
        if (selectedEffectIndex < effects.length - 1) {
            selectedEffectIndex += 1;
            if (event.altKey) {
                swapEffectPair(effects, selectedEffectIndex, selectedEffectIndex - 1);
            }
        }
        event.preventDefault();
    }

    function handleEffectShortcutKey(event: KeyboardEvent): void {
        if (event.key === "c" && event.ctrlKey) {
            copySelectedEffect();
            event.preventDefault();
            return;
        }
        if (event.key === "v" && event.ctrlKey) {
            pasteEffectFromClipboard();
            event.preventDefault();
            return;
        }
        if (event.key === "Delete") {
            deleteSelectedEffect();
            event.preventDefault();
        }
    }

    function handleEffectModeKeydown(event: KeyboardEvent): void {
        if (!(selectedIndex > 0 && selectedEffectIndex !== -1 && menuMode === 0 && selectMode === 1)) return;
        const effects = value.at(selectedIndex)?.effect;
        if (!effects) return;
        if (event.key === "ArrowUp") {
            moveEffectSelectionUp(event, effects);
            return;
        }
        if (event.key === "ArrowDown") {
            moveEffectSelectionDown(event, effects);
            return;
        }
        handleEffectShortcutKey(event);
    }

    function moveTriggerSelectionUp(event: KeyboardEvent): void {
        if (selectedIndex > 1) {
            selectedIndex -= 1;
            if (event.altKey) {
                const before = value.at(selectedIndex);
                const after = value.at(selectedIndex + 1);
                if (before && after) {
                    value[selectedIndex] = after;
                    value[selectedIndex + 1] = before;
                }
            }
        }
        event.preventDefault();
    }

    function moveTriggerSelectionDown(event: KeyboardEvent): void {
        if (selectedIndex < value.length - 1) {
            selectedIndex += 1;
            if (event.altKey) {
                const before = value.at(selectedIndex);
                const after = value.at(selectedIndex - 1);
                if (before && after) {
                    value[selectedIndex] = after;
                    value[selectedIndex - 1] = before;
                }
            }
        }
        event.preventDefault();
    }

    function handleTriggerModeKeydown(event: KeyboardEvent): void {
        if (!(selectedIndex > 0 && menuMode === 0 && selectMode === 0)) return;
        if (event.key === "ArrowUp") {
            moveTriggerSelectionUp(event);
            return;
        }
        if (event.key === "ArrowDown") {
            moveTriggerSelectionDown(event);
            return;
        }
        if (event.key === "c" && event.ctrlKey) {
            copyTrigger();
            event.preventDefault();
            return;
        }
        if (event.key === "v" && event.ctrlKey) {
            pasteTriggerFromClipboard();
            event.preventDefault();
        }
    }

    function handleKeydown(event: KeyboardEvent): void {
        if (event.key === "Escape") {
            handleEscapeKey();
            return;
        }
        handleEffectModeKeydown(event);
        handleTriggerModeKeydown(event);
    }

    onMount(() => {
        const checkMobileScreen = () => {
            isMobileScreen = window.innerWidth < 768;
        };
        checkMobileScreen();
        window.addEventListener("resize", checkMobileScreen);
        window.addEventListener("keydown", handleKeydown);
        window.addEventListener("resize", updateGuideLines);
        const handleGlobalClick = () => {
            if (contextMenu) {
                contextMenu = false;
            }
        };
        const handleGlobalContextMenu = (event: MouseEvent) => {
            if (contextMenu) {
                event.preventDefault();
            }
        };
        document.addEventListener("click", handleGlobalClick, true);
        document.addEventListener("contextmenu", handleGlobalContextMenu, true);
        return () => {
            window.removeEventListener("resize", checkMobileScreen);
            document.removeEventListener("click", handleGlobalClick, true);
            document.removeEventListener("contextmenu", handleGlobalContextMenu, true);
        };
    });

    onDestroy(() => {
        window.removeEventListener("keydown", handleKeydown);
        window.removeEventListener("resize", updateGuideLines);
        scrollManager.stopAutoScroll();
    });
</script>

<div
    class="contain w-full max-w-full mt-2 flex flex-col border-selected border-1 bg-darkbg rounded-md"
>
    <Button onclick={handleOpenEditor}>
        {m.edit()}
    </Button>
</div>

{#if selectedIndex > 0}
<Portal>
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="text-textcolor absolute top-0 bottom-0 bg-black/50 max-w-full w-full h-full z-[920] flex justify-center items-center"
         onclick={(event) => {
             if (event.target === event.currentTarget) {
                 contextMenu = false;
                 if (menuMode === 0) {
                     clearTriggerSelection();
                 }
             }
         }}
         oncontextmenu={(event) => {
             if (event.target === event.currentTarget) {
                 event.preventDefault();
                 contextMenu = false;
             }
         }}
    >
        {#if contextMenu}
            <TriggerV2ContextMenu
                style={contextMenuLoc.style}
                selectedTriggerIndices={selectedTriggerIndices}
                selectMode={selectMode}
                {currentEffect}
                onEditEffect={editEffectFromMenu}
                onCopyEffect={copyEffectFromMenu}
                onDeleteEffect={deleteEffectFromMenu}
                onPasteEffect={pasteEffectFromMenu}
                onCopyTrigger={copyTriggerFromMenu}
                onPasteTrigger={pasteTriggerFromMenu}
                onDeleteTrigger={deleteTriggerFromMenu}
            />
        {/if}
        <div class="max-w-full p-2 border border-darkborderc bg-bgcolor flex max-h-full flex-col-reverse md:flex-row overflow-y-auto md:overflow-y-visible"
             class:w-7xl={menuMode === 0}
             class:w-3xl={menuMode !== 0}
             class:h-full={menuMode !== 2}
             onclick={() => {
                 if (contextMenu) {
                     contextMenu = false;
                 }
             }}
             oncontextmenu={(event) => {
                 if (contextMenu) {
                     event.preventDefault();
                 }
             }}
        >
            {#if menuMode === 0}
                <TriggerV2TriggerList
                    {value}
                    {selectedIndex}
                    {selectedTriggerIndices}
                    {isMobileScreen}
                    {scrollManager}
                    bind:triggerScrollRef
                    bind:isDragging
                    bind:dragOverIndex
                    onAddTrigger={handleAddTrigger}
                    onExport={handleExportTriggers}
                    onImport={handleImportTriggers}
                    onClose={close}
                    onTriggerClick={handleTriggerClick}
                    onTriggerContextMenu={handleTriggerContextMenu}
                    onMoveTrigger={moveTrigger}
                />
                <TriggerV2EffectPanel
                    bind:value
                    {selectedIndex}
                    bind:selectedEffectIndex
                    bind:selectedTriggerIndex
                    bind:selectedEffectIndexSaved
                    bind:menuMode
                    bind:selectMode
                    {guideLineKey}
                    {isMobileScreen}
                    bind:menu0Container
                    {lowLevelAble}
                    {scrollManager}
                    onMoveEffect={moveEffect}
                    onEffectContextMenu={handleEffectPanelContextMenu}
                />
            {:else if menuMode === 1}
                <TriggerV2TriggerTypePicker
                    triggerType={value.at(selectedIndex)?.type}
                    bind:selectedCategory
                    showDeprecated={settings.showDeprecatedTriggerV2}
                    {lowLevelAble}
                    onBack={handlePickerBack}
                    onSelectType={handleSelectTriggerType}
                />
            {:else if menuMode === 2 || menuMode === 3}
                <TriggerV2EffectEditor
                    bind:value
                    bind:editTrigger
                    bind:addElse
                    {selectedIndex}
                    bind:selectedEffectIndex
                    bind:selectedTriggerIndex
                    bind:selectedEffectIndexSaved
                    bind:menuMode
                    onGuideLinesUpdate={updateGuideLines}
                />
            {/if}
        </div>
    </div>
</Portal>
{/if}
