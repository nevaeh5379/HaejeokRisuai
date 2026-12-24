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

    /**
     * Reads the current string color value for the color picker binding.
     * 색상 선택기 바인딩을 위한 현재 문자열 색상 값을 읽음.
     */
    function getLocalValue(): string | undefined {
        const value = getSettingValue(item, ctx);
        return typeof value === 'string' ? value : undefined;
    }

    /**
     * Persists a changed string color value back to the setting store.
     * 변경된 문자열 색상 값을 설정 스토어에 저장함.
     */
    function setLocalValue(value: string | undefined): void {
        untrack(() => {
            if (typeof value === 'string' && value !== getSettingValue(item, ctx)) {
                void setSettingValue(item, value, ctx);
            }
        });
    }
</script>

<div class="flex items-center {item.classes ?? 'mt-2'}">
    <ColorInput bind:value={getLocalValue, setLocalValue} nullable={item.options?.nullable ?? false} />
    <span class="ml-2">{getLabel(item)}</span>
</div>