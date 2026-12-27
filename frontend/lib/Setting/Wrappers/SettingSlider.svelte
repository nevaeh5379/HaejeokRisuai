<script lang="ts">
    import type { SettingItem, SettingContext } from 'src/ts/setting/types';
    import { getLabel, getSettingValue } from 'src/ts/setting/utils';
    import { createSettingInput } from './settingInput.svelte';
    import SliderInput from 'src/lib/UI/GUI/SliderInput.svelte';
    import Help from 'src/lib/Others/Help.svelte';
    import { parseHelpKey } from './helpKey';

    interface Props {
        item: SettingItem;
        ctx: SettingContext;
    }

    let { item, ctx }: Props = $props();

    /**
     * Reads the persisted numeric setting value, falling back to zero.
     * 저장된 숫자 설정 값을 읽으며, 숫자가 아니면 0을 반환함.
     */
    function getPersistedValue(): number {
        const value = getSettingValue(item, ctx);
        return typeof value === 'number' ? value : 0;
    }

    const input = createSettingInput(getPersistedValue, () => ctx, () => item);
    function setLocalValue(value: number | null | undefined): void {
        if (typeof value === 'number' && Number.isFinite(value)) input.set(value);
    }
    // Custom slider text: a function runs with the current numeric setting value.
    // 커스텀 슬라이더 텍스트: 함수는 현재 숫자 설정 값으로 실행됨.
    let customText = $derived.by<string | undefined>(() => {
        const custom = item.options?.customText;
        if (typeof custom === 'function') {
            return custom(input.get());
        }
        return custom;
    });
</script>

<span class="text-textcolor {item.classes ?? ''}">
    {getLabel(item)}
    {#if item.helpKey}<Help key={parseHelpKey(item.helpKey)}/>{/if}
</span>
<SliderInput 
    marginBottom={true}
    min={item.options?.min} 
    max={item.options?.max}
    step={item.options?.step}
    fixed={item.options?.fixed}
    multiple={item.options?.multiple}
    disableable={item.options?.disableable}
    {customText}
    bind:value={input.get, setLocalValue}
/>