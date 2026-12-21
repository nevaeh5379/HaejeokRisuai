<script lang="ts">
    import * as m from "src/paraglide/messages";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import TextAreaInput from "src/lib/UI/GUI/TextAreaInput.svelte";
    import CheckInput from "src/lib/UI/GUI/CheckInput.svelte";
    import type { triggerEffectV2 } from "@risuai/protocol/domain/triggers.ts";

    interface Props {
        editTrigger: triggerEffectV2;
    }

    let { editTrigger = $bindable() }: Props = $props();
</script>

{#if editTrigger.type === 'v2GetDisplayState'}
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />
{:else if editTrigger.type === 'v2SetDisplayState'}
    <span class="block text-textcolor">{m.triggerInputLabels_value()}</span>
    <SelectInput bind:value={editTrigger.valueType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.value} />
{:else if editTrigger.type === 'v2Wait'}
    <span class="block text-textcolor">{m.triggerInputLabels_value()}</span>
    <SelectInput bind:value={editTrigger.valueType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.value} />
{:else if editTrigger.type === 'v2GetRequestState'}
    <span class="block text-textcolor">{m.triggerInputLabels_index()}</span>
    <SelectInput bind:value={editTrigger.indexType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.index} />

    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />
{:else if editTrigger.type === 'v2GetRequestStateRole'}
    <span class="block text-textcolor">{m.triggerInputLabels_index()}</span>
    <SelectInput bind:value={editTrigger.indexType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.index} />

    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />
{:else if editTrigger.type === 'v2SetRequestState'}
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
{:else if editTrigger.type === 'v2SetRequestStateRole'}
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
{:else if editTrigger.type === 'v2GetRequestStateLength'}
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />
{:else if editTrigger.type === 'v2QuickSearchChat'}
    <span class="block text-textcolor">{m.value()}</span>
    <SelectInput bind:value={editTrigger.valueType}>
        <OptionInput value="value">{m.value()}</OptionInput>
        <OptionInput value="var">{m.var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.value} />

    <span class="block text-textcolor">{m.condition()}</span>
    <SelectInput bind:value={editTrigger.condition}>
        <OptionInput value="loose">loose</OptionInput>
        <OptionInput value="strict">strict</OptionInput>
        <OptionInput value="regex">regex</OptionInput>
    </SelectInput>

    <span class="block text-textcolor">{m.depth()}</span>
    <SelectInput bind:value={editTrigger.depthType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.depth} />

    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />
{:else if editTrigger.type === 'v2Tokenize'}
    <span class="block text-textcolor">{m.triggerInputLabels_value()}</span>
    <SelectInput bind:value={editTrigger.valueType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.value} />

    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />
{:else if editTrigger.type === 'v2GetAllLorebooks'}
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />
{:else if editTrigger.type === 'v2GetLorebookByName'}
    <span class="block text-textcolor">{m.triggerInputLabels_name()}</span>
    <SelectInput bind:value={editTrigger.nameType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.name} />
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />
{:else if editTrigger.type === 'v2GetLorebookByIndex'}
    <span class="block text-textcolor">{m.triggerInputLabels_index()}</span>
    <SelectInput bind:value={editTrigger.indexType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.index} />
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />
{:else if editTrigger.type === 'v2CreateLorebook'}
    <span class="block text-textcolor">{m.triggerInputLabels_name()}</span>
    <SelectInput bind:value={editTrigger.nameType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.name} />
    <span class="block text-textcolor">{m.triggerInputLabels_activationKeys()}</span>
    <SelectInput bind:value={editTrigger.keyType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.key} />
    <span class="block text-textcolor">{m.triggerInputLabels_prompt()}</span>
    <SelectInput bind:value={editTrigger.contentType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextAreaInput bind:value={editTrigger.content} />
    <span class="block text-textcolor">{m.triggerInputLabels_insertOrder()}</span>
    <SelectInput bind:value={editTrigger.insertOrderType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.insertOrder} />
{:else if editTrigger.type === 'v2ModifyLorebookByIndex'}
    <span class="block text-textcolor">{m.triggerInputLabels_index()}</span>
    <SelectInput bind:value={editTrigger.indexType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.index} />
    <span class="block text-textcolor">{m.triggerInputLabels_name()}</span>
    <SelectInput bind:value={editTrigger.nameType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.name} />
    <span class="block text-textcolor">{m.triggerInputLabels_activationKeys()}</span>
    <SelectInput bind:value={editTrigger.keyType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.key} />
    <span class="block text-textcolor">{m.triggerInputLabels_prompt()}</span>
    <SelectInput bind:value={editTrigger.contentType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextAreaInput bind:value={editTrigger.content} />
    <span class="block text-textcolor">{m.triggerInputLabels_insertOrder()}</span>
    <SelectInput bind:value={editTrigger.insertOrderType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.insertOrder} />
{:else if editTrigger.type === 'v2DeleteLorebookByIndex'}
    <span class="block text-textcolor">{m.triggerInputLabels_index()}</span>
    <SelectInput bind:value={editTrigger.indexType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.index} />
{:else if editTrigger.type === 'v2SetLorebookAlwaysActive'}
    <span class="block text-textcolor">{m.triggerInputLabels_index()}</span>
    <SelectInput bind:value={editTrigger.indexType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.index} />
    <CheckInput bind:check={editTrigger.value} name={m.triggerInputLabels_alwaysActive()} className="mt-4" />
{:else if editTrigger.type === 'v2UpdateChatAt'}
    <span class="block text-textcolor">{m.triggerInputLabels_index()}</span>
    <TextInput bind:value={editTrigger.index} />
{/if}

