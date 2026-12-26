<script lang="ts">
    import type { SettingItem, SettingContext } from 'src/ts/setting/types';
    import { getLabel, getSettingValue, setSettingValue, UNINITIALIZED } from 'src/ts/setting/utils';
    import { untrack } from 'svelte';
    import NumberInput from 'src/lib/UI/GUI/NumberInput.svelte';
    import Help from 'src/lib/Others/Help.svelte';
    import { parseHelpKey } from './helpKey';

    interface Props {
        item: SettingItem;
        ctx: SettingContext;
    }

    let { item, ctx }: Props = $props();

    let pendingValue = $state<number | typeof UNINITIALIZED>(UNINITIALIZED);
    let inFlightWrites = 0;

    /**
     * Reads the persisted numeric setting value, falling back to zero.
     * 저장된 숫자 설정 값을 읽으며, 숫자가 아니면 0을 반환함.
     */
    function getPersistedValue(): number {
        const value = getSettingValue(item, ctx);
        return typeof value === 'number' ? value : 0;
    }

    /**
     * Reads the current numeric setting value, preferring an in-flight edit.
     * 현재 숫자 설정 값을 읽으며, 진행 중인 편집 값을 우선함.
     */
    function getLocalValue(): number {
        if (pendingValue !== UNINITIALIZED) return pendingValue;
        return getPersistedValue();
    }

    /**
     * Persists a changed finite numeric value back to the setting store.
     * 변경된 유한 숫자 값을 설정 스토어에 저장함.
     */
    function setLocalValue(value: number | null | undefined): void {
        if (typeof value !== 'number' || !Number.isFinite(value)) return;
        untrack(() => {
            if (value === getLocalValue()) return;
            pendingValue = value;
            inFlightWrites += 1;
            void setSettingValue(item, value, ctx)
                .catch(() => {
                    if (pendingValue === value) {
                        pendingValue = UNINITIALIZED;
                    }
                })
                .finally(() => {
                    inFlightWrites -= 1;
                    if (
                        inFlightWrites === 0 &&
                        pendingValue !== UNINITIALIZED &&
                        getPersistedValue() === pendingValue
                    ) {
                        pendingValue = UNINITIALIZED;
                    }
                });
        });
    }

    $effect(() => {
        const persisted = getPersistedValue();
        if (inFlightWrites === 0 && pendingValue !== UNINITIALIZED && persisted === pendingValue) {
            pendingValue = UNINITIALIZED;
        }
    });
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