<script lang="ts">
    import type { SettingItem, SettingContext } from 'src/ts/setting/types';
    import { getLabel, getSettingValue, setSettingValue, UNINITIALIZED } from 'src/ts/setting/utils';
    import { untrack } from 'svelte';
    import ColorInput from 'src/lib/UI/GUI/ColorInput.svelte';

    interface Props {
        item: SettingItem;
        ctx: SettingContext;
    }

    let { item, ctx }: Props = $props();

    let pendingValue = $state<string | null | typeof UNINITIALIZED>(UNINITIALIZED);
    let inFlightWrites = 0;

    /**
     * Reads the persisted color value from the setting context with a concrete fallback.
     * 설정 컨텍스트에서 저장된 색상 값을 구체적인 폴백과 함께 읽음.
     */
    function getPersistedValue(): string | null {
        const value = getSettingValue(item, ctx);
        if (typeof value === 'string') return value;
        return item.options?.nullable ? null : '#000000';
    }

    /**
     * Reads the current color value for the color picker binding, preferring an
     * in-flight user choice until SQL reloads.
     * 색상 선택기 바인딩을 위한 현재 색상 값을 읽으며, SQL 재조회 전까지 진행
     * 중인 사용자 선택을 우선함.
     */
    function getLocalValue(): string | null {
        if (pendingValue !== UNINITIALIZED) return pendingValue;
        return getPersistedValue();
    }

    /**
     * Persists a changed color value (or `null` when nullable) back to the setting store.
     * 변경된 색상 값(nullable인 경우 `null` 포함)을 설정 스토어에 저장함.
     */
    function setLocalValue(value: string | null | undefined): void {
        const nextValue = typeof value === 'string' ? value : item.options?.nullable ? null : undefined;
        if (nextValue === undefined) return;
        untrack(() => {
            if (nextValue === getLocalValue()) return;
            pendingValue = nextValue;
            inFlightWrites += 1;
            void setSettingValue(item, nextValue, ctx)
                .catch(() => {
                    if (pendingValue === nextValue) {
                        pendingValue = UNINITIALIZED;
                    }
                })
                .finally(() => {
                    inFlightWrites -= 1;
                    if (
                        inFlightWrites === 0 &&
                        pendingValue !== UNINITIALIZED &&
                        getPersistedValue() === pendingValue
                    ) {
                        pendingValue = UNINITIALIZED;
                    }
                });
        });
    }

    $effect(() => {
        const persisted = getPersistedValue();
        if (inFlightWrites === 0 && pendingValue !== UNINITIALIZED && persisted === pendingValue) {
            pendingValue = UNINITIALIZED;
        }
    });
</script>

<div class="flex items-center {item.classes ?? 'mt-2'}">
    <ColorInput bind:value={getLocalValue, setLocalValue} nullable={item.options?.nullable ?? false} />
    <span class="ml-2">{getLabel(item)}</span>
</div>