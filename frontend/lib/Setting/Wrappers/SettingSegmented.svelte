<script lang="ts">
    import type { SettingItem, SettingContext } from 'src/ts/setting/types';
    import { getLabel, getSettingValue, setSettingValue } from 'src/ts/setting/utils';
    import SegmentedControl from 'src/lib/UI/GUI/SegmentedControl.svelte';
    import Help from 'src/lib/Others/Help.svelte';
    import { getMessageByKey } from 'src/lang/dynamic';
    import { parseHelpKey } from './helpKey';
    import { untrack } from 'svelte';

    interface Props {
        item: SettingItem;
        ctx: SettingContext;
    }

    /** Option shape consumed by the segmented control. 세그먼트 컨트롤이 사용하는 옵션 형태입니다. */
    interface ProcessedSegmentOption {
        value: string | number;
        label: string;
    }

    let { item, ctx }: Props = $props();

    // Transform options: filter by condition + resolve labelKey translations
    // 옵션 변환: 조건으로 필터링하고 labelKey 번역을 해석합니다
    let processedOptions = $derived((item.options?.segmentOptions ?? [])
        .filter(opt => !opt.condition || opt.condition(ctx))
        .map(opt => ({
            value: opt.value,
            label: opt.labelKey ? (getMessageByKey(opt.labelKey) ?? opt.label ?? '') : (opt.label ?? '')
        })));

    // Store ↔ control bridge: values outside string/number fall back to the first option.
    // 스토어 ↔ 컨트롤 브리지: 문자열/숫자가 아닌 값은 첫 옵션으로 대체됩니다.
    let localValue = $derived.by<string | number>({
        get: () => {
            const value = getSettingValue(item, ctx);
            if (typeof value === 'string' || typeof value === 'number') return value;
            if (processedOptions.length > 0) return processedOptions[0].value;
            return '';
        },
        set: (value: string | number) => {
            untrack(() => {
                if (value !== getSettingValue(item, ctx)) {
                    setSettingValue(item, value, ctx);
                }
            });
        },
    });

    // Reset value if current selection becomes hidden due to condition changes
    // 조건 변경으로 현재 선택이 숨겨지면 값을 재설정합니다
    $effect(() => {
        const currentVal = untrack(() => localValue);
        if (processedOptions.length === 0) return;
        if (processedOptions.some(opt => opt.value === currentVal)) return;
        localValue = pickFallbackValue(processedOptions, currentVal);
    });

    /**
     * Picks the fallback value when the current selection is no longer visible.
     * 현재 선택이 더 이상 보이지 않을 때 대체 값을 선택합니다.
     *
     * @param options - Visible processed options. 보이는 처리된 옵션들.
     * @param current - Current value that is not among the options. 옵션 중에 없는 현재 값.
     * @returns The closest numeric option value, or the last option value. 가장 가까운 숫자 옵션 값, 또는 마지막 옵션 값.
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
     * 주어진 목표 숫자와 가장 가까운 숫자 옵션 값을 찾습니다.
     *
     * @param options - Visible processed options. 보이는 처리된 옵션들.
     * @param current - Target number. 목표 숫자.
     * @returns The closest numeric value, or `undefined` when no numeric option exists. 가장 가까운 숫자 값이며, 숫자 옵션이 없으면 `undefined`.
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
    bind:value={localValue}
    options={processedOptions}
/>