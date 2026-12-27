<script lang="ts">
    import type { SettingItem, SettingContext } from 'src/ts/setting/types';
    import { getLabel, getSettingValue } from 'src/ts/setting/utils';
    import { createSettingInput } from './settingInput.svelte';
    import TextInput from 'src/lib/UI/GUI/TextInput.svelte';
    import Help from 'src/lib/Others/Help.svelte';
    import { parseHelpKey } from './helpKey';

    interface Props {
        item: SettingItem;
        ctx: SettingContext;
    }

    let { item, ctx }: Props = $props();

    /**
     * Reads the persisted string setting value, falling back to an empty string.
     * 저장된 문자열 설정 값을 읽으며, 문자열이 아니면 빈 문자열을 반환함.
     */
    function getPersistedValue(): string {
        const value = getSettingValue(item, ctx);
        return typeof value === 'string' ? value : '';
    }

    const input = createSettingInput(getPersistedValue, () => ctx, () => item);
</script>

<span class="text-textcolor {item.classes ?? ''}">
    {getLabel(item)}
    {#if item.helpKey}<Help key={parseHelpKey(item.helpKey)}/>{/if}
</span>
<TextInput
    marginBottom={true}
    size="sm"
    bind:value={input.get, input.set}
    placeholder={item.options?.placeholder}
    hideText={item.options?.hideText}
/>