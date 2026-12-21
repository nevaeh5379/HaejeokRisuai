<script lang="ts">
    import type { SettingItem } from 'src/ts/setting/types';
    import { customComponents } from 'src/ts/setting/customComponents';

    interface Props {
        item: SettingItem;
    }

    let { item }: Props = $props();
    let CustomComponent = $derived(item.componentId ? customComponents[item.componentId] : null);
</script>

{#if CustomComponent}
    <CustomComponent {...item.componentProps} />
{/if}
