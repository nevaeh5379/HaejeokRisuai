<script lang="ts">
    import type { SettingItem, SettingContext } from 'src/ts/setting/types';
    import { getLabel, getSettingValue, setSettingValue } from 'src/ts/setting/utils';
    import { untrack } from 'svelte';
    import SelectInput from 'src/lib/UI/GUI/SelectInput.svelte';
    import OptionInput from 'src/lib/UI/GUI/OptionInput.svelte';
    import Help from 'src/lib/Others/Help.svelte';
    import { getMessageByKey } from 'src/lang/dynamic';
    import { parseHelpKey } from './helpKey';

    interface Props {
        item: SettingItem;
        ctx: SettingContext;
    }

    let { item, ctx }: Props = $props();

    // Process options to support labelKey translation and conditional rendering
    // labelKey 번역과 조건부 렌더링을 지원하도록 옵션을 처리합니다
    let processedOptions = $derived((item.options?.selectOptions ?? []).filter(opt => !opt.condition || opt.condition(ctx)));

    // Store ↔ control bridge: values outside string/number fall back to the first option.
    // 스토어 ↔ 컨트롤 브리지: 문자열/숫자가 아닌 값은 첫 옵션으로 대체됩니다.
    let localValue = $derived.by<string | number>({
        get: () => {
            const value = getSettingValue(item, ctx);
            if (typeof value === 'string' || typeof value === 'number') return value;
            if (processedOptions.length > 0) return processedOptions[0].value;
            return '';
        },
        set: (value: string | number) => {
            untrack(() => {
                if (value !== getSettingValue(item, ctx)) {
                    setSettingValue(item, value, ctx);
                }
            });
        },
    });

    // Reset value if current selection becomes hidden
    // 현재 선택이 숨겨지면 값을 재설정합니다
    $effect(() => {
        const currentValue = untrack(() => localValue);
        if (processedOptions.length === 0) return;
        if (processedOptions.some(opt => opt.value === currentValue)) return;
        localValue = processedOptions[processedOptions.length - 1].value;
    });
</script>

<span class="text-textcolor {item.classes ?? 'mt-4'}">
    {getLabel(item)}
    {#if item.helpKey}<Help key={parseHelpKey(item.helpKey)}/>{/if}
</span>
<SelectInput bind:value={localValue}>
    {#each processedOptions as opt (opt.value)}
        <OptionInput value={opt.value}>
            {opt.labelKey ? (getMessageByKey(opt.labelKey) ?? opt.label) : opt.label}
        </OptionInput>
    {/each}
</SelectInput>