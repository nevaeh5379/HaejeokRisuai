<script lang="ts">
    import { AlertTriangleIcon, PackageIcon, SearchIcon, XIcon } from '@lucide/svelte'
    import * as m from "src/paraglide/messages";import StorageTargetSelector from '../components/StorageTargetSelector.svelte'
    import { formatBytes } from '../utils'
    import type { ModuleSortType, ModuleStorageInfo, NodeS3ServerConfig, NodeStorageSummary, ViewTarget } from '../types'

    interface Props {
        modules: ModuleStorageInfo[]
        viewTarget: ViewTarget
        storageSummary: NodeStorageSummary | null
        config?: NodeS3ServerConfig | null
        busy?: boolean
        thumbnailUrls: Map<string, string>
        onLoadThumbnail: (key: string) => void
        onSelectModule: (module: ModuleStorageInfo) => void
        onSwitchTarget: (target: ViewTarget) => void
    }

    const {
        modules,
        viewTarget,
        storageSummary,
        config,
        busy = false,
        thumbnailUrls,
        onLoadThumbnail,
        onSelectModule,
        onSwitchTarget
    }: Props = $props()

    // `config`, `thumbnailUrls`, and `onLoadThumbnail` are accepted for parent API
    // compatibility; the module cards do not render thumbnails.
    // `config`, `thumbnailUrls`, `onLoadThumbnail`은 상위 페이지 API 호환을 위해 받으며, 모듈 카드는 썸네일을 렌더링하지 않습니다.
    $effect(() => {
        void config
        void thumbnailUrls
        void onLoadThumbnail
    })

    let moduleSearch = $state('')
    let moduleSort = $state<ModuleSortType>('size_desc')

    const totalMissing = $derived(modules.reduce((sum, m) => sum + m.missingAssetsCount, 0))
    const modulesWithMissingCount = $derived(modules.filter((m) => m.missingAssetsCount > 0).length)

    const moduleComparators: Record<ModuleSortType, (a: ModuleStorageInfo, b: ModuleStorageInfo) => number> = {
        size_desc: (a, b) => b.totalSizeBytes - a.totalSizeBytes,
        size_asc: (a, b) => a.totalSizeBytes - b.totalSizeBytes,
        count_desc: (a, b) => b.totalAssets - a.totalAssets,
        name_asc: (a, b) => a.name.localeCompare(b.name),
        missing_desc: (a, b) => b.missingAssetsCount - a.missingAssetsCount || b.totalSizeBytes - a.totalSizeBytes
    }

    const filteredModules = $derived.by(() => {
        let list = [...modules]
        if (moduleSearch.trim()) {
            const query = moduleSearch.trim().toLowerCase()
            list = list.filter((m) => m.name.toLowerCase().includes(query))
        }
        return list.sort(moduleComparators[moduleSort])
    })
</script>

