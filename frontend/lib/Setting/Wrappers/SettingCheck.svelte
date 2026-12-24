<script lang="ts">
    import type { SettingItem, SettingContext } from 'src/ts/setting/types';
    import { getLabel, getSettingValue, setSettingValue, UNINITIALIZED } from 'src/ts/setting/utils';
    import { untrack } from 'svelte';
    import Check from 'src/lib/UI/GUI/CheckInput.svelte';
    import Help from 'src/lib/Others/Help.svelte';
    import { parseHelpKey } from './helpKey';

    interface Props {
        item: SettingItem;
        ctx: SettingContext;
    }

    let { item, ctx }: Props = $props();

    let pendingValue = $state<boolean | typeof UNINITIALIZED>(UNINITIALIZED);
    let inFlightWrites = 0;

    /**
     * Reads the persisted boolean setting value from the setting context, defaulting to false.
     * 설정 컨텍스트에서 저장된 불리언 설정 값을 읽으며, 값이 없으면 false를 반환함.
     */
    function getPersistedValue(): boolean {
        const value = getSettingValue(item, ctx);
        return typeof value === 'boolean' ? value : false;
    }

    /**
     * Reads the current boolean setting value, preferring an in-flight user toggle until SQL reloads.
     * 현재 불리언 설정 값을 읽으며, SQL 재조회가 완료될 때까지 진행 중인 사용자 토글을 우선함.
     */
    function getLocalValue(): boolean {
        if (pendingValue !== UNINITIALIZED) return pendingValue;
        return getPersistedValue();
    }

    /**
     * Persists a changed boolean value back to the setting store while keeping UI state in sync.
     * UI 상태를 유지한 채 변경된 불리언 값을 설정 스토어에 저장함.
     */
    function setLocalValue(value: boolean | undefined): void {
        const next = Boolean(value);
        untrack(() => {
            if (next === getLocalValue()) return;
            pendingValue = next;
            inFlightWrites += 1;
            void setSettingValue(item, next, ctx)
                .catch(() => {
                    if (pendingValue === next) {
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

    // Clear optimistic state once persisted settings catch up after all writes finish.
    // 모든 쓰기 완료 후 저장된 설정이 일치하면 낙관적 상태를 해제함.
    $effect(() => {
        const persisted = getPersistedValue();
        if (inFlightWrites === 0 && pendingValue !== UNINITIALIZED && persisted === pendingValue) {
            pendingValue = UNINITIALIZED;
        }
    });
</script>

<div class="flex items-center {item.classes ?? 'mt-2'}">
    <Check bind:check={getLocalValue, setLocalValue} name={getLabel(item)} >
        {#if item.showExperimental}<Help key="experimental"/>{/if}
        {#if item.helpKey}<Help key={parseHelpKey(item.helpKey)} unrecommended={item.helpUnrecommended ?? false}/>{/if}
    </Check>
</div>
