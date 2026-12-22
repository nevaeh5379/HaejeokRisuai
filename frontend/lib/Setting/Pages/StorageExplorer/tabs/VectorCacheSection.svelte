<script lang="ts">
    import { InfoIcon, RefreshCwIcon, Trash2Icon, ZapIcon } from '@lucide/svelte'
    import type { NodeVectorCacheStats } from 'src/ts/storage/files/nodeStorage'
    import { formatBytes } from '../utils'

    interface Props {
        stats: NodeVectorCacheStats | null
        loading: boolean
        clearing: boolean
        error: string
        onRefresh: () => void
        onClear: () => void
    }

    const { stats, loading, clearing, error, onRefresh, onClear }: Props = $props()

    const hitRate = $derived.by(() => {
        if (!stats) return 0
        const total = stats.query.hits + stats.query.misses
        return total > 0 ? Math.round((stats.query.hits / total) * 100) : 0
    })
</script>

        <div class="rounded-2xl border border-darkborderc bg-darkbg p-4 sm:p-5 shadow-xs space-y-5">
            <div class="flex flex-wrap items-center justify-between gap-3 border-b border-darkborderc/60 pb-4">
                <div class="flex items-center gap-3">
                    <div class="flex h-10 w-10 items-center justify-center rounded-xl bg-darkbutton border border-darkborderc text-amber-300">
                        <ZapIcon class="h-5 w-5" />
                    </div>
                    <div>
                        <h3 class="text-sm sm:text-base font-bold text-textcolor">서버 벡터 캐시</h3>
                        <p class="mt-0.5 text-xs text-textcolor2">Hypa 검색용 문서 벡터와 반복 쿼리 임베딩의 현재 사용량을 확인합니다.</p>
                    </div>
                </div>
                <div class="flex items-center gap-2">
                    <button
                        type="button"
                        class="flex items-center gap-1.5 rounded-lg border border-darkborderc bg-darkbutton px-3 py-2 text-xs text-textcolor2 hover:text-textcolor disabled:opacity-50 cursor-pointer"
                        onclick={onRefresh}
                        disabled={loading || clearing}
                    >
                        <RefreshCwIcon class="h-3.5 w-3.5 {loading ? 'animate-spin' : ''}" />
                        새로고침
                    </button>
                    <button
                        type="button"
                        class="flex items-center gap-1.5 rounded-lg border border-draculared/40 bg-draculared/10 px-3 py-2 text-xs text-draculared hover:bg-draculared/15 disabled:opacity-50 cursor-pointer"
                        onclick={onClear}
                        disabled={loading || clearing}
                    >
                        <Trash2Icon class="h-3.5 w-3.5" />
                        {clearing ? '정리 중...' : '캐시 비우기'}
                    </button>
                </div>
            </div>

            {#if error}
                <div class="rounded-xl border border-draculared/40 bg-draculared/10 p-3 text-xs text-draculared">{error}</div>
            {:else if stats}
                <div class="grid grid-cols-1 gap-3 lg:grid-cols-3">
                    <div class="rounded-xl border border-darkborderc bg-bgcolor/40 p-4 space-y-3">
                        <div class="flex items-center justify-between gap-2">
                            <span class="text-xs font-semibold text-textcolor">RAM Vector Index</span>
                            <span class="rounded-full bg-darkbutton px-2 py-0.5 text-[10px] font-mono text-textcolor2">{stats.vector.memory.indexes} indexes</span>
                        </div>
                        <div class="text-2xl font-bold text-textcolor">{formatBytes(stats.vector.memory.bytes)}</div>
                        <div class="grid grid-cols-2 gap-2 text-[11px] text-textcolor2">
                            <span>Vectors</span><span class="text-right font-mono text-textcolor">{stats.vector.memory.vectors}</span>
                            <span>Global limit</span><span class="text-right font-mono text-textcolor">{formatBytes(stats.vector.limits.memoryBytes)}</span>
                        </div>
                    </div>

                    <div class="rounded-xl border border-darkborderc bg-bgcolor/40 p-4 space-y-3">
                        <div class="flex items-center justify-between gap-2">
                            <span class="text-xs font-semibold text-textcolor">Persistent Vector Cache</span>
                            <span class="rounded-full bg-darkbutton px-2 py-0.5 text-[10px] font-mono text-textcolor2">{stats.vector.disk.indexes} indexes</span>
                        </div>
                        <div class="text-2xl font-bold text-textcolor">{formatBytes(stats.vector.disk.bytes)}</div>
                        <div class="grid grid-cols-2 gap-2 text-[11px] text-textcolor2">
                            <span>Vectors</span><span class="text-right font-mono text-textcolor">{stats.vector.disk.vectors}</span>
                            <span>Disk limit</span><span class="text-right font-mono text-textcolor">{formatBytes(stats.vector.limits.diskBytes)}</span>
                            <span>Pending writes</span><span class="text-right font-mono text-textcolor">{stats.vector.disk.pendingWrites}</span>
                        </div>
                    </div>

                    <div class="rounded-xl border border-darkborderc bg-bgcolor/40 p-4 space-y-3">
                        <div class="flex items-center justify-between gap-2">
                            <span class="text-xs font-semibold text-textcolor">Query Embedding LRU</span>
                            <span class="rounded-full bg-darkbutton px-2 py-0.5 text-[10px] font-mono text-textcolor2">{hitRate}% hit</span>
                        </div>
                        <div class="text-2xl font-bold text-textcolor">{formatBytes(stats.query.bytes)}</div>
                        <div class="grid grid-cols-2 gap-2 text-[11px] text-textcolor2">
                            <span>Entries</span><span class="text-right font-mono text-textcolor">{stats.query.entries}</span>
                            <span>Hits / Misses</span><span class="text-right font-mono text-textcolor">{stats.query.hits} / {stats.query.misses}</span>
                            <span>Coalesced</span><span class="text-right font-mono text-textcolor">{stats.query.coalesced}</span>
                        </div>
                    </div>
                </div>

                <div class="flex items-start gap-2.5 rounded-xl border border-darkborderc bg-bgcolor/40 p-3.5 text-xs text-textcolor2">
                    <InfoIcon class="h-4 w-4 shrink-0 mt-0.5" />
                    <span class="leading-relaxed">캐시를 비워도 채팅이나 Hypa 메모리 데이터는 삭제되지 않습니다. 다음 검색에서 필요한 임베딩만 자동으로 다시 생성됩니다.</span>
                </div>
            {:else if loading}
                <div class="flex min-h-36 items-center justify-center gap-2 text-sm text-textcolor2">
                    <RefreshCwIcon class="h-4 w-4 animate-spin" />
                    캐시 상태를 불러오는 중...
                </div>
            {/if}
        </div>
