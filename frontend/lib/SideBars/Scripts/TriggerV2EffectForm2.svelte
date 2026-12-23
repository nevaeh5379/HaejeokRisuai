<script lang="ts">
    import * as m from "src/paraglide/messages";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import TextAreaInput from "src/lib/UI/GUI/TextAreaInput.svelte";
    import type { triggerEffectV2 } from "@risuai/protocol/domain/triggers.ts";

    interface Props {
        editTrigger: triggerEffectV2;
    }

    let { editTrigger = $bindable() }: Props = $props();
</script>

{#if editTrigger.type === 'v2Random'}
    <span class="block text text-textcolor">{m.triggerInputLabels_min()}</span>
    <SelectInput bind:value={editTrigger.minType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.min} />
    <span class="block text text-textcolor">{m.triggerInputLabels_max()}</span>
    <SelectInput bind:value={editTrigger.maxType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.max} />

    <span class="block text text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />
{:else if editTrigger.type === 'v2GetCharAt'}
    <span>{m.triggerInputLabels_source()}</span>
    <SelectInput bind:value={editTrigger.sourceType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.source} />
    <span>{m.triggerInputLabels_index()}</span>
    <SelectInput bind:value={editTrigger.indexType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.index} />
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />


{:else if editTrigger.type === 'v2GetCharCount'}
    <span>{m.triggerInputLabels_source()}</span>
    <SelectInput bind:value={editTrigger.sourceType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.source} />
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />

{:else if editTrigger.type === 'v2ImgGen'}
    <span>{m.triggerInputLabels_prompt()}</span>
    <SelectInput bind:value={editTrigger.valueType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextAreaInput highlight bind:value={editTrigger.value} />

    <span>{m.triggerInputLabels_negPrompt()}</span>
    <SelectInput bind:value={editTrigger.negValueType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextAreaInput highlight bind:value={editTrigger.negValue} />

    <span>{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />

{:else if editTrigger.type === 'v2ToLowerCase'}
    <span>{m.triggerInputLabels_source()}</span>
    <SelectInput bind:value={editTrigger.sourceType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.source} />
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />

{:else if editTrigger.type === 'v2ToUpperCase'}
    <span>{m.triggerInputLabels_source()}</span>
    <SelectInput bind:value={editTrigger.sourceType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.source} />
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />

{:else if editTrigger.type === 'v2SetCharAt'}
    <span>{m.triggerInputLabels_source()}</span>
    <SelectInput bind:value={editTrigger.sourceType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.source} />
    <span>{m.triggerInputLabels_index()}</span>
    <SelectInput bind:value={editTrigger.indexType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.index} />
    <span>{m.triggerInputLabels_value()}</span>
    <SelectInput bind:value={editTrigger.valueType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.value} />
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />

{:else if editTrigger.type === 'v2SplitString'}
    <span>{m.triggerInputLabels_source()}</span>
    <SelectInput bind:value={editTrigger.sourceType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.source} />
    <span>{m.triggerInputLabels_delimiter()}</span>
    <SelectInput bind:value={editTrigger.delimiterType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
        <OptionInput value="regex">{m.triggerInputLabels_regex()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.delimiter} />
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />

{:else if editTrigger.type === 'v2JoinArrayVar'}
    <span class="block text-textcolor">{m.triggerInputLabels_var()}</span>
    <SelectInput bind:value={editTrigger.varType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.var} />
    <span>{m.triggerInputLabels_delimiter()}</span>
    <SelectInput bind:value={editTrigger.delimiterType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.delimiter} />
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />

{:else if editTrigger.type === 'v2GetCharacterDesc'}
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />

{:else if editTrigger.type === 'v2SetCharacterDesc'}
    <span>{m.triggerInputLabels_value()}</span>
    <SelectInput bind:value={editTrigger.valueType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextAreaInput highlight  bind:value={editTrigger.value} />
{:else if editTrigger.type === 'v2GetPersonaDesc'}
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />
{:else if editTrigger.type === 'v2SetPersonaDesc'}
    <span>{m.triggerInputLabels_value()}</span>
    <SelectInput bind:value={editTrigger.valueType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextAreaInput highlight  bind:value={editTrigger.value} />
{/if}

