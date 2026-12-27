<script lang="ts">
    import type { SettingItem, SettingContext } from 'src/ts/setting/types';
    import { getLabel, getSettingValue } from 'src/ts/setting/utils';
    import { createSettingInput } from './settingInput.svelte';
    import NumberInput from 'src/lib/UI/GUI/NumberInput.svelte';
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
    bind:value={input.get, setLocalValue}
/>