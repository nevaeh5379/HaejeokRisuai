<script lang="ts">
    import type { SettingItem, SettingContext } from 'src/ts/setting/types';
    import { getLabel, getSettingValue, setSettingValue } from 'src/ts/setting/utils';
    import { untrack } from 'svelte';
    import ColorInput from 'src/lib/UI/GUI/ColorInput.svelte';

    interface Props {
        item: SettingItem;
        ctx: SettingContext;
    }

    let { item, ctx }: Props = $props();

    // Store ↔ control bridge: only string colors are read back and persisted.
    // 스토어 ↔ 컨트롤 브리지: 문자열 색상만 읽고 저장합니다.
    let localValue = $derived.by<string | undefined>({
        get: () => {
            const value = getSettingValue(item, ctx);
            return typeof value === 'string' ? value : undefined;
        },
        set: (value: string | undefined) => {
            untrack(() => {
                if (typeof value === 'string' && value !== getSettingValue(item, ctx)) {
                    setSettingValue(item, value, ctx);
                }
            });
        },
    });
</script>

<div class="flex items-center {item.classes ?? 'mt-2'}">
    <ColorInput bind:value={localValue} nullable={item.options?.nullable ?? false} />
    <span class="ml-2">{getLabel(item)}</span>
</div>