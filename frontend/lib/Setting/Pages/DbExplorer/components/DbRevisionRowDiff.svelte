<script lang="ts">
    import { ChevronDownIcon, ChevronRightIcon, EyeIcon, EyeOffIcon } from '@lucide/svelte'
    import { SvelteSet } from 'svelte/reactivity'
    import type { PostgresRowValue } from 'src/api/remote/src/storageAdminSchemas'
    import type { NodePostgresTableRow } from '../types'
    import { readRowValue } from '../dbExplorerHelpers'

    interface Props {
        beforeRow: NodePostgresTableRow | null
        afterRow: NodePostgresTableRow | null
        operation: 'INSERT' | 'UPDATE' | 'DELETE'
    }

    const {
        beforeRow,
        afterRow,
        operation
    }: Props = $props()

    let showUnchanged = $state(false)
    const expandedKeys = new SvelteSet<string>()

    function toggleKeyExpanded(key: string) {
        if (expandedKeys.has(key)) expandedKeys.delete(key)
        else expandedKeys.add(key)
    }

    interface FieldDiff {
        key: string
        status: 'added' | 'removed' | 'modified' | 'unchanged'
        beforeVal: PostgresRowValue | undefined
        afterVal: PostgresRowValue | undefined
        beforeStr: string
        afterStr: string
        isComplex: boolean
    }

    interface FieldValues {
        beforeVal: PostgresRowValue | undefined
        afterVal: PostgresRowValue | undefined
        beforeStr: string
        afterStr: string
    }

    function formatVal(val: PostgresRowValue | undefined): string {
        if (val === null) return 'null'
        if (val === undefined) return 'undefined'
        if (typeof val === 'object') {
            try {
                return JSON.stringify(val, null, 2)
            } catch {
                return '[unserializable object]'
            }
        }
        return String(val)
    }

    /**
     * Determines the diff status of one field from its operation and values.
     * 작업 유형과 값으로부터 한 필드의 차이 상태를 결정함.
     *
     * @param op - Row operation kind. 행 작업 종류.
     * @param values - Before and after values with formatted strings. 포맷된 문자열을 포함한 이전/이후 값.
     * @returns The field diff status. 필드 차이 상태.
     */
    function resolveDiffStatus(
        op: Props['operation'],
        values: FieldValues
    ): FieldDiff['status'] {
        const hasBefore = values.beforeVal !== undefined
        const hasAfter = values.afterVal !== undefined
        if (op === 'INSERT' || (!hasBefore && hasAfter)) return 'added'
        if (op === 'DELETE' || (hasBefore && !hasAfter)) return 'removed'
        if (values.beforeStr !== values.afterStr) return 'modified'
        return 'unchanged'
    }

    /**
     * Checks whether a field needs expand/collapse controls.
     * 필드에 펼치기/접기 제어가 필요한지 확인함.
     *
     * @param values - Before and after values with formatted strings. 포맷된 문자열을 포함한 이전/이후 값.
     * @returns Whether the value is considered complex. 값이 복잡한 것으로 간주되는지 여부.
     */
    function isComplexDiff(values: FieldValues): boolean {
        return typeof values.beforeVal === 'object' || typeof values.afterVal === 'object' ||
            values.beforeStr.length > 60 || values.afterStr.length > 60 ||
            values.beforeStr.includes('\n') || values.afterStr.includes('\n')
    }

    /**
     * Builds one field diff entry for a row key.
     * 행 키에 대한 필드 차이 항목 하나를 생성함.
     *
     * @param key - Column name. 열 이름.
     * @param before - Before row image. 이전 행 이미지.
     * @param after - After row image. 이후 행 이미지.
     * @param op - Row operation kind. 행 작업 종류.
     * @returns The computed field diff entry. 계산된 필드 차이 항목.
     */
    function createFieldDiff(
        key: string,
        before: NodePostgresTableRow | null,
        after: NodePostgresTableRow | null,
        op: Props['operation']
    ): FieldDiff {
        const beforeVal = readRowValue(before, key)
        const afterVal = readRowValue(after, key)
        const values: FieldValues = {
            beforeVal,
            afterVal,
            beforeStr: formatVal(beforeVal),
            afterStr: formatVal(afterVal)
        }
        return {
            key,
            status: resolveDiffStatus(op, values),
            beforeVal,
            afterVal,
            beforeStr: values.beforeStr,
            afterStr: values.afterStr,
            isComplex: isComplexDiff(values)
        }
    }

    /**
     * Gives a status a numeric sort priority.
     * 상태에 숫자 정렬 우선순위를 부여함.
     *
     * @param status - Field diff status. 필드 차이 상태.
     * @returns Sort rank, lower values first. 낮을수록 먼저 정렬되는 순위.
     */
    function diffStatusRank(status: FieldDiff['status']): number {
        if (status === 'modified') return 0
        if (status === 'added') return 1
        if (status === 'removed') return 2
        return 3
    }

    /**
     * Sorts field diffs by status priority then by key name.
     * 필드 차이를 상태 우선순위와 키 이름 순으로 정렬함.
     *
     * @param a - First field diff. 첫 번째 필드 차이.
     * @param b - Second field diff. 두 번째 필드 차이.
     * @returns Negative, zero, or positive comparison result. 음수, 0 또는 양수 비교 결과.
     */
    function compareFieldDiffs(a: FieldDiff, b: FieldDiff): number {
        const rankDiff = diffStatusRank(a.status) - diffStatusRank(b.status)
        if (rankDiff !== 0) return rankDiff
        return a.key.localeCompare(b.key)
    }

    /**
     * Resolves the row background class for a field diff status.
     * 필드 차이 상태에 대한 행 배경 클래스를 결정함.
     *
     * @param status - Field diff status. 필드 차이 상태.
     * @returns Tailwind classes for the diff row. 차이 행용 Tailwind 클래스.
     */
    function getDiffRowClass(status: FieldDiff['status']): string {
        if (status === 'added') return 'bg-emerald-500/5 hover:bg-emerald-500/10'
        if (status === 'removed') return 'bg-rose-500/5 hover:bg-rose-500/10'
        if (status === 'modified') return 'bg-amber-500/5 hover:bg-amber-500/10'
        return 'hover:bg-bgcolor/30 opacity-75'
    }

    /**
     * Resolves the field name text class for a field diff status.
     * 필드 차이 상태에 대한 필드 이름 텍스트 클래스를 결정함.
     *
     * @param status - Field diff status. 필드 차이 상태.
     * @returns Tailwind text color classes for the key. 키용 Tailwind 텍스트 색상 클래스.
     */
    function getDiffKeyClass(status: FieldDiff['status']): string {
        if (status === 'added') return 'text-emerald-400'
        if (status === 'removed') return 'text-rose-400'
        if (status === 'modified') return 'text-amber-300'
        return 'text-textcolor2'
    }

    /**
     * Resolves the status badge classes for a field diff status.
     * 필드 차이 상태에 대한 상태 배지 클래스를 결정함.
     *
     * @param status - Field diff status. 필드 차이 상태.
     * @returns Tailwind classes for the status badge. 상태 배지용 Tailwind 클래스.
     */
    function getDiffStatusBadgeClass(status: FieldDiff['status']): string {
        if (status === 'added') return 'bg-emerald-500/20 text-emerald-300'
        if (status === 'removed') return 'bg-rose-500/20 text-rose-300'
        if (status === 'modified') return 'bg-amber-500/20 text-amber-300'
        return 'bg-zinc-500/20 text-zinc-400'
    }

    const fieldDiffs = $derived.by<FieldDiff[]>(() => {
        const allKeys = Array.from(
            new SvelteSet([
                ...Object.keys(beforeRow ?? {}),
                ...Object.keys(afterRow ?? {})
            ])
        )
        return allKeys
            .map((key) => createFieldDiff(key, beforeRow, afterRow, operation))
            .sort(compareFieldDiffs)
    })

    const visibleDiffs = $derived(
        showUnchanged ? fieldDiffs : fieldDiffs.filter((f) => f.status !== 'unchanged')
    )

    const unchangedCount = $derived(
        fieldDiffs.filter((f) => f.status === 'unchanged').length
    )
