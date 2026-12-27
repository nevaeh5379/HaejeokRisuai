<script lang="ts">
    import type { SettingItem, SettingContext } from 'src/ts/setting/types';
    import { getLabel, getSettingValue } from 'src/ts/setting/utils';
    import { createSettingInput } from './settingInput.svelte';
    import ColorInput from 'src/lib/UI/GUI/ColorInput.svelte';

    interface Props {
        item: SettingItem;
        ctx: SettingContext;
    }

    let { item, ctx }: Props = $props();

    /**
     * Reads the persisted color value from the setting context with a concrete fallback.
     * 설정 컨텍스트에서 저장된 색상 값을 구체적인 폴백과 함께 읽음.
     */
    function getPersistedValue(): string | null {
        const value = getSettingValue(item, ctx);
        if (typeof value === 'string') return value;
        return item.options?.nullable ? null : '#000000';
    }

    const input = createSettingInput(getPersistedValue, () => ctx, () => item);
    function setLocalValue(value: string | null | undefined): void {
        if (typeof value === 'string') input.set(value);
        else if (item.options?.nullable) input.set(null);
    }
</script>

<div class="flex items-center {item.classes ?? 'mt-2'}">
    <ColorInput bind:value={input.get, setLocalValue} nullable={item.options?.nullable ?? false} />
    <span class="ml-2">{getLabel(item)}</span>
</div>