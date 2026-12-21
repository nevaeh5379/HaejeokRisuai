<script lang="ts">
    import { onDestroy, onMount } from 'svelte'
    import { SvelteMap, SvelteSet } from 'svelte/reactivity'
    import { CircleAlertIcon } from '@lucide/svelte'
    import * as m from "src/paraglide/messages";import { alertConfirm, alertError, alertNormal } from 'src/ts/gui/alert'
    import { getMimeType } from 'src/ts/media'
    import StorageExplorerHeader from './StorageExplorer/StorageExplorerHeader.svelte'
    import StorageExplorerSidebar from './StorageExplorer/StorageExplorerSidebar.svelte'
    import BotAnalysisTab from './StorageExplorer/tabs/BotAnalysisTab.svelte'
    import ModuleAnalysisTab from './StorageExplorer/tabs/ModuleAnalysisTab.svelte'
    import BackendConfigTab from './StorageExplorer/tabs/BackendConfigTab.svelte'
    import FilesExplorerTab from './StorageExplorer/tabs/FilesExplorerTab.svelte'
    import BotInspectorModal from './StorageExplorer/modals/BotInspectorModal.svelte'
    import ModuleInspectorModal from './StorageExplorer/modals/ModuleInspectorModal.svelte'
    import FilePreviewModal from './StorageExplorer/modals/FilePreviewModal.svelte'
    import StorageProgressHud from './StorageExplorer/components/StorageProgressHud.svelte'
    import {
        formatBytes,
        generateKeyCandidates,
        getNodeStorage,
        readImageFromTarget,
        runStorageAnalysis
    } from './StorageExplorer/utils'
    import type { NodeBackupConfig } from 'src/ts/storage/sql/nodeStorageTypes'
    import type {
        AssetStorageType,
        AssetUsageMap,
        BotStorageInfo,
        ModuleStorageInfo,
        NodeS3ProgressEvent,
        NodeS3ServerConfig,
        NodeStorageAssetDetails,
        NodeStorageAssetItem,
        NodeStorageSummary,
        TabType,
        ViewTarget
    } from './StorageExplorer/types'
    import {
        createStorageExplorerSettingsBackendForm,
        createStorageExplorerSettingsImageBlob,
        findStorageExplorerSettingsImage,
        getStorageExplorerSettingsErrorMessage,
        resolveStorageExplorerSettingsViewTarget,
    } from './StorageExplorerSettingsHelpers'

    interface Props {
        close?: () => void
    }

    const { close = () => {} }: Props = $props()

    let currentTab = $state<TabType>('bots')
    let viewTarget = $state<ViewTarget>('s3')
    let mobileSidebarOpen = $state(false)

    let loading = $state(true)
    let busy = $state(false)
    let loadError = $state('')

    // Storage summary (all storages)
    let storageSummary = $state<NodeStorageSummary | null>(null)
    let backupConfig = $state<NodeBackupConfig | null>(null)

    // Backend config
    let config = $state<NodeS3ServerConfig | null>(null)
    let enabled = $state(false)
    let storageType = $state<AssetStorageType>('fs')
    let endpoint = $state('')
    let bucket = $state('risuai-assets')
    let region = $state('us-east-1')
    let accessKeyId = $state('')
    let secretAccessKey = $state('')
    let forcePathStyle = $state(true)
    let autoCreateBucket = $state(true)
    let testingConnection = $state(false)

    // Azure SQL fields
    let azureServer = $state('')
    let azureDatabase = $state('')
    let azureUser = $state('')
    let azurePassword = $state('')
    let azurePort = $state('1433')

    // Tasks & Migration
    let migrating = $state(false)
    let rollingBack = $state(false)
    let purgingLocal = $state(false)
    let cleaningOrphans = $state(false)
    let activeTask = $state<'migrate' | 'rollback' | null>(null)
    let progressData = $state<NodeS3ProgressEvent | null>(null)

    // Target asset details
    let assetDetails = $state<NodeStorageAssetDetails | null>(null)
    const assetMap: Map<string, NodeStorageAssetItem> = new SvelteMap()

    // Analyzed bot and module data
    let botAnalysis = $state<BotStorageInfo[]>([])
    let moduleAnalysis = $state<ModuleStorageInfo[]>([])
    let orphanAssets = $state<NodeStorageAssetItem[]>([])
    let orphanSizeBytes = $state(0)
    const assetUsageMap: AssetUsageMap = new SvelteMap()

    const missingBotAssetsCount = $derived(botAnalysis.reduce((sum, b) => sum + b.missingAssetsCount, 0))
    const missingModuleAssetsCount = $derived(moduleAnalysis.reduce((sum, m) => sum + m.missingAssetsCount, 0))
    const totalMissingAssets = $derived(missingBotAssetsCount + missingModuleAssetsCount)

    // Modals state
    let selectedBot = $state<BotStorageInfo | null>(null)
    let selectedModule = $state<ModuleStorageInfo | null>(null)
    let previewAssetKey = $state<string | null>(null)
    let previewImageUrl = $state<string | null>(null)

    // SQL asset catalog sync
    let resyncingCatalog = $state(false)

    // File selection
    const selectedFileKeys: Set<string> = new SvelteSet()

    // Thumbnail cache
    const thumbnailUrls: Map<string, string> = new SvelteMap()
    const pendingThumbnails = new SvelteSet<string>()
    let thumbnailBatchTimer: ReturnType<typeof setTimeout> | null = null
    const pendingBatchUpdates = new SvelteMap<string, string>()
    let thumbnailGeneration = 0

    function flushThumbnailBatch() {
        if (pendingBatchUpdates.size === 0) return
        for (const [k, v] of pendingBatchUpdates.entries()) {
            thumbnailUrls.set(k, v)
        }
        pendingBatchUpdates.clear()
        thumbnailBatchTimer = null
    }

    function scheduleThumbnailUpdate(key: string, url: string) {
        pendingBatchUpdates.set(key, url)
        if (!thumbnailBatchTimer) {
            thumbnailBatchTimer = setTimeout(flushThumbnailBatch, 32)
        }
    }

    function clearThumbnailCache() {
        thumbnailGeneration++
        if (thumbnailBatchTimer) {
            clearTimeout(thumbnailBatchTimer)
            thumbnailBatchTimer = null
        }
        for (const url of thumbnailUrls.values()) {
            URL.revokeObjectURL(url)
        }
        for (const url of pendingBatchUpdates.values()) {
            URL.revokeObjectURL(url)
        }
        thumbnailUrls.clear()
        pendingBatchUpdates.clear()
        pendingThumbnails.clear()
    }

    /**
     * Applies a server configuration to the editable backend form.
     * 서버 구성을 편집 가능한 백엔드 폼에 적용합니다.
     *
     * @param nextConfig - Server configuration to apply. 적용할 서버 구성입니다.
     */
    function applyBackendConfig(nextConfig: NodeS3ServerConfig) {
        const form = createStorageExplorerSettingsBackendForm(nextConfig)
        config = nextConfig
        enabled = form.enabled
        storageType = form.storageType
        endpoint = form.endpoint
        bucket = form.bucket
        region = form.region
        forcePathStyle = form.forcePathStyle
        autoCreateBucket = form.autoCreateBucket
        accessKeyId = form.accessKeyId
        azureServer = form.azureServer
        azureDatabase = form.azureDatabase
        azureUser = form.azureUser
        azurePort = form.azurePort
    }

    /**
     * Loads the active server configuration and resolves the explorer target.
     * 활성 서버 구성을 불러오고 탐색기 표시 대상을 결정합니다.
     *
     * @param storage - Node storage client. 노드 저장소 클라이언트입니다.
     */
    async function loadStorageConfiguration(storage: ReturnType<typeof getNodeStorage>) {
        try {
            storageSummary = await storage.s3.getStorageSummary()
            applyBackendConfig(storageSummary.config)
        } catch {
            applyBackendConfig(await storage.s3.getServerConfig())
        }
        viewTarget = resolveStorageExplorerSettingsViewTarget(storageType, enabled)
    }

    /**
     * Applies a completed storage analysis result to the UI state.
     * 완료된 저장소 분석 결과를 UI 상태에 적용합니다.
     *
     * @param result - Storage analysis result. 저장소 분석 결과입니다.
     */
    function applyAnalysisResult(result: Awaited<ReturnType<typeof runStorageAnalysis>>) {
        botAnalysis = result.bots
        moduleAnalysis = result.modules
        orphanAssets = result.orphanAssets
        orphanSizeBytes = result.orphanSizeBytes
        assetUsageMap.clear()
        for (const [key, usages] of result.assetUsageMap) {
            assetUsageMap.set(key, usages)
        }
    }

    /**
     * Prompts for an empty S3 catalog and resyncs it when confirmed.
     * 비어 있는 S3 카탈로그를 확인한 뒤 승인되면 다시 동기화합니다.
     *
     * @param storage - Node storage client. 노드 저장소 클라이언트입니다.
     * @returns Whether the empty catalog was resynced. 빈 카탈로그 재동기화 여부입니다.
     */
    async function promptAndResyncEmptyCatalog(storage: ReturnType<typeof getNodeStorage>): Promise<boolean> {
        if (viewTarget !== 's3' || !assetDetails?.catalogEmpty) return false
        const shouldPopulate = await alertConfirm(m.storageEmptyCatalogConfirm())
        if (!shouldPopulate) return false
        resyncingCatalog = true
        try {
            const result = await storage.s3.resyncAssetCatalog()
            alertNormal(m.storageResyncCatalogSuccess({ count: result.count }))
            await loadTargetAssets(false)
            return true
        } catch (error) {
            void alertError(error)
            return false
        } finally {
            resyncingCatalog = false
        }
    }

    async function loadData() {
        loading = true
        loadError = ''
        try {
            const storage = getNodeStorage()
            await loadStorageConfiguration(storage)
            try {
                backupConfig = await storage.sql.getBackupStatus()
            } catch {
                backupConfig = null
            }
            await loadTargetAssets()
        } catch (error: unknown) {
            loadError = getStorageExplorerSettingsErrorMessage(error)
        } finally {
            loading = false
        }
    }

    async function refreshBackupConfig() {
        try {
            const storage = getNodeStorage()
            backupConfig = await storage.sql.getBackupStatus()
        } catch {
            backupConfig = null
        }
    }

    async function loadTargetAssets(promptForEmptyCatalog = true) {
        try {
            const storage = getNodeStorage()
            assetDetails = await storage.s3.getAssetDetails(viewTarget)
            if (promptForEmptyCatalog && await promptAndResyncEmptyCatalog(storage)) return

            const map = new SvelteMap<string, NodeStorageAssetItem>()
            for (const item of assetDetails.assets) {
                map.set(item.key, item)
            }
            assetMap.clear()
            for (const [key, item] of map) {
                assetMap.set(key, item)
            }
            applyAnalysisResult(await runStorageAnalysis(assetMap, assetDetails))
        } catch (err: unknown) {
            console.warn('Failed to load asset details for target:', viewTarget, err)
            assetDetails = {
                storageType: viewTarget,
                totalObjects: 0,
                totalSizeBytes: 0,
                assets: []
            }
            assetMap.clear()
            applyAnalysisResult(await runStorageAnalysis(assetMap, assetDetails))
        }
    }

    async function switchViewTarget(target: ViewTarget) {
        if (viewTarget === target) return
        viewTarget = target
        loading = true
        selectedFileKeys.clear()
        clearThumbnailCache()
        await loadTargetAssets()
        loading = false
    }

    async function loadThumbnail(key: string) {
        if (!key || thumbnailUrls.has(key) || pendingBatchUpdates.has(key) || pendingThumbnails.has(key)) return
        pendingThumbnails.add(key)
        const generation = thumbnailGeneration
        const target = viewTarget
        try {
            const image = await findStorageExplorerSettingsImage(
                generateKeyCandidates(key),
                (candidate) => readImageFromTarget(candidate, target),
                () => generation === thumbnailGeneration,
            )
            if (!image) return
            const blob = createStorageExplorerSettingsImageBlob(image.data, getMimeType(image.key))
            scheduleThumbnailUpdate(key, URL.createObjectURL(blob))
        } finally {
            if (generation === thumbnailGeneration) pendingThumbnails.delete(key)
        }
    }

    async function testConnection() {
        testingConnection = true
        try {
            const storage = getNodeStorage()
            if (storageType === 'azuresql') {
                const result = await storage.s3.testConnection({
                    enabled: true,
                    storageType: 'azuresql',
                    azureServer: azureServer.trim(),
                    azureDatabase: azureDatabase.trim(),
                    azureUser: azureUser.trim(),
                    azurePassword,
                    azurePort: parseInt(azurePort, 10) || 1433
                })
                if (result.success) {
                    alertNormal(result.message || m.azureSqlConnectionSuccess())
                } else {
                    void alertError(result.message || m.azureSqlConnectionFailed())
                }
            } else {
                const result = await storage.s3.testConnection({
                    enabled: true,
                    storageType: 's3',
                    endpoint: endpoint.trim(),
                    bucket: bucket.trim(),
                    region: region.trim(),
                    accessKeyId: accessKeyId.trim(),
                    secretAccessKey: secretAccessKey.trim(),
                    forcePathStyle,
                    autoCreateBucket
                })
                if (result.success) {
                    alertNormal(result.message || m.s3ConnectionSuccess())
                } else {
                    void alertError(result.message || m.s3ConnectionFailed())
                }
            }
        } catch (error) {
            void alertError(error)
        } finally {
            testingConnection = false
        }
    }

    /**
     * Persists the backend configuration for the selected storage type.
     * 선택한 저장 유형에 대한 백엔드 구성을 저장합니다.
     *
     * @param storage - Node storage client. 노드 저장소 클라이언트입니다.
     */
    async function configureBackend(storage: ReturnType<typeof getNodeStorage>) {
        if (storageType === 'azuresql') {
            await storage.s3.configureServer({
                enabled,
                storageType: 'azuresql',
                azureServer: azureServer.trim(),
                azureDatabase: azureDatabase.trim(),
                azureUser: azureUser.trim(),
                azurePassword: azurePassword || undefined,
                azurePort: parseInt(azurePort, 10) || 1433
            })
            return
        }
        if (storageType === 's3') {
            await storage.s3.configureServer({
                enabled,
                storageType: 's3',
                endpoint: endpoint.trim(),
                bucket: bucket.trim(),
                region: region.trim(),
                accessKeyId: accessKeyId.trim() || undefined,
                secretAccessKey: secretAccessKey.trim() || undefined,
                forcePathStyle,
                autoCreateBucket
            })
            return
        }
        await storage.s3.configureServer({
            enabled: false,
            storageType: 'fs'
        })
    }

    async function applyConfiguration() {
        if (!config || config.managedByEnvironment || busy) return
        if (!await alertConfirm(m.s3ApplyConfirm())) return

        busy = true
        try {
            await configureBackend(getNodeStorage())
            alertNormal(m.s3ApplySuccess())
            setTimeout(() => location.reload(), 300)
        } catch (error) {
            void alertError(error)
            busy = false
        }
    }

    async function migrateToS3() {
        if (!config?.enabled) {
            void alertError(m.s3MustBeEnabledToMigrate())
            return
        }
        if (!await alertConfirm(m.s3MigrateConfirm())) return

        migrating = true
        activeTask = 'migrate'
        progressData = {
            type: 'progress',
            current: 0,
            total: 0,
            percentage: 0,
            migrated: 0,
            skipped: 0
        }

        try {
            const storage = getNodeStorage()
            const result = await storage.s3.migrateLocalToS3((event) => {
                progressData = event
            })
            alertNormal(m.s3MigrateSuccess({ migrated: result.migrated, skipped: result.skipped, total: result.total }))
            await loadData()
        } catch (error) {
            void alertError(error)
        } finally {
            migrating = false
            activeTask = null
            progressData = null
        }
    }

    async function rollbackToLocal() {
        if (!await alertConfirm(m.s3RollbackConfirm())) return

        rollingBack = true
        activeTask = 'rollback'
        progressData = {
            type: 'progress',
            current: 0,
            total: 0,
            percentage: 0,
            downloaded: 0
        }

        try {
            const storage = getNodeStorage()
            const result = await storage.s3.rollbackS3ToLocal((event) => {
                progressData = event
            })
            alertNormal(m.s3RollbackSuccess({ downloaded: result.downloaded, total: result.total }))
            await loadData()
        } catch (error) {
            void alertError(error)
        } finally {
            rollingBack = false
            activeTask = null
            progressData = null
        }
    }

    async function cleanOrphanAssets() {
        if (orphanAssets.length === 0) return
        const formattedSize = formatBytes(orphanSizeBytes)
        if (!await alertConfirm(m.storageCleanOrphanConfirm({ count: orphanAssets.length, size: formattedSize }))) {
            return
        }

        cleaningOrphans = true
        try {
            const storage = getNodeStorage()
            const keysToDelete = orphanAssets.map((a) => a.key)
            const result = await storage.s3.deleteAssetKeys(keysToDelete, viewTarget)
            alertNormal(m.storageCleanOrphanSuccess({ count: result.deleted, size: formattedSize }))
            await loadData()
        } catch (error) {
            void alertError(error)
        } finally {
            cleaningOrphans = false
        }
    }

    async function resyncAssetCatalog() {
        if (resyncingCatalog || viewTarget !== 's3') return
        if (!await alertConfirm(m.storageResyncCatalogConfirm())) return

        resyncingCatalog = true
        try {
            const storage = getNodeStorage()
            const result = await storage.s3.resyncAssetCatalog()
            alertNormal(m.storageResyncCatalogSuccess({ count: result.count }))
            await loadTargetAssets()
        } catch (error) {
            void alertError(error)
        } finally {
            resyncingCatalog = false
        }
    }

    async function purgeLocalFsAssets() {
        const localSize = storageSummary?.localFs.totalSizeBytes ?? 0
        const formattedSize = formatBytes(localSize)
        if (!await alertConfirm(m.storagePurgeLocalFsConfirm({ size: formattedSize }))) {
            return
        }

        purgingLocal = true
        try {
            const storage = getNodeStorage()
            const result = await storage.s3.cleanLocalFs()
            alertNormal(m.storagePurgeLocalFsSuccess({ count: result.deleted, size: formatBytes(result.freedBytes) }))
            await loadData()
        } catch (error) {
            void alertError(error)
        } finally {
            purgingLocal = false
        }
    }

    async function deleteSingleFile(key: string) {
        if (await alertConfirm(m.storageDeleteConfirm({ count: 1 }))) {
            busy = true
            try {
                const storage = getNodeStorage()
                await storage.s3.deleteAssetKeys([key], viewTarget)
                selectedFileKeys.delete(key)
                await loadData()
            } catch (error) {
                void alertError(error)
            } finally {
                busy = false
            }
        }
    }

    async function deleteSelectedFiles() {
        if (selectedFileKeys.size === 0) return
        if (!await alertConfirm(m.storageDeleteConfirm({ count: selectedFileKeys.size }))) return

        busy = true
        try {
            const storage = getNodeStorage()
            const keysToDelete = Array.from(selectedFileKeys)
            const result = await storage.s3.deleteAssetKeys(keysToDelete, viewTarget)
            alertNormal(m.storageDeleteSuccess({ count: result.deleted }))
            selectedFileKeys.clear()
            await loadData()
        } catch (error) {
            void alertError(error)
        } finally {
            busy = false
        }
    }

    function toggleSelectFile(key: string) {
        if (selectedFileKeys.has(key)) {
            selectedFileKeys.delete(key)
        } else {
            selectedFileKeys.add(key)
        }
    }

    function toggleSelectAll(currentList: NodeStorageAssetItem[]) {
        if (selectedFileKeys.size === currentList.length && currentList.length > 0) {
            selectedFileKeys.clear()
        } else {
            selectedFileKeys.clear()
            for (const file of currentList) {
                selectedFileKeys.add(file.key)
            }
        }
    }

    async function openPreview(key: string) {
        previewAssetKey = key
        try {
            const data = await readImageFromTarget(key, viewTarget)
            if (data && data.length > 0) {
                const blob = createStorageExplorerSettingsImageBlob(data, getMimeType(key))
                previewImageUrl = URL.createObjectURL(blob)
            }
        } catch {
            previewImageUrl = null
        }
    }

    function closePreview() {
        previewAssetKey = null
        if (previewImageUrl) {
            URL.revokeObjectURL(previewImageUrl)
            previewImageUrl = null
        }
    }

    onMount(() => {
        void loadData()
    })

    onDestroy(() => {
        clearThumbnailCache()
        if (previewImageUrl) {
            URL.revokeObjectURL(previewImageUrl)
        }
    })
