<script lang="ts">
    import * as m from "src/paraglide/messages";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import TextAreaInput from "src/lib/UI/GUI/TextAreaInput.svelte";
    import Help from "src/lib/Others/Help.svelte";
    import type { triggerEffectV2 } from "@risuai/protocol/domain/triggers.ts";

    interface Props {
        editTrigger: triggerEffectV2;
    }

    let { editTrigger = $bindable() }: Props = $props();
</script>

{#if editTrigger.type === 'v2RegexTest'}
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

    <span>{m.triggerInputLabels_flags()}</span>
    <SelectInput bind:value={editTrigger.flagsType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.flags} />

    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()} <Help key="v2RegexTest" /></span>
    <TextInput bind:value={editTrigger.outputVar} />
{:else if editTrigger.type === 'v2GetReplaceGlobalNote'}
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />
{:else if editTrigger.type === 'v2SetReplaceGlobalNote'}
    <span>{m.triggerInputLabels_value()}</span>
    <SelectInput bind:value={editTrigger.valueType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextAreaInput highlight bind:value={editTrigger.value} />
{:else if editTrigger.type === 'v2GetAuthorNote'}
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />
{:else if editTrigger.type === 'v2SetAuthorNote'}
    <span>{m.triggerInputLabels_value()}</span>
    <SelectInput bind:value={editTrigger.valueType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextAreaInput highlight bind:value={editTrigger.value} />
{:else if editTrigger.type === 'v2MakeDictVar'}
    <span class="block text-textcolor">{m.triggerInputLabels_var()}</span>
    <TextInput bind:value={editTrigger.var} />
{:else if editTrigger.type === 'v2GetDictVar'}
    <span class="block text-textcolor">{m.triggerInputLabels_var()}</span>
    <SelectInput bind:value={editTrigger.varType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.var} />
    <span class="block text-textcolor">{m.triggerInputLabels_key()}</span>
    <SelectInput bind:value={editTrigger.keyType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.key} />
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />
{:else if editTrigger.type === 'v2SetDictVar'}
    <span class="block text-textcolor">{m.triggerInputLabels_var()}</span>
    <SelectInput bind:value={editTrigger.varType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.var} />
    <span class="block text-textcolor">{m.triggerInputLabels_key()}</span>
    <SelectInput bind:value={editTrigger.keyType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.key} />
    <span class="block text-textcolor">{m.triggerInputLabels_value()}</span>
    <SelectInput bind:value={editTrigger.valueType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.value} />
{:else if editTrigger.type === 'v2DeleteDictKey'}
    <span class="block text-textcolor">{m.triggerInputLabels_var()}</span>
    <SelectInput bind:value={editTrigger.varType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.var} />
    <span class="block text-textcolor">{m.triggerInputLabels_key()}</span>
    <SelectInput bind:value={editTrigger.keyType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.key} />
{:else if editTrigger.type === 'v2HasDictKey'}
    <span class="block text-textcolor">{m.triggerInputLabels_var()}</span>
    <SelectInput bind:value={editTrigger.varType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.var} />
    <span class="block text-textcolor">{m.triggerInputLabels_key()}</span>
    <SelectInput bind:value={editTrigger.keyType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.key} />
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />
{:else if editTrigger.type === 'v2ClearDict'}
    <span class="block text-textcolor">{m.triggerInputLabels_var()}</span>
    <TextInput bind:value={editTrigger.var} />
{:else if editTrigger.type === 'v2GetDictSize'}
    <span class="block text-textcolor">{m.triggerInputLabels_var()}</span>
    <SelectInput bind:value={editTrigger.varType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.var} />
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />
{:else if editTrigger.type === 'v2GetDictKeys'}
    <span class="block text-textcolor">{m.triggerInputLabels_var()}</span>
    <SelectInput bind:value={editTrigger.varType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.var} />
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />
{:else if editTrigger.type === 'v2GetDictValues'}
    <span class="block text-textcolor">{m.triggerInputLabels_var()}</span>
    <SelectInput bind:value={editTrigger.varType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.var} />
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />
{:else if editTrigger.type === 'v2Calculate'}
    <span class="block text-textcolor">{m.triggerInputLabels_expression()} <Help key="v2Calculate" /></span>
    <SelectInput bind:value={editTrigger.expressionType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextAreaInput highlight bind:value={editTrigger.expression} />
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />
{:else if editTrigger.type === 'v2ReplaceString'}
    <span>{m.triggerInputLabels_source()}</span>
    <SelectInput bind:value={editTrigger.sourceType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.source} />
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
    <span>{m.triggerInputLabels_replacement()}</span>
    <SelectInput bind:value={editTrigger.replacementType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.replacement} />
    <span>{m.triggerInputLabels_flags()}</span>
    <SelectInput bind:value={editTrigger.flagsType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.flags} />
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />
{:else if editTrigger.type === 'v2Comment'}
    <span class="block text-textcolor">{m.triggerInputLabels_value()}</span>
    <TextInput bind:value={editTrigger.value} />
{:else if editTrigger.type === 'v2DeclareLocalVar'}
    <span class="block text-textcolor">{m.triggerInputLabels_varName()}</span>
    <TextInput bind:value={editTrigger.var} />
    <span class="block text-textcolor">{m.triggerInputLabels_value()}</span>
    <SelectInput bind:value={editTrigger.valueType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.value} />
{/if}
