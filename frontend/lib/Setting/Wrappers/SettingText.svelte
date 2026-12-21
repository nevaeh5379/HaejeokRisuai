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

    // Store ↔ control bridge: non-string stored values fall back to an empty string.
    // 스토어 ↔ 컨트롤 브리지: 문자열이 아닌 저장 값은 빈 문자열로 대체됩니다.
    let localValue = $derived.by<string>({
        get: () => {
            const value = getSettingValue(item, ctx);
            return typeof value === 'string' ? value : '';
        },
        set: (value: string) => {
            untrack(() => {
                if (value !== getSettingValue(item, ctx)) {
                    setSettingValue(item, value, ctx);
                }
            });
        },
    });
</script>

<span class="text-textcolor {item.classes ?? ''}">
    {getLabel(item)}
    {#if item.helpKey}<Help key={parseHelpKey(item.helpKey)}/>{/if}
</span>
<TextInput
    marginBottom={true}
    size="sm"
    bind:value={localValue}
    placeholder={item.options?.placeholder}
    hideText={item.options?.hideText}
/>