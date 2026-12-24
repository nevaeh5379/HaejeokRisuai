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

    /**
     * Reads the current boolean setting value for the checkbox binding.
     * 체크박스 바인딩을 위한 현재 불리언 설정 값을 읽음.
     */
    function getLocalValue(): boolean | undefined {
        const value = getSettingValue(item, ctx);
        return typeof value === 'boolean' ? value : undefined;
    }

    /**
     * Persists a changed boolean value back to the setting store.
     * 변경된 불리언 값을 설정 스토어에 저장함.
     */
    function setLocalValue(value: boolean | undefined): void {
        untrack(() => {
            if (value !== getSettingValue(item, ctx)) {
                void setSettingValue(item, value, ctx);
            }
        });
    }
</script>

<div class="flex items-center {item.classes ?? 'mt-2'}">
    <Check bind:check={getLocalValue, setLocalValue} name={getLabel(item)} >
        {#if item.showExperimental}<Help key="experimental"/>{/if}
        {#if item.helpKey}<Help key={parseHelpKey(item.helpKey)} unrecommended={item.helpUnrecommended ?? false}/>{/if}
    </Check>
</div>