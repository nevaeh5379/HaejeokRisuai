<script lang="ts">
    import type { SettingItem, SettingContext } from 'src/ts/setting/types';
    import { getLabel, getSettingValue, setSettingValue } from 'src/ts/setting/utils';
    import Check from 'src/lib/UI/GUI/CheckInput.svelte';
    import Help from 'src/lib/Others/Help.svelte';
    import { parseHelpKey } from './helpKey';

    interface Props {
        item: SettingItem;
        ctx: SettingContext;
    }

    let { item, ctx }: Props = $props();
</script>

<div class="flex items-center {item.classes ?? 'mt-2'}">
    <Check
        check={getSettingValue(item, ctx) === true}
        onChange={(nextValue: boolean) => {
            void setSettingValue(item, nextValue, ctx);
        }}
        name={getLabel(item)}
    >
        {#if item.showExperimental}<Help key="experimental"/>{/if}
        {#if item.helpKey}<Help key={parseHelpKey(item.helpKey)} unrecommended={item.helpUnrecommended ?? false}/>{/if}
    </Check>
</div>