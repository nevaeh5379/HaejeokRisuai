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

    // Store ↔ control bridge: reads narrow the stored boolean, writes persist it.
    // 스토어 ↔ 컨트롤 브리지: 읽기는 저장된 불리언을 좁히고, 쓰기는 저장합니다.
    let localValue = $derived.by<boolean | undefined>({
        get: () => {
            const value = getSettingValue(item, ctx);
            return typeof value === 'boolean' ? value : undefined;
        },
        set: (value: boolean | undefined) => {
            untrack(() => {
                if (value !== getSettingValue(item, ctx)) {
                    setSettingValue(item, value, ctx);
                }
            });
        },
    });
</script>

<div class="flex items-center {item.classes ?? 'mt-2'}">
    <Check bind:check={localValue} name={getLabel(item)} >
        {#if item.showExperimental}<Help key="experimental"/>{/if}
        {#if item.helpKey}<Help key={parseHelpKey(item.helpKey)} unrecommended={item.helpUnrecommended ?? false}/>{/if}
    </Check>
</div>