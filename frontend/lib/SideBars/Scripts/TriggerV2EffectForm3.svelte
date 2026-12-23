<script lang="ts">
    import * as m from "src/paraglide/messages";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import Help from "src/lib/Others/Help.svelte";
    import type { triggerEffectV2 } from "@risuai/protocol/domain/triggers.ts";

    interface Props {
        editTrigger: triggerEffectV2;
    }

    let { editTrigger = $bindable() }: Props = $props();
</script>

{#if editTrigger.type === 'v2ExtractRegex'}
    <span>{m.triggerInputLabels_source()}</span>
    <SelectInput bind:value={editTrigger.valueType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.value} />
    <span>{m.triggerInputLabels_regex()}</span>
    <SelectInput bind:value={editTrigger.regexType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.regex} />

    <span>{m.triggerInputLabels_resultFormat()}</span>
    <SelectInput bind:value={editTrigger.resultType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.result} />

    <span>{m.triggerInputLabels_flags()}</span>
    <SelectInput bind:value={editTrigger.flagsType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.flags} />

    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />
{:else if editTrigger.type === 'v2MakeArrayVar'}
    <span class="block text-textcolor">{m.triggerInputLabels_var()}</span>
    <TextInput bind:value={editTrigger.var} />

{:else if editTrigger.type === 'v2GetArrayVarLength'}
    <span class="block text-textcolor">{m.triggerInputLabels_var()}</span>
    <TextInput bind:value={editTrigger.var} />
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />

{:else if editTrigger.type === 'v2GetArrayVar'}
    <span class="block text-textcolor">{m.triggerInputLabels_var()}</span>
    <TextInput bind:value={editTrigger.var} />
    <span class="block text-textcolor">{m.triggerInputLabels_index()}</span>
    <SelectInput bind:value={editTrigger.indexType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.index} />
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />

{:else if editTrigger.type === 'v2SetArrayVar'}
    <span class="block text-textcolor">{m.triggerInputLabels_var()}</span>
    <TextInput bind:value={editTrigger.var} />
    <span class="block text-textcolor">{m.triggerInputLabels_index()}</span>
    <SelectInput bind:value={editTrigger.indexType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.index} />
    <span class="block text-textcolor">{m.triggerInputLabels_value()}</span>
    <SelectInput bind:value={editTrigger.valueType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.value} />

{:else if editTrigger.type === 'v2PushArrayVar'}
    <span class="block text-textcolor">{m.triggerInputLabels_var()}</span>
    <TextInput bind:value={editTrigger.var} />
    <span class="block text-textcolor">{m.triggerInputLabels_value()}</span>
    <SelectInput bind:value={editTrigger.valueType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.value} />

{:else if editTrigger.type === 'v2PopArrayVar'}
    <span class="block text-textcolor">{m.triggerInputLabels_var()}</span>
    <TextInput bind:value={editTrigger.var} />
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />

{:else if editTrigger.type === 'v2ShiftArrayVar'}
    <span class="block text-textcolor">{m.triggerInputLabels_var()}</span>
    <TextInput bind:value={editTrigger.var} />
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />

{:else if editTrigger.type === 'v2UnshiftArrayVar'}
    <span class="block text-textcolor">{m.triggerInputLabels_var()}</span>
    <TextInput bind:value={editTrigger.var} />
    <span class="block text-textcolor">{m.triggerInputLabels_value()}</span>
    <SelectInput bind:value={editTrigger.valueType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.value} />

{:else if editTrigger.type === 'v2SpliceArrayVar'}
    <span class="block text-textcolor">{m.triggerInputLabels_var()}</span>
    <TextInput bind:value={editTrigger.var} />
    <span class="block text-textcolor">{m.triggerInputLabels_start()}</span>
    <SelectInput bind:value={editTrigger.startType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.start} />
    <span class="block text-textcolor">{m.triggerInputLabels_value()}</span>
    <SelectInput bind:value={editTrigger.itemType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.item} />
{:else if editTrigger.type === 'v2SliceArrayVar'}
    <span class="block text-textcolor">{m.triggerInputLabels_var()}</span>
    <TextInput bind:value={editTrigger.var} />
    <span class="block text-textcolor">{m.triggerInputLabels_start()}</span>
    <SelectInput bind:value={editTrigger.startType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.start} />
    <span class="block text-textcolor">{m.triggerInputLabels_end()}</span>
    <SelectInput bind:value={editTrigger.endType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.end} />
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />
{:else if editTrigger.type === 'v2GetIndexOfValueInArrayVar'}
    <span class="block text-textcolor">{m.triggerInputLabels_var()}</span>
    <TextInput bind:value={editTrigger.var} />

    <span class="block text-textcolor">{m.triggerInputLabels_value()}</span>
    <SelectInput bind:value={editTrigger.valueType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>

    <TextInput bind:value={editTrigger.value} />

    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />
{:else if editTrigger.type === 'v2RemoveIndexFromArrayVar'}
    <span class="block text-textcolor">{m.triggerInputLabels_var()}</span>
    <TextInput bind:value={editTrigger.var} />

    <span class="block text-textcolor">{m.triggerInputLabels_index()}</span>
    <SelectInput bind:value={editTrigger.indexType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.index} />
{:else if editTrigger.type === 'v2ConcatString'}
    <span class="block text-textcolor">A</span>
    <SelectInput bind:value={editTrigger.source1Type}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.source1} />

    <span class="block text-textcolor">B</span>
    <SelectInput bind:value={editTrigger.source2Type}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.source2} />

    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />
{:else if editTrigger.type === 'v2GetLastUserMessage'}
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />
{:else if editTrigger.type === 'v2GetLastCharMessage'}
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />
{:else if editTrigger.type === 'v2GetFirstMessage'}
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />
{:else if editTrigger.type === 'v2GetAlertInput'}
    <span class="block text-textcolor">{m.triggerInputLabels_alertContent()}</span>
    <SelectInput bind:value={editTrigger.displayType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.display} />

    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />
{:else if editTrigger.type === 'v2GetAlertSelect'}
    <span class="block text-textcolor">{m.triggerInputLabels_alertContent()}</span>
    <SelectInput bind:value={editTrigger.displayType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.display} />

    <span class="block text-textcolor">{m.triggerInputLabels_options()} <Help key="v2GetAlertSelect" /></span>
    <SelectInput bind:value={editTrigger.valueType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.value} />

    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />
{/if}

