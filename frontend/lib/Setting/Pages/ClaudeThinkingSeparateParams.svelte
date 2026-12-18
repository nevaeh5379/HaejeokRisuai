<script lang="ts">

  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import { language } from 'src/lang';
    
    import { getModelInfo } from 'src/ts/model/modellist';
    import { LLMFlags } from 'src/ts/model/types';
    import SliderInput from 'src/lib/UI/GUI/SliderInput.svelte';
    import SelectInput from 'src/lib/UI/GUI/SelectInput.svelte';
    import OptionInput from 'src/lib/UI/GUI/OptionInput.svelte';
import type { SeparateParameters } from "@risuai/protocol/domain/database.ts";

    const auxModelKeys = ['memory', 'emotion', 'translate', 'otherAx'] as const
    type AuxModelKey = typeof auxModelKeys[number]

    const activePresetQuery = createSqlQuery({
        domains: ["preset"],
        query: async () => {
            const sql = await getSqlStorage();
            const active = await sql.preset.active.get();
            const targetId = active?.id ?? (await sql.preset.list({ offset: 0, limit: 1 }))[0]?.id ?? null;
            if (!targetId) return null;
            const fields = await sql.preset.read(
                targetId,
                "subModel",
                "seperateModelsForAxModels",
                "seperateModels",
            );
            return { ...fields, id: targetId };
        },
    })
    const activePreset = $derived(activePresetQuery.data)

    let {
        value = $bindable(),
        paramKey,
    }:{
        value: SeparateParameters
        paramKey?: string
    } = $props()

    const thinkingTypeBinding = {
        get value(): string | number {
            return value.thinking_type ?? 'off'
        },
        set value(next: string | number) {
            if (next === 'off' || next === 'budget' || next === 'adaptive') {
                value.thinking_type = next
            }
        },
    }
    const thinkingTokensBinding = {
        get value(): number {
            return value.thinking_tokens ?? -1000
        },
        set value(next: number) {
            value.thinking_tokens = next
        },
    }
    const adaptiveThinkingEffortBinding = {
        get value(): string | number {
            return value.adaptive_thinking_effort ?? 'high'
        },
        set value(next: string | number) {
            if (next === 'low' || next === 'medium' || next === 'high' || next === 'xhigh' || next === 'max') {
                value.adaptive_thinking_effort = next
            }
        },
    }
    const deepseekThinkingTypeBinding = {
        get value(): string | number {
            return value.deepseek_thinking_type ?? 'off'
        },
        set value(next: string | number) {
            if (next === 'off' || next === 'enabled') {
                value.deepseek_thinking_type = next
            }
        },
    }
    const deepseekReasoningEffortBinding = {
        get value(): string | number {
            return value.deepseek_reasoning_effort ?? 'high'
        },
        set value(next: string | number) {
            if (next === 'high' || next === 'max') {
                value.deepseek_reasoning_effort = next
            }
        },
    }

    let effectiveModel = $derived.by(() => {
        const preset = activePreset
        if (!preset) return ''
        if (!paramKey) return preset.subModel
        if (auxModelKeys.includes(paramKey as AuxModelKey)) {
            if (preset.seperateModelsForAxModels) {
                return preset.seperateModels[paramKey as AuxModelKey] || preset.subModel
            }
            return preset.subModel
        }
        return paramKey
    })
    let modelInfo = $derived(getModelInfo(effectiveModel))

    let hasXHighEffort = $derived(modelInfo.flags.includes(LLMFlags.claudeXHighEffort))

    let adaptiveThinkingEffortOptions = $derived([
        { value: 'low', label: 'Low' },
        { value: 'medium', label: 'Medium' },
        { value: 'high', label: 'High' },
        ...(hasXHighEffort ? [{ value: 'xhigh', label: 'XHigh' }] : []),
        { value: 'max', label: 'Max' },
    ])

    $effect(() => {
        if (value.adaptive_thinking_effort === 'xhigh' && !hasXHighEffort) {
            value.adaptive_thinking_effort = 'high'
        }
    })
</script>

<span class="text-textcolor">{language.thinkingType ?? 'Thinking Mode'}</span>
<SelectInput bind:value={thinkingTypeBinding.value}>
    <OptionInput value="off">Off</OptionInput>
    <OptionInput value="budget">Budget (Manual Tokens)</OptionInput>
    <OptionInput value="adaptive">Adaptive</OptionInput>
</SelectInput>
{#if value.thinking_type === 'budget'}
    <span class="text-textcolor">{language.thinkingTokens}</span>
    <SliderInput min={0} max={64000} marginBottom step={200} fixed={0} bind:value={thinkingTokensBinding.value} disableable/>
{/if}
{#if value.thinking_type === 'adaptive'}
    <span class="text-textcolor">{language.adaptiveThinkingEffort ?? 'Adaptive Thinking Effort'}</span>
    <SelectInput bind:value={adaptiveThinkingEffortBinding.value}>
        {#each adaptiveThinkingEffortOptions as option}
            <OptionInput value={option.value}>{option.label}</OptionInput>
        {/each}
    </SelectInput>
{/if}
{#if value.deepseek_thinking_type !== undefined}
    <span class="text-textcolor">DeepSeek Thinking Mode</span>
    <SelectInput bind:value={deepseekThinkingTypeBinding.value}>
        <OptionInput value="off">Off</OptionInput>
        <OptionInput value="enabled">Enabled</OptionInput>
    </SelectInput>
{/if}
{#if value.deepseek_thinking_type === 'enabled'}
    <span class="text-textcolor">DeepSeek Reasoning Effort</span>
    <SelectInput bind:value={deepseekReasoningEffortBinding.value}>
        <OptionInput value="high">High</OptionInput>
        <OptionInput value="max">Max</OptionInput>
    </SelectInput>
{/if}
