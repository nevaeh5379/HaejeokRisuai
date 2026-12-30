<script lang="ts">

  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import * as m from "src/paraglide/messages";
    
    import { getModelInfo } from 'src/ts/model/modellist';
    import { LLMFlags } from 'src/ts/model/types';
    import SliderInput from 'src/lib/UI/GUI/SliderInput.svelte';
    import SelectInput from 'src/lib/UI/GUI/SelectInput.svelte';
    import OptionInput from 'src/lib/UI/GUI/OptionInput.svelte';
import type { SeparateParameters } from "@risuai/protocol/domain/database.ts";

    type AuxModelKey = 'memory' | 'emotion' | 'translate' | 'otherAx'

    const activePresetQuery = createSqlQuery({
        domains: ["preset"],
        query: async () => {
            const sql = await getSqlStorage();
            const active = await sql.preset.active.get();
            const first = (await sql.preset.list({ offset: 0, limit: 1 })).at(0);
            const targetId = active?.id ?? first?.id ?? null;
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
            if (next === 'low' || next === 'high' || next === 'max') {
                value.deepseek_reasoning_effort = next
            }
        },
    }

    /**
     * Returns the auxiliary model key matching a parameter key, or `null`.
     * 매개변수 키와 일치하는 보조 모델 키를 반환하거나, 없으면 `null`을 반환함.
     *
     * @param key - Parameter key to match. 일치시킬 매개변수 키.
     * @returns Matched auxiliary model key, or `null` when there is none. 일치한 보조 모델 키, 없으면 `null`.
     */
    function auxModelForKey(key: string): AuxModelKey | null {
        switch (key) {
            case 'memory':
                return 'memory'
            case 'emotion':
                return 'emotion'
            case 'translate':
                return 'translate'
            case 'otherAx':
                return 'otherAx'
            default:
                return null
        }
    }

    let effectiveModel = $derived.by(() => {
        const preset = activePreset
        if (!preset) return ''
        if (!paramKey) return preset.subModel
        const auxModel = auxModelForKey(paramKey)
        if (auxModel === null) return paramKey
        if (!preset.seperateModelsForAxModels) return preset.subModel
        return preset.seperateModels[auxModel] || preset.subModel
    })
    let modelInfo = $derived(getModelInfo(effectiveModel))

    let hasXHighEffort = $derived(modelInfo.flags.includes(LLMFlags.claudeXHighEffort))
    let hasClaudeThinking = $derived(
        modelInfo.flags.includes(LLMFlags.claudeThinking) ||
        modelInfo.flags.includes(LLMFlags.claudeAdaptiveThinking)
    )
    let hasGeminiThinkingTokens = $derived(
        !hasClaudeThinking &&
        modelInfo.flags.includes(LLMFlags.geminiThinking) &&
        modelInfo.parameters.includes('thinking_tokens')
    )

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

{#if hasClaudeThinking}
<span class="text-textcolor">{m.thinkingType()}</span>
<SelectInput bind:value={thinkingTypeBinding.value}>
    <OptionInput value="off">Off</OptionInput>
    <OptionInput value="budget">Budget (Manual Tokens)</OptionInput>
    <OptionInput value="adaptive">Adaptive</OptionInput>
</SelectInput>
{/if}
{#if (hasClaudeThinking && value.thinking_type === 'budget') || hasGeminiThinkingTokens}
    <span class="text-textcolor">{m.thinkingTokens()}</span>
    <SliderInput min={hasGeminiThinkingTokens ? -1 : 0} max={64000} marginBottom step={hasGeminiThinkingTokens ? 1 : 200} fixed={0} bind:value={thinkingTokensBinding.value} disableable/>
{/if}
{#if hasClaudeThinking && value.thinking_type === 'adaptive'}
    <span class="text-textcolor">{m.adaptiveThinkingEffort()}</span>
    <SelectInput bind:value={adaptiveThinkingEffortBinding.value}>
        {#each adaptiveThinkingEffortOptions as option (option.value)}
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
        <OptionInput value="low">Low</OptionInput>
        <OptionInput value="high">High</OptionInput>
        <OptionInput value="max">Max</OptionInput>
    </SelectInput>
{/if}
