<script lang="ts">
    import { ArrowLeftIcon } from "@lucide/svelte";
    import * as m from "src/paraglide/messages";
    import CheckInput from "src/lib/UI/GUI/CheckInput.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import type { triggerscript } from "@risuai/protocol/domain/triggers.ts";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import {
        getAvailableTriggerCategories,
        getFilteredTriggerTypes,
        getTriggerCategoryLabel,
        getTriggerDescription,
        isDeprecatedTriggerType,
    } from "./TriggerV2Metadata.ts";

    interface Props {
        triggerType: triggerscript["type"] | undefined;
        selectedCategory: string;
        showDeprecated: boolean;
        lowLevelAble: boolean;
        onBack: () => void;
        onSelectType: (type: string) => void;
    }

    let {
        triggerType,
        selectedCategory = $bindable(),
        showDeprecated,
        lowLevelAble,
        onBack,
        onSelectType,
    }: Props = $props();

    const availableCategories = $derived(
        getAvailableTriggerCategories(showDeprecated, triggerType, lowLevelAble),
    );
    const filteredTriggers = $derived(
        getFilteredTriggerTypes(selectedCategory, showDeprecated, triggerType, lowLevelAble),
    );

    async function updateShowDeprecated(checked: boolean): Promise<void> {
        const sql = await getSqlStorage();
        await sql.setting.set("showDeprecatedTriggerV2", checked);
    }

    function handleDeprecatedChange(checked: boolean): void {
        void updateShowDeprecated(checked);
    }
</script>

<div class="flex-1 bg-darkbg flex flex-col md:flex-row overflow-y-auto md:overflow-y-visible">
    <div class="w-full md:w-48 border-b md:border-b-0 md:border-r border-darkborderc flex flex-col">
        <div class="p-4 border-b border-darkborderc flex items-center min-h-16">
            <button class="border-t-darkborderc text-start text-textcolor2 hover:text-textcolor" onclick={onBack}>
                <ArrowLeftIcon />
            </button>
            <h3 class="ml-4 text-lg font-medium text-textcolor md:hidden">{getTriggerCategoryLabel(selectedCategory)}</h3>
        </div>
        <div class="hidden md:flex md:flex-1 md:flex-col md:overflow-y-auto">
            {#each availableCategories as category (category)}
                <button
                    class="w-full p-3 text-left hover:bg-selected hover:text-textcolor transition-colors"
                    class:bg-selected={selectedCategory === category}
                    class:text-textcolor={selectedCategory === category}
                    class:text-textcolor2={selectedCategory !== category}
                    onclick={() => {
                        selectedCategory = category;
                    }}
                >
                    {getTriggerCategoryLabel(category)}
                    {#if category === 'Deprecated'}
                        <span class="text-xs opacity-60 ml-1">(Deprecated)</span>
                    {/if}
                </button>
            {/each}
        </div>
        <div class="p-4 border-b border-darkborderc md:hidden">
            <SelectInput bind:value={selectedCategory}>
                {#each availableCategories as category (category)}
                    <OptionInput value={category}>{getTriggerCategoryLabel(category)}</OptionInput>
                {/each}
            </SelectInput>
        </div>
        <div class="hidden md:block p-4 border-t border-darkborderc">
            <div class="text-textcolor2 text-xs">
                <CheckInput check={showDeprecated} name={m.showDeprecatedTriggerV2()} grayText onChange={handleDeprecatedChange} />
            </div>
        </div>
    </div>

    <div class="flex-1 flex flex-col overflow-y-auto">
        <div class="hidden md:flex p-4 border-b border-darkborderc items-center min-h-16">
            <h3 class="text-lg font-medium text-textcolor">{getTriggerCategoryLabel(selectedCategory)}</h3>
        </div>
        <div class="flex-1 overflow-y-auto">
            {#each filteredTriggers as type (type)}
                <button
                    class="w-full p-3 text-left hover:bg-selected transition-colors text-textcolor2 hover:text-textcolor"
                    class:opacity-60={isDeprecatedTriggerType(type)}
                    onclick={(event) => {
                        event.stopPropagation();
                        onSelectType(type);
                    }}
                >
                    <div>
                        {getTriggerDescription(type)}
                        {#if isDeprecatedTriggerType(type)}
                            <span class="text-xs opacity-60 ml-1">(Deprecated)</span>
                        {/if}
                    </div>
                </button>
            {/each}
        </div>
        <div class="md:hidden p-4 border-t border-darkborderc">
            <div class="text-textcolor2 text-xs">
                <CheckInput check={showDeprecated} name={m.showDeprecatedTriggerV2()} grayText onChange={handleDeprecatedChange} />
            </div>
        </div>
    </div>
</div>
