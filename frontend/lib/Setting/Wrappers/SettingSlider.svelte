<script lang="ts">
    import type { SettingItem, SettingContext } from 'src/ts/setting/types';
    import { getLabel, getSettingValue, setSettingValue } from 'src/ts/setting/utils';
    import { untrack } from 'svelte';
    import SliderInput from 'src/lib/UI/GUI/SliderInput.svelte';
    import Help from 'src/lib/Others/Help.svelte';
    import { parseHelpKey } from './helpKey';

    interface Props {
        item: SettingItem;
        ctx: SettingContext;
    }

    let { item, ctx }: Props = $props();

    // Store ↔ control bridge: non-numeric stored values fall back to zero.
    // 스토어 ↔ 컨트롤 브리지: 숫자가 아닌 저장 값은 0으로 대체됩니다.
    let localValue = $derived.by<number>({
        get: () => {
            const value = getSettingValue(item, ctx);
            return typeof value === 'number' ? value : 0;
        },
        set: (value: number) => {
            untrack(() => {
                if (value !== getSettingValue(item, ctx)) {
                    setSettingValue(item, value, ctx);
                }
            });
        },
    });

    // Custom slider text: a function runs only when the local value is a number.
    // 커스텀 슬라이더 텍스트: 함수는 로컬 값이 숫자일 때만 실행됩니다.
    let customText = $derived.by<string | undefined>(() => {
        const custom = item.options?.customText;
        if (typeof custom === 'function') {
            return typeof localValue === 'number' ? custom(localValue) : undefined;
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
    bind:value={localValue}
/>