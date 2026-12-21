<script lang="ts">
    import { onDestroy, onMount } from 'svelte'
    import { SvelteMap, SvelteSet } from 'svelte/reactivity'
    import {
        RefreshCwIcon,
        SettingsIcon,
        TableIcon,
        XIcon,
    } from '@lucide/svelte'
    import * as m from "src/paraglide/messages";import Button from 'src/lib/UI/GUI/Button.svelte'
    import { forageStorage } from 'src/ts/core/globalApi.svelte'
    import { NodeStorage } from 'src/ts/storage/files/nodeStorage'
    import { createSqlQuery } from 'src/ts/storage/sql/sqlQuery.svelte'
    import { trackSettingKeys } from 'src/ts/storage/sql/storageEvents.svelte'
    import { getSqlStorage } from 'src/ts/storage/sql/sqlStorageFactory'
    import { getMimeType } from 'src/ts/media'
    import DbExplorerTabNav from './DbExplorer/DbExplorerTabNav.svelte'
    import DbTableExplorerTab from './DbExplorer/tabs/DbTableExplorerTab.svelte'
    import DbConfigTab from './DbExplorer/tabs/DbConfigTab.svelte'
    import DbStatsTab from './DbExplorer/tabs/DbStatsTab.svelte'
    import DbHistoryTab from './DbExplorer/tabs/DbHistoryTab.svelte'
    import type {
        BotChatStats,
        DbExplorerTabType,
        DbOverallStats
    } from './DbExplorer/types'
    import type {
        NodePostgresRevision,
        NodePostgresTableInfo,
        NodePostgresTokenUsage,
    } from 'src/ts/storage/sql/nodeStorageTypes'

    interface Props {
        close?: () => void
    }

    let { close = () => {} }: Props = $props()

    let currentTab = $state<DbExplorerTabType>('tables')
    let configEnabled = $state<boolean | null>(null)
    let tables = $state<NodePostgresTableInfo[]>([])
    let revisions = $state<NodePostgresRevision[]>([])
    let tokenUsage = $state<NodePostgresTokenUsage[]>([])
    let busy = $state(false)
    let error = $state('')

    // Thumbnail cache for Bot avatars in Stats tab
    let thumbnailUrls = new SvelteMap<string, string>()
    const thumbnailLoads = new SvelteSet<string>()
    let thumbnailCacheDisposed = false
    let remoteBotStats = $state<BotChatStats[] | null>(null)

    const rootKeys = ["loreBook", "lowSpecMode"] as const
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(rootKeys)
            const sql = await getSqlStorage()
            return sql.setting.getMany(rootKeys)
        },
    })
    const loreBook = $derived(settingsQuery.data?.loreBook ?? [])
    const lowSpecMode = $derived(settingsQuery.data?.lowSpecMode ?? false)
    const moduleCountQuery = createSqlQuery({
        domains: ["module"],
        query: async () => {
            const sql = await getSqlStorage()
            return sql.module.count()
        },
    })
    const moduleCount = $derived(moduleCountQuery.data ?? 0)

    // ── 봇별 및 전체 통계 계산 ──
    const botStats = $derived.by<BotChatStats[]>(() => {
        if (remoteBotStats && remoteBotStats.length > 0) {
            return remoteBotStats
        }
        // Character and chat documents live exclusively in SQL storage.
        // Without the node stats backend there is no in-memory corpus to
        // scan, so report no rows instead of hydrating every character.
        return []
    })

    const overallStats = $derived.by<DbOverallStats>(() => {
        let totalSessions = 0
        let totalMessages = 0
        for (const b of botStats) {
            totalSessions += b.totalSessions
            totalMessages += b.totalMessages
        }
        let totalInputTokens = 0
        let totalOutputTokens = 0
        for (const t of tokenUsage) {
            totalInputTokens += t.totalInputTokens || 0
            totalOutputTokens += t.totalOutputTokens || 0
        }
        let totalRows = 0
        for (const t of tables) {
            totalRows += t.rowCount || 0
        }

        return {
            totalCharacters: botStats.length,
            totalSessions,
            totalMessages,
            totalInputTokens,
            totalOutputTokens,
            totalTokens: totalInputTokens + totalOutputTokens,
            totalModules: moduleCount,
            totalLorebooks: loreBook.length,
            totalTables: tables.length,
            totalRows
        }
    })

    function getNodeStorage() {
        if (!(forageStorage.realStorage instanceof NodeStorage)) {
            throw new Error('Node storage is not available')
        }
        return forageStorage.realStorage
    }

    /**
     * Revokes an object URL when it uses the blob protocol.
     * blob 프로토콜을 사용하는 객체 URL을 해제합니다.
     *
     * @param url - Candidate object URL. 후보 객체 URL입니다.
     */
    function revokeBlobUrl(url: string | undefined) {
        if (url?.startsWith('blob:')) URL.revokeObjectURL(url)
    }

    /**
     * Evicts the oldest thumbnail URLs until the cache fits the limit.
     * 캐시가 한도에 맞을 때까지 가장 오래된 썸네일 URL을 제거합니다.
     *
     * @param maxEntries - Maximum number of cached URLs. 캐시할 최대 URL 수입니다.
     */
    function trimThumbnailCache(maxEntries: number) {
        while (thumbnailUrls.size > maxEntries) {
            const oldestKey = thumbnailUrls.keys().next().value
            if (!oldestKey) break
            revokeBlobUrl(thumbnailUrls.get(oldestKey))
            thumbnailUrls.delete(oldestKey)
        }
    }

    /**
     * Stores a thumbnail URL and evicts stale entries.
     * 썸네일 URL을 저장하고 오래된 항목을 제거합니다.
     *
     * @param key - Avatar asset key. 아바타 에셋 키입니다.
     * @param url - Resolved thumbnail URL. 확인된 썸네일 URL입니다.
     */
    function setThumbnailUrl(key: string, url: string) {
        if (thumbnailCacheDisposed) {
            revokeBlobUrl(url)
            return
        }
        const previous = thumbnailUrls.get(key)
        if (previous && previous !== url) revokeBlobUrl(previous)
        thumbnailUrls.set(key, url)
        trimThumbnailCache(lowSpecMode ? 64 : 256)
    }

    /**
     * Checks whether the key is already a directly usable URL.
     * 키가 이미 직접 사용 가능한 URL인지 확인합니다.
     *
     * @param key - Avatar asset key or URL. 아바타 에셋 키 또는 URL입니다.
     * @returns Whether the key can be used directly. 키를 직접 사용할 수 있는지 여부입니다.
     */
    function isDirectThumbnailUrl(key: string) {
        return key.startsWith('data:') || key.startsWith('http:') || key.startsWith('https:')
    }

    /**
     * Copies thumbnail bytes into a standalone ArrayBuffer BlobPart.
     * 썸네일 바이트를 독립적인 ArrayBuffer BlobPart로 복사합니다.
     *
     * @param data - Thumbnail bytes to copy. 복사할 썸네일 바이트입니다.
     * @returns Copied bytes backed by a plain ArrayBuffer. 일반 ArrayBuffer로 저장된 복사된 바이트입니다.
     */
    function copyBlobBytes(data: Uint8Array): ArrayBuffer {
        const buffer = new ArrayBuffer(data.byteLength)
        new Uint8Array(buffer).set(data)
        return buffer
    }

    /**
     * Reads one avatar thumbnail from node storage.
     * 노드 저장소에서 아바타 썸네일 하나를 읽습니다.
     *
     * @param key - Avatar asset key. 아바타 에셋 키입니다.
     * @returns Thumbnail bytes, or null when unavailable. 썸네일 바이트 또는 사용할 수 없으면 null입니다.
     */
    async function readNodeThumbnail(key: string): Promise<Uint8Array | null> {
        try {
            const data = await getNodeStorage().getItem(key)
            return data && data.length > 0 ? new Uint8Array(data) : null
        } catch {
            return null
        }
    }

    /**
     * Reads one avatar thumbnail from browser asset storage.
     * 브라우저 에셋 저장소에서 아바타 썸네일 하나를 읽습니다.
     *
     * @param key - Avatar asset key. 아바타 에셋 키입니다.
     * @returns Thumbnail bytes, or null when unavailable. 썸네일 바이트 또는 사용할 수 없으면 null입니다.
     */
    async function readForageThumbnail(key: string): Promise<Uint8Array | null> {
        try {
            const data: unknown = await forageStorage.getItem(key)
            return data instanceof Uint8Array && data.length > 0
                ? new Uint8Array(data)
                : null
        } catch {
            return null
        }
    }

    async function loadThumbnail(key: string) {
        if (!key || thumbnailUrls.has(key) || thumbnailLoads.has(key)) return
        thumbnailLoads.add(key)
        try {
            if (isDirectThumbnailUrl(key)) {
                setThumbnailUrl(key, key)
                return
            }
            const data = await readNodeThumbnail(key) ?? await readForageThumbnail(key)
            if (!data) return
            const blob = new Blob([copyBlobBytes(data)], { type: getMimeType(key) })
            setThumbnailUrl(key, URL.createObjectURL(blob))
        } finally {
            thumbnailLoads.delete(key)
        }
    }

    function clearThumbnailCache() {
        for (const url of thumbnailUrls.values()) {
            URL.revokeObjectURL(url)
        }
        thumbnailUrls = new SvelteMap()
    }

    async function refreshTables() {
        busy = true
        error = ''
        try {
            const storage = getNodeStorage().sql
            const config = await storage.getServerConfig()
            configEnabled = config.enabled
            tables = config.enabled ? await storage.table.list() : []
            revisions = config.enabled ? await storage.revision.list() : []
            tokenUsage = config.enabled ? await storage.stats.tokenUsage() : []
            remoteBotStats = config.enabled && typeof storage.stats.botChats === 'function' ? await storage.stats.botChats() : null
        } catch (err) {
            error = `${err}`
        } finally {
            busy = false
        }
    }

    onMount(() => {
        void refreshTables()
    })

    onDestroy(() => {
        thumbnailCacheDisposed = true
        clearThumbnailCache()
        thumbnailLoads.clear()
    })
