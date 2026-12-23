<script lang="ts">
    import * as m from "src/paraglide/messages";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import TextAreaInput from "src/lib/UI/GUI/TextAreaInput.svelte";
    import CheckInput from "src/lib/UI/GUI/CheckInput.svelte";
    import type { triggerEffectV2, triggerscript } from "@risuai/protocol/domain/triggers.ts";

    interface Props {
        editTrigger: triggerEffectV2;
        value: triggerscript[];
        addElse: boolean;
    }

    let { editTrigger = $bindable(), value, addElse = $bindable() }: Props = $props();

    function handleConditionChange(event: Event & { currentTarget: EventTarget & HTMLSelectElement }): void {
        if (editTrigger.type === 'v2IfAdvanced' && event.currentTarget.value === '≡') {
            editTrigger.condition = '≡';
            editTrigger.target = 'true';
            editTrigger.targetType = 'value';
        }
    }
</script>

{#if editTrigger.type === 'v2SetVar'}
    <span class="block text-textcolor">{m.triggerInputLabels_varName()}</span>
    <TextInput bind:value={editTrigger.var} />
    <span class="block text-textcolor">{m.triggerInputLabels_operator()}</span>
    <SelectInput bind:value={editTrigger.operator}>
        <OptionInput value="=">{m.triggerInputLabels_operatorSet()}</OptionInput>
        <OptionInput value="+=">{m.triggerInputLabels_operatorAdd()}</OptionInput>
        <OptionInput value="-=">{m.triggerInputLabels_operatorSubtract()}</OptionInput>
        <OptionInput value="*=">{m.triggerInputLabels_operatorMultiply()}</OptionInput>
        <OptionInput value="/=">{m.triggerInputLabels_operatorDivide()}</OptionInput>
        <OptionInput value="%=">{m.triggerInputLabels_operatorModulo()}</OptionInput>
    </SelectInput>
    <span class="block text-textcolor">{m.triggerInputLabels_value()}</span>
    <SelectInput bind:value={editTrigger.valueType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextAreaInput highlight bind:value={editTrigger.value} />
{:else if editTrigger.type === 'v2If' || editTrigger.type === 'v2IfAdvanced'}
    
    <span class="block text-textcolor">{editTrigger.type === 'v2If' ? m.triggerInputLabels_varName() : 'A'}</span>
    {#if editTrigger.type === 'v2IfAdvanced'}
        <SelectInput bind:value={editTrigger.sourceType}>
            <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
            <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
        </SelectInput>
    {/if}
    <TextInput bind:value={editTrigger.source} />

    <span class="block text text-textcolor">{m.triggerInputLabels_condition()}</span>
    <SelectInput bind:value={editTrigger.condition} onchange={handleConditionChange}>
        <OptionInput value="=">{m.triggerInputLabels_conditionEqual()}</OptionInput>
        <OptionInput value="!=">{m.triggerInputLabels_conditionNotEqual()}</OptionInput>
        <OptionInput value=">">{m.triggerInputLabels_conditionGreater()}</OptionInput>
        <OptionInput value="<">{m.triggerInputLabels_conditionLess()}</OptionInput>
        <OptionInput value=">=">{m.triggerInputLabels_conditionGreaterEqual()}</OptionInput>
        <OptionInput value="<=">{m.triggerInputLabels_conditionLessEqual()}</OptionInput>
        {#if editTrigger.type === 'v2IfAdvanced'}
            <OptionInput value="≒">{m.triggerInputLabels_conditionSimilar()}</OptionInput>
            <OptionInput value="∋">{m.triggerInputLabels_conditionContains()}</OptionInput>
            <OptionInput value="∈">{m.triggerInputLabels_conditionIn()}</OptionInput>
            <OptionInput value="∌">{m.triggerInputLabels_conditionNotContains()}</OptionInput>
            <OptionInput value="∉">{m.triggerInputLabels_conditionNotIn()}</OptionInput>
            <OptionInput value="≡">{m.triggerInputLabels_conditionTruthy()}</OptionInput>
        {/if}
    </SelectInput>

    <span class="block text-textcolor">{editTrigger.type === 'v2If' ? m.triggerInputLabels_value() : 'B'}</span>
    {#if editTrigger.condition === '≡'}
        <SelectInput bind:value={editTrigger.target}>
            <OptionInput value="true">{m.triggerInputLabels_boolTrue()}</OptionInput>
            <OptionInput value="false">{m.triggerInputLabels_boolFalse()}</OptionInput>
            <OptionInput value="null">{m.triggerInputLabels_boolNull()}</OptionInput>
        </SelectInput>
    {:else}
        <SelectInput bind:value={editTrigger.targetType}>
            <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
            <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
        </SelectInput>
        <TextInput bind:value={editTrigger.target} />
    {/if}

    <CheckInput bind:check={addElse} name={m.triggerInputLabels_addElse()} className="mt-4"/>
{:else if editTrigger.type === 'v2RunTrigger'}
    <span class="block text-textcolor">{m.triggerInputLabels_trigger()}</span>
    <SelectInput bind:value={editTrigger.target}>
        {#each value as trigger, i (i)}
            {#if i === 0}
                <!-- Header, skip the first trigger -->
            {:else}
                <OptionInput value={trigger.comment}>{trigger.comment || 'Unnamed Trigger'}</OptionInput>
            {/if}
        {/each}
    </SelectInput>
{:else if editTrigger.type === 'v2ConsoleLog'}
    <span class="block text-textcolor">{m.triggerInputLabels_value()}</span>
    <SelectInput bind:value={editTrigger.sourceType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.source} />

{:else if editTrigger.type === 'v2ShowAlert'}
    <span>{m.triggerInputLabels_alertContent()}</span>
    <SelectInput bind:value={editTrigger.valueType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.value} />

{:else if editTrigger.type === 'v2RunLLM'}
    <span>{m.triggerInputLabels_prompt()}</span>
    <SelectInput bind:value={editTrigger.valueType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextAreaInput highlight bind:value={editTrigger.value} />

    <span>{m.triggerInputLabels_model()}</span>
    <SelectInput bind:value={editTrigger.model}>
        <OptionInput value="model">{m.triggerInputLabels_modelMain()}</OptionInput>
        <OptionInput value="submodel">{m.triggerInputLabels_modelSub()}</OptionInput>
    </SelectInput>

    <CheckInput bind:check={editTrigger.streaming} name={m.streaming()}/>

    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />

{:else if editTrigger.type === 'v2CheckSimilarity'}
    <span>{m.triggerInputLabels_source()}</span>
    <SelectInput bind:value={editTrigger.sourceType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.source} />
    <span>{m.triggerInputLabels_value()}</span>
    <SelectInput bind:value={editTrigger.valueType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.value} />
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />
{:else if editTrigger.type === 'v2CutChat'}
    <span>{m.triggerInputLabels_start()}</span>
    <SelectInput bind:value={editTrigger.startType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.start} />
    <span>{m.triggerInputLabels_end()}</span>
    <SelectInput bind:value={editTrigger.endType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.end} />
    
{:else if editTrigger.type === 'v2Command'}
    <span>{m.triggerInputLabels_cmd()}</span>
    <SelectInput bind:value={editTrigger.valueType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.value} />

{:else if editTrigger.type === 'v2SystemPrompt'}
    <span>{m.triggerInputLabels_location()}</span>
    <SelectInput bind:value={editTrigger.location}>
        <OptionInput value="start">{m.triggerInputLabels_sysStart()}</OptionInput>
        <OptionInput value="historyend">{m.triggerInputLabels_sysHistoryEnd()}</OptionInput>
        <OptionInput value="promptend">{m.triggerInputLabels_sysPromptEnd()}</OptionInput>
    </SelectInput>
    <span>{m.triggerInputLabels_value()}</span>
    <SelectInput bind:value={editTrigger.valueType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextAreaInput highlight bind:value={editTrigger.value} />

{:else if editTrigger.type === 'v2Impersonate'}
    <span>{m.triggerInputLabels_role()}</span>
    <SelectInput bind:value={editTrigger.role}>
        <OptionInput value="user">{m.triggerInputLabels_roleUser()}</OptionInput>
        <OptionInput value="char">{m.triggerInputLabels_roleChar()}</OptionInput>
    </SelectInput>
    <span>{m.triggerInputLabels_value()}</span>
    <SelectInput bind:value={editTrigger.valueType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextAreaInput highlight bind:value={editTrigger.value} />

{:else if editTrigger.type === 'v2ModifyChat'}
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
    <TextAreaInput highlight bind:value={editTrigger.value} />
{:else if editTrigger.type === 'v2LoopNTimes'}
    <span>{m.triggerInputLabels_value()}</span>
    <SelectInput bind:value={editTrigger.valueType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.value} />
{:else if editTrigger.type === 'v2GetLastMessage'}
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />

{:else if editTrigger.type === 'v2GetMessageAtIndex'}
    <span class="block text-textcolor">{m.triggerInputLabels_index()}</span>
    <SelectInput bind:value={editTrigger.indexType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.index} />
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />

{:else if editTrigger.type === 'v2GetMessageCount'}
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />

{:else if editTrigger.type === 'v2ModifyLorebook'}
    <span class="block text-textcolor">{m.triggerInputLabels_target()}</span>
    <SelectInput bind:value={editTrigger.targetType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.target} />
    <span class="block text-textcolor">{m.triggerInputLabels_value()}</span>
    <SelectInput bind:value={editTrigger.valueType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.value} />

{:else if editTrigger.type === 'v2GetLorebook'}
    <span class="block text-textcolor">{m.triggerInputLabels_target()}</span>
    <SelectInput bind:value={editTrigger.targetType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.target} />
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />

{:else if editTrigger.type === 'v2GetLorebookCountNew'}
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />

{:else if editTrigger.type === 'v2GetLorebookEntry'}
    <span class="block text-textcolor">{m.triggerInputLabels_index()}</span>
    <SelectInput bind:value={editTrigger.indexType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.index} />
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />

{:else if editTrigger.type === 'v2SetLorebookActivation'}
    <span class="block text-textcolor">{m.triggerInputLabels_index()}</span>
    <SelectInput bind:value={editTrigger.indexType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.index} />
    <CheckInput bind:check={editTrigger.value} name={m.triggerInputLabels_alwaysActive()} className="mt-4" />
{:else if editTrigger.type === 'v2GetLorebookIndexViaName'}
    <span class="block text-textcolor">{m.triggerInputLabels_name()}</span>
    <SelectInput bind:value={editTrigger.nameType}>
        <OptionInput value="value">{m.triggerInputLabels_value()}</OptionInput>
        <OptionInput value="var">{m.triggerInputLabels_var()}</OptionInput>
    </SelectInput>
    <TextInput bind:value={editTrigger.name} />
    <span class="block text-textcolor">{m.triggerInputLabels_outputVar()}</span>
    <TextInput bind:value={editTrigger.outputVar} />
{/if}

