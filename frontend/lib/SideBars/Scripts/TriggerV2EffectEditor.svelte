<script lang="ts">
    import { ArrowLeftIcon } from "@lucide/svelte";
    import * as m from "src/paraglide/messages";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import type { triggerEffectV2, triggerscript } from "@risuai/protocol/domain/triggers.ts";
    import { deleteEffectAt } from "./TriggerV2EffectHelpers.ts";
    import TriggerV2EffectForm1 from "./TriggerV2EffectForm1.svelte";
    import TriggerV2EffectForm2 from "./TriggerV2EffectForm2.svelte";
    import TriggerV2EffectForm3 from "./TriggerV2EffectForm3.svelte";
    import TriggerV2EffectForm4 from "./TriggerV2EffectForm4.svelte";
    import TriggerV2EffectForm5 from "./TriggerV2EffectForm5.svelte";
    import { isTriggerV2FormEffectType } from "./TriggerV2EffectFormTypes.ts";
    import { saveEditedEffect } from "./TriggerV2EditorOperations.ts";
    import { getTriggerDescription } from "./TriggerV2Metadata.ts";

    interface Props {
        value?: triggerscript[];
        editTrigger: triggerEffectV2;
        addElse: boolean;
        selectedIndex: number;
        selectedEffectIndex: number;
        selectedTriggerIndex: number;
        selectedEffectIndexSaved: number;
        menuMode: number;
        onGuideLinesUpdate: () => void;
    }

    let {
        value = $bindable([]),
        editTrigger = $bindable(),
        addElse = $bindable(),
        selectedIndex,
        selectedEffectIndex = $bindable(),
        selectedTriggerIndex = $bindable(),
        selectedEffectIndexSaved = $bindable(),
        menuMode = $bindable(),
        onGuideLinesUpdate,
    }: Props = $props();

    function handleBack(): void {
        if (menuMode === 3 && selectedIndex > 0) {
            selectedTriggerIndex = selectedIndex;
            selectedEffectIndexSaved = selectedEffectIndex;
        }
        menuMode = menuMode === 2 ? 1 : 0;
    }

    function handleSave(): void {
        const saved = saveEditedEffect({
            value,
            selectedIndex,
            selectedEffectIndex,
            menuMode,
            editTrigger,
            addElse,
        });
        if (!saved) return;
        if (selectedIndex > 0) {
            selectedTriggerIndex = selectedIndex;
            selectedEffectIndexSaved = selectedEffectIndex;
        }
        menuMode = 0;
        onGuideLinesUpdate();
    }

    function handleDelete(): void {
        const trigger = value.at(selectedIndex);
        if (trigger) {
            deleteEffectAt(trigger.effect, selectedEffectIndex);
        }
        selectedEffectIndex = -1;
        if (selectedIndex > 0) {
            selectedTriggerIndex = selectedIndex;
            selectedEffectIndexSaved = selectedEffectIndex;
        }
        menuMode = 0;
        onGuideLinesUpdate();
    }
</script>

<div class="flex-1 flex-col flex overflow-y-auto">
    <div class="flex items-center gap-2 mb-4">
        <button class="p-2 border-t-darkborderc text-start text-textcolor2 hover:text-textcolor" onclick={handleBack}>
            <ArrowLeftIcon />
        </button>
        <h2 class="text-xl">
            {getTriggerDescription(editTrigger.type)}
        </h2>
    </div>

    <TriggerV2EffectForm1 bind:editTrigger bind:addElse {value} />
    <TriggerV2EffectForm2 bind:editTrigger />
    <TriggerV2EffectForm3 bind:editTrigger />
    <TriggerV2EffectForm4 bind:editTrigger />
    <TriggerV2EffectForm5 bind:editTrigger />

    {#if !isTriggerV2FormEffectType(editTrigger.type)}
        <span>{m.noConfig()}</span>
    {/if}

    <Button className="mt-4" onclick={handleSave}>Save</Button>

    {#if menuMode === 3}
        <Button className="mt-2" onclick={handleDelete}>Delete</Button>
    {/if}
</div>