<div class="flex flex-col gap-4">
    <!-- Missing Assets Banner -->
    {#if totalMissing > 0}
        <div class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
            <div class="flex items-center gap-2 min-w-0">
                <AlertTriangleIcon class="h-4 w-4 shrink-0 text-amber-400" />
                <span class="truncate">{m.storageMissingModulesDetected({ count: modulesWithMissingCount })} ({m.storageMissingAssets()}: {totalMissing}개)</span>
            </div>
            {#if moduleSort !== 'missing_desc'}
                <button
                    type="button"
                    class="rounded-md bg-amber-500/20 px-2.5 py-1 text-xs font-semibold text-amber-300 hover:bg-amber-500/30 transition-colors cursor-pointer shrink-0"
                    onclick={() => moduleSort = 'missing_desc'}
                >
                    {m.storageSortMissingDesc()}
                </button>
            {/if}
        </div>
    {/if}

    <!-- Controls: Search & Target Selector & Sort -->
    <div class="flex flex-wrap items-center justify-between gap-2.5 sm:gap-3">
        <div class="relative min-w-[200px] flex-1 max-w-md">
            <SearchIcon class="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-textcolor2 pointer-events-none" />
            <input
                type="text"
                bind:value={moduleSearch}
                placeholder={m.storageSearchModules()}
                class="w-full rounded-lg border border-darkborderc bg-darkbg py-2 pl-9 pr-8 text-xs sm:text-sm text-textcolor placeholder-textcolor2 focus:border-darkborderc/90 focus:outline-hidden"
            />
            {#if moduleSearch}
                <button
                    type="button"
                    class="absolute right-2.5 top-1/2 -translate-y-1/2 text-textcolor2 hover:text-textcolor p-0.5"
                    onclick={() => moduleSearch = ''}
                    aria-label="Clear search"
                >
                    <XIcon class="h-3.5 w-3.5" />
                </button>
            {/if}
        </div>

        <div class="flex flex-wrap items-center gap-2.5 shrink-0">
            <!-- Storage Target Selector Menu -->
            <StorageTargetSelector
                {viewTarget}
                {storageSummary}
                {config}
                disabled={busy}
                {onSwitchTarget}
            />

            <!-- Sort Dropdown -->
            <div class="flex items-center gap-2 shrink-0">
                <span class="text-xs text-textcolor2 hidden sm:inline">{m.storageSort()}:</span>
                <select
                    bind:value={moduleSort}
                    class="rounded-lg border border-darkborderc bg-darkbg px-2.5 sm:px-3 py-1.5 sm:py-2 text-xs font-medium text-textcolor focus:border-darkborderc/90 focus:outline-hidden cursor-pointer"
                >
                    <option value="size_desc">{m.storageSortSizeDesc()}</option>
                    <option value="size_asc">{m.storageSortSizeAsc()}</option>
                    <option value="count_desc">{m.storageSortCountDesc()}</option>
                    <option value="name_asc">{m.storageSortModuleNameAsc()}</option>
                    <option value="missing_desc">{m.storageSortMissingDesc()}</option>
                </select>
            </div>
        </div>
    </div>

    <!-- Module Cards Grid -->
    {#if filteredModules.length === 0}
        <div class="flex flex-col items-center justify-center rounded-2xl border border-dashed border-darkborderc py-16 text-textcolor2">
            <PackageIcon class="h-12 w-12 opacity-30" />
            <p class="mt-2 text-sm">{m.storageNoModulesFound()}</p>
        </div>
    {:else}
        <div class="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {#each filteredModules as module (module.id)}
                <button
                    type="button"
                    class="group relative flex w-full cursor-pointer flex-col justify-between rounded-xl border p-3.5 sm:p-4 text-left transition-all hover:bg-darkbg hover:shadow-md active:scale-[0.99] {module.missingAssetsCount > 0 ? 'border-amber-500/40 bg-amber-500/5 hover:border-amber-500/70' : 'border-darkborderc bg-darkbg/70 hover:border-darkborderc/90'}"
                    onclick={() => onSelectModule(module)}
                >
                    <div class="w-full">
                        <div class="flex items-center justify-between gap-1">
                            <h4 class="truncate text-sm font-bold text-textcolor">
                                {module.name}
                            </h4>
                            {#if module.missingAssetsCount > 0}
                                <span class="rounded-md bg-amber-500/20 border border-amber-500/30 px-1.5 py-0.2 text-[10px] font-bold text-amber-300 flex items-center gap-0.5 shrink-0" title="{module.missingAssetsCount} missing assets">
                                    <AlertTriangleIcon class="h-3 w-3 text-amber-400" />
                                    {module.missingAssetsCount}
                                </span>
                            {/if}
                        </div>
                        <div class="mt-1.5 flex items-center gap-2">
                            <span class="rounded-md bg-darkbutton border border-darkborderc/60 px-2 py-0.5 text-xs font-semibold text-textcolor">
                                {formatBytes(module.totalSizeBytes)}
                            </span>
                            <span class="text-xs text-textcolor2">
                                {module.totalAssets} {m.storageAssets()}
                            </span>
                        </div>
                    </div>
                    <div class="mt-3 flex flex-wrap items-center justify-between gap-1.5 border-t border-darkborderc/50 pt-2.5 text-[11px] text-textcolor2">
                        <span>{m.storageModuleAssets()}: {module.assets.filter((a) => a.type === 'moduleAsset').length}</span>
                        {#if module.missingAssetsCount > 0}
                            <span class="rounded-md bg-amber-500/20 border border-amber-500/30 px-2 py-0.5 text-amber-300 font-semibold flex items-center gap-1">
                                <AlertTriangleIcon class="h-3 w-3 text-amber-400" />
                                {m.storageMissing()}: {module.missingAssetsCount}
                            </span>
                        {/if}
                    </div>
                </button>
            {/each}
        </div>
    {/if}
</div>
