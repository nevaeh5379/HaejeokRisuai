<script lang="ts">
    import type { SettingItem, SettingContext } from 'src/ts/setting/types';
    import { getLabel, getSettingValue, setSettingValue, UNINITIALIZED } from 'src/ts/setting/utils';
    import { untrack } from 'svelte';
    import SelectInput from 'src/lib/UI/GUI/SelectInput.svelte';
    import OptionInput from 'src/lib/UI/GUI/OptionInput.svelte';
    import Help from 'src/lib/Others/Help.svelte';
    import { getMessageByKey } from 'src/lang/dynamic';
    import { parseHelpKey } from './helpKey';

    interface Props {
        item: SettingItem;
        ctx: SettingContext;
    }

    let { item, ctx }: Props = $props();

    // Process options to support labelKey translation and conditional rendering
    // labelKey 번역과 조건부 렌더링을 지원하도록 옵션을 처리합니다
    let processedOptions = $derived((item.options?.selectOptions ?? []).filter(opt => !opt.condition || opt.condition(ctx)));

    let pendingValue = $state<string | number | typeof UNINITIALIZED>(UNINITIALIZED);
    let inFlightWrites = 0;

    /**
     * Reads the persisted selection value from the setting context, falling back to the first option.
     * 설정 컨텍스트에서 저장된 선택 값을 읽으며, 문자열이나 숫자가 아니면 첫 옵션으로 대체함.
     */
    function getPersistedValue(): string | number {
        const value = getSettingValue(item, ctx);
        if (typeof value === 'string' || typeof value === 'number') return value;
        if (processedOptions.length > 0) return processedOptions[0].value;
        return '';
    }

    /**
     * Reads the current selection value, preferring an in-flight user choice until SQL reloads.
     * 현재 선택 값을 읽으며, SQL 재조회가 완료될 때까지 진행 중인 사용자 선택을 우선함.
     */
    function getLocalValue(): string | number {
        if (pendingValue !== UNINITIALIZED) return pendingValue;
        return getPersistedValue();
    }

    /**
     * Persists a changed selection value back to the setting store.
     * 변경된 선택 값을 설정 스토어에 저장함.
     */
    function setLocalValue(value: string | number): void {
        untrack(() => {
            if (value === getLocalValue()) return;
            pendingValue = value;
            inFlightWrites += 1;
            void setSettingValue(item, value, ctx)
                .catch(() => {
                    if (pendingValue === value) {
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

    // Clear optimistic state once persisted settings catch up after all writes finish
    // 모든 쓰기 완료 후 저장된 설정이 일치하면 낙관적 상태를 해제함
    $effect(() => {
        const persisted = getPersistedValue();
        if (inFlightWrites === 0 && pendingValue !== UNINITIALIZED && persisted === pendingValue) {
            pendingValue = UNINITIALIZED;
        }
    });

    // Reset value if current selection becomes hidden
    // 현재 선택이 숨겨지면 값을 재설정함
    $effect(() => {
        const currentValue = untrack(() => getLocalValue());
        if (processedOptions.length === 0) return;
        if (processedOptions.some(opt => opt.value === currentValue)) return;
        setLocalValue(processedOptions[processedOptions.length - 1].value);
    });
</script>

<span class="text-textcolor {item.classes ?? 'mt-4'}">
    {getLabel(item)}
    {#if item.helpKey}<Help key={parseHelpKey(item.helpKey)}/>{/if}
</span>
<SelectInput bind:value={getLocalValue, setLocalValue}>
    {#each processedOptions as opt (opt.value)}
        <OptionInput value={opt.value}>
            {opt.labelKey ? (getMessageByKey(opt.labelKey) ?? opt.label) : opt.label}
        </OptionInput>
    {/each}
</SelectInput>