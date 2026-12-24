<script lang="ts">
    import type { SettingItem, SettingContext } from 'src/ts/setting/types';
    import { getLabel, getSettingValue, setSettingValue } from 'src/ts/setting/utils';
    import { untrack } from 'svelte';
    import NumberInput from 'src/lib/UI/GUI/NumberInput.svelte';
    import Help from 'src/lib/Others/Help.svelte';
    import { parseHelpKey } from './helpKey';

    interface Props {
        item: SettingItem;
        ctx: SettingContext;
    }

    let { item, ctx }: Props = $props();

    /**
     * Reads the current numeric setting value, falling back to zero.
     * 현재 숫자 설정 값을 읽으며, 숫자가 아니면 0을 반환함.
     */
    function getLocalValue(): number {
        const value = getSettingValue(item, ctx);
        return typeof value === 'number' ? value : 0;
    }

    /**
     * Persists a changed numeric value back to the setting store.
     * 변경된 숫자 값을 설정 스토어에 저장함.
     */
    function setLocalValue(value: number): void {
        untrack(() => {
            if (value !== getSettingValue(item, ctx)) {
                void setSettingValue(item, value, ctx);
            }
        });
    }
</script>

<span class="text-textcolor {item.classes ?? ''}">
    {getLabel(item)}
    {#if item.helpKey}<Help key={parseHelpKey(item.helpKey)}/>{/if}
</span>
<NumberInput
    marginBottom={true}
    size="sm"
    min={item.options?.min}
    max={item.options?.max}
    bind:value={getLocalValue, setLocalValue}
/>