</script>

<svelte:window
    onkeydown={(e: KeyboardEvent) => {
        if (e.key === 'Escape') {
            close()
        }
    }}
/>

<!-- Backdrop Overlay -->
<div
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-0 sm:p-3 md:p-5 lg:p-6 animate-in fade-in duration-200"
    onclick={close}
    role="presentation"
>
    <!-- Modal Container -->
    <div
        class="flex h-full w-full sm:h-[94vh] sm:max-h-[980px] sm:max-w-6xl md:max-w-7xl lg:max-w-[110rem] flex-col overflow-hidden rounded-none sm:rounded-2xl border-0 sm:border border-darkborderc bg-bgcolor text-textcolor shadow-2xl animate-in zoom-in-95 duration-200"
        onclick={(e) => e.stopPropagation()}
        role="presentation"
    >
        <!-- Modal Header Bar -->
        <div class="flex items-center justify-between gap-2 border-b border-darkborderc p-2.5 sm:p-3 shrink-0 bg-darkbg select-none">
            <div class="flex items-center gap-2.5 min-w-0">
                <div class="flex h-8 w-8 sm:h-9 sm:w-9 items-center justify-center rounded-xl bg-blue-500/10 text-blue-400 border border-blue-500/20 shrink-0">
                    <TableIcon class="h-4 w-4 sm:h-5 sm:w-5" />
                </div>
                <div class="min-w-0">
                    <h2 class="text-sm sm:text-base font-bold truncate text-textcolor">{m.postgresDbExplorer()}</h2>
                    <p class="hidden sm:block text-xs text-textcolor2 truncate">{m.postgresDbExplorerDescription()}</p>
                </div>
            </div>

            <div class="flex items-center gap-2 shrink-0">
                {#if configEnabled !== null}
                    <span class="rounded-full px-2.5 py-0.5 text-[11px] font-medium {configEnabled ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30' : 'bg-darkbutton text-textcolor2'}">
                        {configEnabled ? m.postgresStatusEnabled() : m.postgresStatusDisabled()}
                    </span>
                {/if}
                <Button size="sm" disabled={busy} onclick={refreshTables}>
                    <span class="hidden sm:inline">{m.postgresDbExplorerRefresh()}</span>
                    <RefreshCwIcon size={14} class="sm:hidden {busy ? 'animate-spin' : ''}" />
                </Button>
                <button class="cursor-pointer p-1.5 text-textcolor2 hover:text-green-500 rounded-lg hover:bg-darkbutton transition-colors" onclick={close}>
                    <XIcon size={18} />
                </button>
            </div>
        </div>

        <!-- 4-Tab Navigation Bar -->
        <DbExplorerTabNav
            {currentTab}
            tableCount={tables.length}
            revisionCount={revisions.length}
            botCount={botStats.length}
            onSelectTab={(tab: DbExplorerTabType) => {
                currentTab = tab
            }}
        />

        <!-- Main Content Area: Zero-waste flex for Tables tab, scroll for others -->
        {#if currentTab === 'tables'}
            <main class="flex-1 flex flex-col min-h-0 overflow-hidden">
                {#if error}
                    <div class="m-3 rounded-xl border border-draculared/50 bg-draculared/10 p-3 text-xs text-draculared">
                        {error}
                    </div>
                {/if}

                {#if configEnabled === null}
                    <div class="flex flex-1 items-center justify-center text-sm text-textcolor2">
                        <RefreshCwIcon size={20} class="animate-spin mr-2 text-blue-400" />
                        <span>{m.postgresStatusLoading()}</span>
                    </div>
                {:else if !configEnabled}
                    <!-- 데이터베이스 비활성화 시 설정 탭 유도 배너 -->
                    <div class="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-6 sm:p-8 text-center max-w-2xl mx-auto my-auto">
                        <div class="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-500/20 text-amber-300 mb-4">
                            <SettingsIcon size={28} />
                        </div>
                        <h3 class="text-base sm:text-lg font-bold text-textcolor">{m.dbExplorerDisabledBanner()}</h3>
                        <p class="mt-1.5 text-xs sm:text-sm text-textcolor2">{m.dbExplorerDisabledDesc()}</p>
                        <div class="mt-6 flex justify-center">
                            <Button className="bg-selected hover:opacity-90 font-medium px-5 py-2" onclick={() => currentTab = 'config'}>
                                {m.dbExplorerGoToConfig()}
                            </Button>
                        </div>
                    </div>
                {:else}
                    <DbTableExplorerTab
                        {tables}
                        {configEnabled}
                        onRefreshAll={refreshTables}
                        onGoToConfig={() => currentTab = 'config'}
                        loadTableData={(table: string, options: { offset?: number; limit?: number; sortColumn?: string; sortOrder?: 'asc' | 'desc'; search?: string; columns?: string[] }) => getNodeStorage().sql.table.data(table, options)}
                    />
                {/if}
            </main>
        {:else}
            <main class="flex-1 overflow-y-auto p-3 sm:p-5 min-h-0 scrollbar-thin">
                {#if error}
                    <div class="mb-4 rounded-xl border border-draculared/50 bg-draculared/10 p-3.5 text-sm text-draculared">
                        {error}
                    </div>
                {/if}

                <!-- TAB 2: CONFIG (데이터베이스 설정) -->
                {#if currentTab === 'config'}
                    <DbConfigTab onConfigChanged={refreshTables} />
                {/if}

                <!-- TAB 3: STATS (통계 대시보드) -->
                {#if currentTab === 'stats'}
                    <DbStatsTab
                        {botStats}
                        {tokenUsage}
                        {overallStats}
                        {thumbnailUrls}
                        onLoadThumbnail={loadThumbnail}
                    />
                {/if}

                <!-- TAB 4: HISTORY (리비전 히스토리) -->
                {#if currentTab === 'history'}
                    <DbHistoryTab
                        {revisions}
                        onRevisionRestored={refreshTables}
                    />
                {/if}
            </main>
        {/if}
    </div>
</div>