</script>

<div class="rounded-lg border border-darkborderc/60 bg-darkbg/80 text-xs font-mono overflow-hidden">
    <!-- Top toolbar for toggling unchanged fields -->
    {#if unchangedCount > 0}
        <div class="flex items-center justify-between px-3 py-1.5 bg-bgcolor/40 border-b border-darkborderc/40 text-[11px] text-textcolor2">
            <span>{visibleDiffs.length} fields shown ({unchangedCount} unchanged hidden)</span>
            <button
                type="button"
                class="flex items-center gap-1 hover:text-textcolor transition-colors cursor-pointer text-[11px]"
                onclick={() => showUnchanged = !showUnchanged}
            >
                {#if showUnchanged}
                    <EyeOffIcon size={12} /> Hide unchanged
                {:else}
                    <EyeIcon size={12} /> Show all ({unchangedCount} unchanged)
                {/if}
            </button>
        </div>
    {/if}

    <!-- Diff rows -->
    <div class="divide-y divide-darkborderc/30 max-h-96 overflow-y-auto scrollbar-thin">
        {#if visibleDiffs.length === 0}
            <div class="p-3 text-center text-textcolor2 text-xs">
                No visible field changes.
            </div>
        {:else}
            {#each visibleDiffs as diff (diff.key)}
                {@const isExpanded = expandedKeys.has(diff.key)}
                <div class="p-2.5 transition-colors {getDiffRowClass(diff.status)}">
                    <!-- Field Header -->
                    <div class="flex items-start justify-between gap-2">
                        <div class="flex items-center gap-1.5 min-w-0">
                            {#if diff.isComplex}
                                <button
                                    type="button"
                                    class="p-0.5 rounded text-textcolor2 hover:text-textcolor cursor-pointer"
                                    onclick={() => toggleKeyExpanded(diff.key)}
                                >
                                    {#if isExpanded}
                                        <ChevronDownIcon size={13} />
                                    {:else}
                                        <ChevronRightIcon size={13} />
                                    {/if}
                                </button>
                            {/if}

                            <span class="font-semibold {getDiffKeyClass(diff.status)}">
                                {diff.key}
                            </span>

                            <span class="text-[10px] uppercase font-bold px-1.5 py-0.2 rounded {getDiffStatusBadgeClass(diff.status)}">
                                {diff.status}
                            </span>
                        </div>
                    </div>

                    <!-- Field Values -->
                    {#if diff.status === 'modified'}
                        <div class="mt-1.5 space-y-1 text-[11px]">
                            <!-- Before -->
                            <div class="flex items-start gap-2 rounded bg-rose-500/10 p-1.5 text-rose-300 border border-rose-500/20">
                                <span class="font-bold select-none text-rose-400">-</span>
                                <pre class="whitespace-pre-wrap break-all min-w-0 flex-1 {(!isExpanded && diff.isComplex) ? 'line-clamp-2' : ''}">{diff.beforeStr}</pre>
                            </div>
                            <!-- After -->
                            <div class="flex items-start gap-2 rounded bg-emerald-500/10 p-1.5 text-emerald-300 border border-emerald-500/20">
                                <span class="font-bold select-none text-emerald-400">+</span>
                                <pre class="whitespace-pre-wrap break-all min-w-0 flex-1 {(!isExpanded && diff.isComplex) ? 'line-clamp-2' : ''}">{diff.afterStr}</pre>
                            </div>
                        </div>
                    {:else if diff.status === 'added'}
                        <div class="mt-1 flex items-start gap-2 rounded bg-emerald-500/10 p-1.5 text-emerald-300 text-[11px] border border-emerald-500/20">
                            <span class="font-bold select-none text-emerald-400">+</span>
                            <pre class="whitespace-pre-wrap break-all min-w-0 flex-1 {(!isExpanded && diff.isComplex) ? 'line-clamp-2' : ''}">{diff.afterStr}</pre>
                        </div>
                    {:else if diff.status === 'removed'}
                        <div class="mt-1 flex items-start gap-2 rounded bg-rose-500/10 p-1.5 text-rose-300 text-[11px] border border-rose-500/20">
                            <span class="font-bold select-none text-rose-400">-</span>
                            <pre class="whitespace-pre-wrap break-all min-w-0 flex-1 {(!isExpanded && diff.isComplex) ? 'line-clamp-2' : ''}">{diff.beforeStr}</pre>
                        </div>
                    {:else}
                        <div class="mt-1 text-textcolor2/80 text-[11px] px-1.5">
                            <pre class="whitespace-pre-wrap break-all min-w-0 flex-1 {(!isExpanded && diff.isComplex) ? 'line-clamp-1' : ''}">{diff.afterStr}</pre>
                        </div>
                    {/if}
                </div>
            {/each}
        {/if}
    </div>
</div>
