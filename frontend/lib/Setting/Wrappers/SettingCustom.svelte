<script lang="ts">
    import type { SettingItem } from 'src/ts/setting/types';
    import { customComponents } from 'src/ts/setting/customComponents';
    import NullableTextColorToggle from 'src/lib/Setting/Pages/Display/NullableTextColorToggle.svelte';

    interface Props {
        item: SettingItem;
    }

    let { item }: Props = $props();
</script>

{#if item.componentId === 'NullableTextColorToggle'}
    {#if item.componentProps}
        <NullableTextColorToggle {...item.componentProps} />
    {/if}
{:else if item.componentId}
    {@const CustomComponent = customComponents[item.componentId]}
    <CustomComponent />
{/if}
