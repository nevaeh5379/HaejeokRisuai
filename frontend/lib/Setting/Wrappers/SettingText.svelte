<script lang="ts">
    import type { SettingItem, SettingContext } from 'src/ts/setting/types';
    import { getLabel, getSettingValue, setSettingValue } from 'src/ts/setting/utils';
    import { untrack } from 'svelte';
    import TextInput from 'src/lib/UI/GUI/TextInput.svelte';
    import Help from 'src/lib/Others/Help.svelte';
    import { parseHelpKey } from './helpKey';

    interface Props {
        item: SettingItem;
        ctx: SettingContext;
    }

    let { item, ctx }: Props = $props();

    /**
     * Reads the current string setting value, falling back to an empty string.
     * 현재 문자열 설정 값을 읽으며, 문자열이 아니면 빈 문자열을 반환함.
     */
    function getLocalValue(): string {
        const value = getSettingValue(item, ctx);
        return typeof value === 'string' ? value : '';
    }

    /**
     * Persists a changed string value back to the setting store.
     * 변경된 문자열 값을 설정 스토어에 저장함.
     */
    function setLocalValue(value: string): void {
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
<TextInput
    marginBottom={true}
    size="sm"
    bind:value={getLocalValue, setLocalValue}
    placeholder={item.options?.placeholder}
    hideText={item.options?.hideText}
/>