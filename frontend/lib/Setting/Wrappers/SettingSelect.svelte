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

    /**
     * Reads the current selection value, falling back to the first option.
     * 현재 선택 값을 읽으며, 문자열이나 숫자가 아니면 첫 옵션으로 대체함.
     */
    function getLocalValue(): string | number {
        const value = getSettingValue(item, ctx);
        if (typeof value === 'string' || typeof value === 'number') return value;
        if (processedOptions.length > 0) return processedOptions[0].value;
        return '';
    }

    /**
     * Persists a changed selection value back to the setting store.
     * 변경된 선택 값을 설정 스토어에 저장함.
     */
    function setLocalValue(value: string | number): void {
        untrack(() => {
            if (value !== getSettingValue(item, ctx)) {
                setSettingValue(item, value, ctx);
            }
        });
    }

    // Reset value if current selection becomes hidden
    // 현재 선택이 숨겨지면 값을 재설정함
    $effect(() => {
        const currentValue = untrack(() => getLocalValue());
        if (processedOptions.length === 0) return;
        if (processedOptions.some(opt => opt.value === currentValue)) return;
        setLocalValue(processedOptions[processedOptions.length - 1].value);
    });
</script>

<span class="text-textcolor {item.classes ?? 'mt-4'}">
    {getLabel(item)}
    {#if item.helpKey}<Help key={parseHelpKey(item.helpKey)}/>{/if}
</span>
<SelectInput bind:value={getLocalValue, setLocalValue}>
    {#each processedOptions as opt (opt.value)}
        <OptionInput value={opt.value}>
            {opt.labelKey ? (getMessageByKey(opt.labelKey) ?? opt.label) : opt.label}
        </OptionInput>
    {/each}
</SelectInput>