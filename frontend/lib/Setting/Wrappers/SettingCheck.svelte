<script lang="ts">
    import type { SettingItem, SettingContext } from 'src/ts/setting/types';
    import { getLabel, getSettingValue, setSettingValue } from 'src/ts/setting/utils';
    import { untrack } from 'svelte';
    import Check from 'src/lib/UI/GUI/CheckInput.svelte';
    import Help from 'src/lib/Others/Help.svelte';
    import { parseHelpKey } from './helpKey';

    interface Props {
        item: SettingItem;
        ctx: SettingContext;
    }

    let { item, ctx }: Props = $props();

    let pendingValue = $state<boolean | undefined>(undefined);
    let inFlightWrites = 0;

    $effect(() => {
        const stored = getSettingValue(item, ctx) === true;
        if (inFlightWrites === 0 && pendingValue !== undefined && pendingValue === stored) {
            pendingValue = undefined;
        }
    });

    /**
     * Reads the current boolean setting value for the checkbox binding.
     * Always returns a concrete boolean so Svelte 5 checkbox binding never
     * writes `false` back to storage when a newly added key is undefined.
     * 체크박스 바인딩을 위한 현재 불리언 설정 값을 읽음.
     * 새로 추가된 키가 undefined일 때 Svelte 5 체크박스 바인딩이 `false`를
     * 저장소에 덮어쓰지 않도록 항상 구체적인 불리언 값을 반환함.
     */
    function getLocalValue(): boolean {
        if (pendingValue !== undefined) return pendingValue;
        return getSettingValue(item, ctx) === true;
    }

    /**
     * Persists a changed boolean value back to the setting store.
     * 변경된 불리언 값을 설정 스토어에 저장함.
     */
    function setLocalValue(value: boolean | undefined): void {
        const nextValue = value === true;
        untrack(() => {
            const currentValue =
                pendingValue !== undefined
                    ? pendingValue
                    : getSettingValue(item, ctx) === true;
            if (nextValue === currentValue) return;
            pendingValue = nextValue;
            inFlightWrites += 1;
            void setSettingValue(item, nextValue, ctx).finally(() => {
                inFlightWrites -= 1;
                if (inFlightWrites === 0 && getSettingValue(item, ctx) === true === pendingValue) {
                    pendingValue = undefined;
                }
            });
        });
    }
</script>

<div class="flex items-center {item.classes ?? 'mt-2'}">
    <Check bind:check={getLocalValue, setLocalValue} name={getLabel(item)} >
        {#if item.showExperimental}<Help key="experimental"/>{/if}
        {#if item.helpKey}<Help key={parseHelpKey(item.helpKey)} unrecommended={item.helpUnrecommended ?? false}/>{/if}
    </Check>
</div>