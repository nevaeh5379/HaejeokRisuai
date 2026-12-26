<script lang="ts">
    import type { SettingItem, SettingContext } from 'src/ts/setting/types';
    import { getLabel, getSettingValue, setSettingValue, UNINITIALIZED } from 'src/ts/setting/utils';
    import SegmentedControl from 'src/lib/UI/GUI/SegmentedControl.svelte';
    import Help from 'src/lib/Others/Help.svelte';
    import { getMessageByKey } from 'src/lang/dynamic';
    import { parseHelpKey } from './helpKey';
    import { untrack } from 'svelte';

    interface Props {
        item: SettingItem;
        ctx: SettingContext;
    }

    /** Option shape consumed by the segmented control. 세그먼트 컨트롤이 사용하는 옵션 형태. */
    interface ProcessedSegmentOption {
        value: string | number;
        label: string;
    }

    let { item, ctx }: Props = $props();

    // Transform options: filter by condition + resolve labelKey translations
    // 옵션 변환: 조건으로 필터링하고 labelKey 번역을 해석함
    let processedOptions = $derived((item.options?.segmentOptions ?? [])
        .filter(opt => !opt.condition || opt.condition(ctx))
        .map(opt => ({
            value: opt.value,
            label: opt.labelKey ? (getMessageByKey(opt.labelKey) ?? opt.label ?? '') : (opt.label ?? '')
        })));

    let pendingValue = $state<string | number | typeof UNINITIALIZED>(UNINITIALIZED);
    let inFlightWrites = 0;

    /**
     * Reads the persisted segment value, falling back to the first option.
     * 저장된 세그먼트 값을 읽으며, 문자열이나 숫자가 아니면 첫 옵션으로 대체함.
     */
    function getPersistedValue(): string | number {
        const value = getSettingValue(item, ctx);
        if (typeof value === 'string' || typeof value === 'number') return value;
        if (processedOptions.length > 0) return processedOptions[0].value;
        return '';
    }

    /**
     * Reads the current segment value, preferring an in-flight user choice.
     * 현재 세그먼트 값을 읽으며, 진행 중인 사용자 선택을 우선함.
     */
    function getLocalValue(): string | number {
        if (pendingValue !== UNINITIALIZED) return pendingValue;
        return getPersistedValue();
    }

    /**
     * Persists a changed segment value back to the setting store.
     * 변경된 세그먼트 값을 설정 스토어에 저장함.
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

    $effect(() => {
        const persisted = getPersistedValue();
        if (inFlightWrites === 0 && pendingValue !== UNINITIALIZED && persisted === pendingValue) {
            pendingValue = UNINITIALIZED;
        }
    });

    // Reset value if current selection becomes hidden due to condition changes
    // 조건 변경으로 현재 선택이 숨겨지면 값을 재설정함
    $effect(() => {
        const currentVal = untrack(() => getLocalValue());
        if (processedOptions.length === 0) return;
        if (processedOptions.some(opt => opt.value === currentVal)) return;
        setLocalValue(pickFallbackValue(processedOptions, currentVal));
    });

    /**
     * Picks the fallback value when the current selection is no longer visible.
     * 현재 선택이 더 이상 보이지 않을 때 대체 값을 선택함.
     *
     * @param options - Visible processed options. 표시 중인 처리된 옵션.
     * @param current - Current value that is not among the options. 옵션에 없는 현재 값.
     * @returns The closest numeric option value, or the last option value. 가장 가까운 숫자 옵션 값 또는 마지막 옵션 값.
     */
    function pickFallbackValue(options: ProcessedSegmentOption[], current: string | number): string | number {
        if (typeof current === 'number') {
            const closest = closestNumericValue(options, current);
            if (closest !== undefined) return closest;
        }
        return options[options.length - 1].value;
    }

    /**
     * Finds the numeric option value closest to the given target number.
     * 주어진 목표 숫자와 가장 가까운 숫자 옵션 값을 찾음.
     *
     * @param options - Visible processed options. 표시 중인 처리된 옵션.
     * @param current - Target number. 목표 숫자.
     * @returns The closest numeric value, or `undefined` when no numeric option exists. 가장 가까운 숫자 값, 숫자 옵션이 없을 시 `undefined`.
     */
    function closestNumericValue(options: ProcessedSegmentOption[], current: number): number | undefined {
        let closest: number | undefined = undefined;
        let closestDistance = Number.POSITIVE_INFINITY;
        for (const option of options) {
            if (typeof option.value !== 'number') continue;
            const distance = Math.abs(option.value - current);
            if (distance < closestDistance) {
                closestDistance = distance;
                closest = option.value;
            }
        }
        return closest;
    }
</script>

<span class="text-textcolor {item.classes ?? ''}">
    {getLabel(item)}
    {#if item.showExperimental}<Help key="experimental"/>{/if}
    {#if item.helpKey}<Help key={parseHelpKey(item.helpKey)} unrecommended={item.helpUnrecommended ?? false}/>{/if}
</span>
<SegmentedControl
    bind:value={getLocalValue, setLocalValue}
    options={processedOptions}
/>