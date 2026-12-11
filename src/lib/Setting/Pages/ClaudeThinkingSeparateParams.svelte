<script lang="ts">

  import { presetStore } from "src/ts/stores/domain/presetStore.svelte";
import { language } from 'src/lang';
    import { settingsStore } from 'src/ts/stores/domain/settingsStore.svelte';
    import { getModelInfo } from 'src/ts/model/modellist';
    import { LLMFlags } from 'src/ts/model/types';
    import SliderInput from 'src/lib/UI/GUI/SliderInput.svelte';
    import SelectInput from 'src/lib/UI/GUI/SelectInput.svelte';
    import OptionInput from 'src/lib/UI/GUI/OptionInput.svelte';
    import type { SeparateParameters } from '../../../ts/storage/database/schema';

    type AuxModelKey = keyof typeof presetStore.state.seperateModels

    let {
        value = $bindable(),
        paramKey,
    }:{
        value: SeparateParameters
        paramKey?: string
    } = $props()

    const auxModelKeys: AuxModelKey[] = ['memory', 'emotion', 'translate', 'otherAx']

    let effectiveModel = $derived.by(() => {
        if (!paramKey) return presetStore.state.subModel
        if (auxModelKeys.includes(paramKey as AuxModelKey)) {
            if (presetStore.state.seperateModelsForAxModels) {
                return presetStore.state.seperateModels[paramKey as AuxModelKey] || presetStore.state.subModel
            }
            return presetStore.state.subModel
        }
        return paramKey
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
<span class="text-textcolor">{language.thinkingType ?? 'Thinking Mode'}</span>
<SelectInput bind:value={value.thinking_type}>
    <OptionInput value="off">Off</OptionInput>
    <OptionInput value="budget">Budget (Manual Tokens)</OptionInput>
    <OptionInput value="adaptive">Adaptive</OptionInput>
</SelectInput>
{/if}
{#if (hasClaudeThinking && value.thinking_type === 'budget') || hasGeminiThinkingTokens}
    <span class="text-textcolor">{language.thinkingTokens}</span>
    <SliderInput min={hasGeminiThinkingTokens ? -1 : 0} max={64000} marginBottom step={hasGeminiThinkingTokens ? 1 : 200} fixed={0} bind:value={value.thinking_tokens} disableable/>
{/if}
{#if hasClaudeThinking && value.thinking_type === 'adaptive'}
    <span class="text-textcolor">{language.adaptiveThinkingEffort ?? 'Adaptive Thinking Effort'}</span>
    <SelectInput bind:value={value.adaptive_thinking_effort}>
        {#each adaptiveThinkingEffortOptions as option}
            <OptionInput value={option.value}>{option.label}</OptionInput>
        {/each}
    </SelectInput>
{/if}
{#if value.deepseek_thinking_type !== undefined}
    <span class="text-textcolor">DeepSeek Thinking Mode</span>
    <SelectInput bind:value={value.deepseek_thinking_type}>
        <OptionInput value="off">Off</OptionInput>
        <OptionInput value="enabled">Enabled</OptionInput>
    </SelectInput>
{/if}
{#if value.deepseek_thinking_type === 'enabled'}
    <span class="text-textcolor">DeepSeek Reasoning Effort</span>
    <SelectInput bind:value={value.deepseek_reasoning_effort}>
        <OptionInput value="high">High</OptionInput>
        <OptionInput value="max">Max</OptionInput>
    </SelectInput>
{/if}