</script>

<svelte:window
    onkeydown={(e: KeyboardEvent) => {
        if (e.key === 'Escape') {
            if (previewAssetKey) {
                closePreview()
            } else if (selectedBot) {
                selectedBot = null
            } else if (selectedModule) {
                selectedModule = null
            } else {
                close()
            }
        }
    }}
/>

<!-- Desktop Backdrop Overlay / Mobile Full-Screen Container -->
<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-0 sm:p-4 md:p-6 lg:p-8 animate-in fade-in duration-200"
    onclick={close}
>
    <!-- Floating Window (Desktop) / Fullscreen (Mobile) -->
    <div
        class="flex h-full w-full sm:h-[92vh] sm:max-h-[960px] sm:max-w-6xl md:max-w-7xl lg:max-w-[110rem] flex-row overflow-hidden rounded-none sm:rounded-2xl border-0 sm:border border-darkborderc bg-bgcolor text-textcolor shadow-2xl animate-in zoom-in-95 duration-200"
        onclick={(e) => e.stopPropagation()}
    >
        <!-- Desktop Left Sidebar (Visible on md+) -->
        <div class="hidden md:flex md:w-64 lg:w-72 md:shrink-0 h-full">
            <StorageExplorerSidebar
                {currentTab}
                {viewTarget}
                {storageSummary}
                {config}
                {backupConfig}
                botCount={botAnalysis.length}
                moduleCount={moduleAnalysis.length}
                fileCount={assetDetails?.totalObjects ?? 0}
                orphanCount={orphanAssets.length}
                {orphanSizeBytes}
                {missingBotAssetsCount}
                {missingModuleAssetsCount}
                {totalMissingAssets}
                {purgingLocal}
                {cleaningOrphans}
                {busy}
                onSelectTab={(t: TabType) => { currentTab = t }}
                onPurgeLocalFs={purgeLocalFsAssets}
                onCleanOrphans={cleanOrphanAssets}
            />
        </div>

        <!-- Mobile Drawer Overlay Sidebar (< md) -->
        {#if mobileSidebarOpen}
            <!-- Backdrop for mobile drawer -->
            <div
                class="fixed inset-0 z-40 bg-black/60 backdrop-blur-xs md:hidden"
                onclick={() => (mobileSidebarOpen = false)}
            ></div>
            <!-- Drawer container -->
            <div class="fixed inset-y-0 left-0 z-50 w-72 max-w-[85vw] md:hidden shadow-2xl animate-in slide-in-from-left duration-200">
                <StorageExplorerSidebar
                    {currentTab}
                    {viewTarget}
                    {storageSummary}
                    {config}
                    {backupConfig}
                    botCount={botAnalysis.length}
                    moduleCount={moduleAnalysis.length}
                    fileCount={assetDetails?.totalObjects ?? 0}
                    orphanCount={orphanAssets.length}
                    {orphanSizeBytes}
                    {missingBotAssetsCount}
                    {missingModuleAssetsCount}
                    {totalMissingAssets}
                    {purgingLocal}
                    {cleaningOrphans}
                    {busy}
                    onSelectTab={(t: TabType) => {
                        currentTab = t
                        mobileSidebarOpen = false
                    }}
                    onPurgeLocalFs={purgeLocalFsAssets}
                    onCleanOrphans={cleanOrphanAssets}
                    onClose={() => (mobileSidebarOpen = false)}
                />
            </div>
        {/if}

        <!-- Right Main Panel: Header + Content -->
        <div class="flex flex-1 flex-col min-w-0 h-full overflow-hidden">
            <!-- Header with Breadcrumb & Actions -->
            <StorageExplorerHeader
                {currentTab}
                {viewTarget}
                {loading}
                {busy}
                onToggleMobileSidebar={() => (mobileSidebarOpen = !mobileSidebarOpen)}
                onRefresh={loadData}
                onClose={close}
            />

            <!-- Main Content Area -->
            <main class="flex-1 overflow-y-auto p-3 sm:p-5 min-h-0">
                {#if loadError}
                    <div class="mb-4 flex items-center gap-2 rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-300">
                        <CircleAlertIcon class="h-5 w-5 shrink-0" />
                        <span>{loadError}</span>
                    </div>
                {/if}

                <!-- TAB 1: BOTS -->
                {#if currentTab === 'bots'}
                    <BotAnalysisTab
                        bots={botAnalysis}
                        {viewTarget}
                        {storageSummary}
                        {config}
                        {busy}
                        {thumbnailUrls}
                        onLoadThumbnail={loadThumbnail}
                        onSelectBot={(bot: BotStorageInfo) => { selectedBot = bot }}
                        onSwitchTarget={switchViewTarget}
                    />
                {/if}

                <!-- TAB 2: MODULES -->
                {#if currentTab === 'modules'}
                    <ModuleAnalysisTab
                        modules={moduleAnalysis}
                        {viewTarget}
                        {storageSummary}
                        {config}
                        {busy}
                        {thumbnailUrls}
                        onLoadThumbnail={loadThumbnail}
                        onSelectModule={(mod: ModuleStorageInfo) => { selectedModule = mod }}
                        onSwitchTarget={switchViewTarget}
                    />
                {/if}

                <!-- TAB 3: BACKEND CONFIG -->
                {#if currentTab === 'backend'}
                    <BackendConfigTab
                        {config}
                        {storageSummary}
                        {storageType}
                        bind:endpoint
                        bind:bucket
                        bind:region
                        bind:accessKeyId
                        bind:secretAccessKey
                        bind:forcePathStyle
                        bind:autoCreateBucket
                        bind:azureServer
                        bind:azureDatabase
                        bind:azureUser
                        bind:azurePassword
                        bind:azurePort
                        {busy}
                        {testingConnection}
                        {migrating}
                        {rollingBack}
                        {purgingLocal}
                        {backupConfig}
                        onSelectBackend={(type: AssetStorageType) => {
                            storageType = type
                            enabled = type !== 'fs'
                        }}
                        onTestConnection={testConnection}
                        onApplyConfiguration={applyConfiguration}
                        onMigrateToS3={migrateToS3}
                        onRollbackToLocal={rollbackToLocal}
                        onPurgeLocalFs={purgeLocalFsAssets}
                        onBackupUpdated={refreshBackupConfig}
                    />
                {/if}

                <!-- TAB 4: ALL FILES EXPLORER -->
                {#if currentTab === 'files'}
                    <FilesExplorerTab
                        {assetDetails}
                        {orphanAssets}
                        {viewTarget}
                        {storageSummary}
                        {config}
                        {selectedFileKeys}
                        {resyncingCatalog}
                        {busy}
                        {thumbnailUrls}
                        {assetUsageMap}
                        onLoadThumbnail={loadThumbnail}
                        onOpenPreview={openPreview}
                        onToggleSelectFile={toggleSelectFile}
                        onToggleSelectAll={toggleSelectAll}
                        onDeleteSingleFile={deleteSingleFile}
                        onDeleteSelectedFiles={deleteSelectedFiles}
                        onResyncCatalog={resyncAssetCatalog}
                        onSwitchTarget={switchViewTarget}
                    />
                {/if}
            </main>
        </div>
    </div>
</div>

<!-- BOT ASSET INSPECTOR MODAL -->
{#if selectedBot}
    <BotInspectorModal
        bot={selectedBot}
        {thumbnailUrls}
        onLoadThumbnail={loadThumbnail}
        onOpenPreview={openPreview}
        onClose={() => selectedBot = null}
    />
{/if}

<!-- MODULE ASSET INSPECTOR MODAL -->
{#if selectedModule}
    <ModuleInspectorModal
        module={selectedModule}
        {thumbnailUrls}
        onLoadThumbnail={loadThumbnail}
        onOpenPreview={openPreview}
        onClose={() => selectedModule = null}
    />
{/if}

<!-- LIGHTBOX IMAGE PREVIEW MODAL -->
<FilePreviewModal
    assetKey={previewAssetKey}
    imageUrl={previewImageUrl}
    onClose={closePreview}
/>

<!-- REAL-TIME FLOATING PROGRESS HUD -->
<StorageProgressHud
    {activeTask}
    {progressData}
/>
