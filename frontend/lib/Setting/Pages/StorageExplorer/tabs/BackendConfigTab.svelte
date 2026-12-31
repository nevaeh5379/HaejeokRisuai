<script lang="ts">
    import { describeBoundaryError } from '@risuai/protocol/boundaries/error.ts'
    import { onMount } from 'svelte'
    import {
        AlertCircleIcon,
        ArrowRightLeftIcon,
        CircleQuestionMarkIcon,
        DatabaseIcon,
        DownloadIcon,
        FolderArchiveIcon,
        HardDriveIcon,
        LayersIcon,
        RefreshCwIcon,
        ServerIcon,
        ShieldCheckIcon,
        Trash2Icon,
        UploadIcon,
        ZapIcon
    } from '@lucide/svelte'
    import * as m from "src/paraglide/messages";
    import Button from 'src/lib/UI/GUI/Button.svelte'
    import CheckInput from 'src/lib/UI/GUI/CheckInput.svelte'
    import TextInput from 'src/lib/UI/GUI/TextInput.svelte'
    import { alertConfirm, alertError, alertNormal } from 'src/ts/gui/alert'
    import type { NodeVectorCacheStats } from 'src/ts/storage/files/nodeStorage'
    import { getNodeStorage } from '../utils'
    import type { NodeBackupConfig } from 'src/ts/storage/sql/nodeStorageTypes'
    import type { AssetStorageType, NodeS3ServerConfig, NodeStorageSummary } from '../types'
    import BackupDatabaseSection from './BackupDatabaseSection.svelte'
    import VectorCacheSection from './VectorCacheSection.svelte'

    interface Props {
        config: NodeS3ServerConfig | null
        storageSummary: NodeStorageSummary | null
        storageType: AssetStorageType
        endpoint: string
        bucket: string
        region: string
        accessKeyId: string
        secretAccessKey: string
        forcePathStyle: boolean
        autoCreateBucket: boolean
        azureServer: string
        azureDatabase: string
        azureUser: string
        azurePassword: string
        azurePort: string
        busy: boolean
        testingConnection: boolean
        migrating: boolean
        rollingBack: boolean
        purgingLocal: boolean
        backupConfig?: NodeBackupConfig | null
        onSelectBackend: (type: AssetStorageType) => void
        onTestConnection: () => void
        onApplyConfiguration: () => void
        onMigrateToS3: () => void
        onRollbackToLocal: () => void
        onPurgeLocalFs: () => void
        onBackupUpdated?: () => void
    }

    let {
        config,
        storageSummary,
        storageType,
        endpoint = $bindable(),
        bucket = $bindable(),
        region = $bindable(),
        accessKeyId = $bindable(),
        secretAccessKey = $bindable(),
        forcePathStyle = $bindable(),
        autoCreateBucket = $bindable(),
        azureServer = $bindable(),
        azureDatabase = $bindable(),
        azureUser = $bindable(),
        azurePassword = $bindable(),
        azurePort = $bindable(),
        busy,
        testingConnection,
        migrating,
        rollingBack,
        purgingLocal,
        backupConfig = null,
        onSelectBackend,
        onTestConnection,
        onApplyConfiguration,
        onMigrateToS3,
        onRollbackToLocal,
        onPurgeLocalFs,
        onBackupUpdated
    }: Props = $props()

    let activeSection = $state<'assets' | 'backup' | 'cache'>('assets')

    let vectorCache = $state<NodeVectorCacheStats | null>(null)
    let vectorCacheLoading = $state(false)
    let vectorCacheClearing = $state(false)
    let vectorCacheError = $state('')
    let backupStatus = $state<NodeBackupConfig | null>(null)

    async function refreshVectorCache() {
        if (vectorCacheLoading) return
        vectorCacheLoading = true
        vectorCacheError = ''
        try {
            vectorCache = await getNodeStorage().vectorCacheStats()
        } catch (error) {
            vectorCacheError = describeBoundaryError(error)
        } finally {
            vectorCacheLoading = false
        }
    }

    async function clearVectorCacheNow() {
        if (vectorCacheClearing || !await alertConfirm('현재 사용자의 서버 벡터/임베딩 캐시를 모두 비우시겠습니까? 필요할 때 자동으로 다시 생성됩니다.')) return
        vectorCacheClearing = true
        try {
            const cleared = await getNodeStorage().clearVectorCache()
            alertNormal(`벡터 캐시를 정리했습니다. 디스크 ${cleared.vector.diskIndexes}개, 메모리 ${cleared.vector.memoryIndexes}개, 쿼리 ${cleared.query.entries}개를 제거했습니다.`)
            await refreshVectorCache()
        } catch (error) {
            void alertError(error)
        } finally {
            vectorCacheClearing = false
        }
    }

    onMount(() => {
        void refreshVectorCache()
    })
</script>

<div class="w-full space-y-5 select-none">
    <!-- Sub-navigation Header: Asset Storage vs Backup Database -->
    <div class="flex flex-wrap items-center justify-between gap-3 border-b border-darkborderc pb-3">
        <div class="flex items-center gap-1.5 rounded-xl border border-darkborderc bg-darkbg p-1 text-xs">
            <button
                type="button"
                class="flex items-center gap-2 rounded-lg px-3.5 py-1.5 transition-all cursor-pointer {activeSection === 'assets' ? 'bg-selected text-textcolor font-semibold shadow-xs' : 'text-textcolor2 hover:text-textcolor'}"
                onclick={() => activeSection = 'assets'}
            >
                <HardDriveIcon class="h-4 w-4 shrink-0" />
                <span>{m.storageTabBackend()}</span>
                {#if config}
                    <span class="rounded-full bg-darkbutton px-1.5 py-0.2 text-[10px] font-mono text-textcolor2 border border-darkborderc/40">
                        {config.storageType.toUpperCase()}
                    </span>
                {/if}
            </button>

            <button
                type="button"
                class="flex items-center gap-2 rounded-lg px-3.5 py-1.5 transition-all cursor-pointer {activeSection === 'backup' ? 'bg-selected text-textcolor font-semibold shadow-xs' : 'text-textcolor2 hover:text-textcolor'}"
                onclick={() => activeSection = 'backup'}
            >
                <ShieldCheckIcon class="h-4 w-4 shrink-0" />
                <span>{m.sqlBackupTitle()}</span>
                {#if backupStatus?.configured}
                    <span class="rounded-full px-1.5 py-0.2 text-[10px] font-mono shrink-0 {backupStatus.enabled ? 'bg-darkbutton border border-darkborderc text-textcolor flex items-center gap-1' : 'bg-darkbutton text-textcolor2'}">
                        {#if backupStatus.enabled}
                            <span class="h-1.5 w-1.5 rounded-full bg-emerald-400"></span>
                        {/if}
                        {backupStatus.enabled ? m.storageActive() : m.storageInactive()}
                    </span>
                {/if}
            </button>

            <button
                type="button"
                class="flex items-center gap-2 rounded-lg px-3.5 py-1.5 transition-all cursor-pointer {activeSection === 'cache' ? 'bg-selected text-textcolor font-semibold shadow-xs' : 'text-textcolor2 hover:text-textcolor'}"
                onclick={() => {
                    activeSection = 'cache'
                    void refreshVectorCache()
                }}
            >
                <ZapIcon class="h-4 w-4 shrink-0" />
                <span>Vector Cache</span>
                {#if vectorCache}
                    <span class="rounded-full bg-darkbutton px-1.5 py-0.2 text-[10px] font-mono text-textcolor2 border border-darkborderc/40">
                        {vectorCache.vector.disk.indexes}
                    </span>
                {/if}
            </button>
        </div>
    </div>

    <!-- ══════════════════════════════════════════════════════════════ -->
    <!-- SECTION 1: ASSET STORAGE BACKEND                              -->
    <!-- ══════════════════════════════════════════════════════════════ -->
    {#if activeSection === 'assets'}
        <!-- Backend Selector: Segment Cards (Full Width) -->
        <div class="rounded-2xl border border-darkborderc bg-darkbg p-4 sm:p-5 shadow-xs space-y-4">
            <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex items-center gap-2">
                    <h3 class="text-sm sm:text-base font-bold text-textcolor flex items-center gap-2">
                        <LayersIcon class="h-4.5 w-4.5 text-textcolor" />
                        <span>{m.storageBackendSelect()}</span>
                    </h3>
                    <button
                        type="button"
                        class="text-textcolor2 hover:text-textcolor transition-colors cursor-pointer p-0.5"
                        title={m.storageBackendSelectDescription()}
                        onclick={() => alertNormal(m.storageBackendSelectDescription())}
                        aria-label="도움말"
                    >
                        <CircleQuestionMarkIcon size={14} />
                    </button>
                </div>
            </div>

            {#if config?.managedByEnvironment}
                <div class="flex items-start gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs text-amber-200">
                    <AlertCircleIcon class="h-4 w-4 shrink-0 mt-0.5 text-amber-400" />
                    <span class="leading-relaxed">{m.s3EnvironmentManaged()}</span>
                </div>
            {/if}

            <!-- Segment Cards Grid (3 Columns) -->
            <div class="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:gap-3.5">
                <!-- Local FS Card -->
                <button
                    type="button"
                    class="group relative flex items-center justify-between rounded-xl border p-3.5 sm:p-4 text-left transition-all duration-150 cursor-pointer {storageType === 'fs' ? 'border-indigo-500/50 bg-indigo-500/10 text-textcolor ring-1 ring-indigo-500/30 shadow-xs font-medium' : 'border-darkborderc bg-bgcolor/40 hover:border-indigo-500/30 hover:bg-darkbg text-textcolor2'} {config?.managedByEnvironment ? 'pointer-events-none opacity-60' : ''}"
                    onclick={() => onSelectBackend('fs')}
                    disabled={config?.managedByEnvironment}
                    title={m.storageBackendFsDesc()}
                >
                    <div class="flex items-center gap-3 min-w-0">
                        <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-darkbutton text-indigo-400 border border-darkborderc">
                            <FolderArchiveIcon class="h-4.5 w-4.5" />
                        </div>
                        <div class="min-w-0">
                            <div class="text-xs sm:text-sm font-bold text-textcolor">{m.storageBackendLocalFs()}</div>
                            <div class="text-[11px] text-textcolor2 truncate">서버 로컬 디스크</div>
                        </div>
                    </div>
                    {#if config?.storageType === 'fs'}
                        <span class="rounded-full bg-indigo-500/15 border border-indigo-500/30 px-2 py-0.5 text-[10px] font-semibold text-indigo-300 shrink-0 flex items-center gap-1">
                            <span class="h-1.5 w-1.5 rounded-full bg-emerald-400"></span>
                            {m.storageActive()}
                        </span>
                    {/if}
                </button>

                <!-- S3 Card -->
                <button
                    type="button"
                    class="group relative flex items-center justify-between rounded-xl border p-3.5 sm:p-4 text-left transition-all duration-150 cursor-pointer {storageType === 's3' ? 'border-blue-500/50 bg-blue-500/10 text-textcolor ring-1 ring-blue-500/30 shadow-xs font-medium' : 'border-darkborderc bg-bgcolor/40 hover:border-blue-500/30 hover:bg-darkbg text-textcolor2'} {config?.managedByEnvironment ? 'pointer-events-none opacity-60' : ''}"
                    onclick={() => onSelectBackend('s3')}
                    disabled={config?.managedByEnvironment}
                    title={m.storageBackendS3Desc()}
                >
                    <div class="flex items-center gap-3 min-w-0">
                        <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-darkbutton text-blue-400 border border-darkborderc">
                            <ServerIcon class="h-4.5 w-4.5" />
                        </div>
                        <div class="min-w-0">
                            <div class="text-xs sm:text-sm font-bold text-textcolor">{m.storageBackendS3()}</div>
                            <div class="text-[11px] text-textcolor2 truncate">RustFS, MinIO, S3, R2</div>
                        </div>
                    </div>
                    {#if config?.storageType === 's3' && config.enabled}
                        <span class="rounded-full bg-blue-500/15 border border-blue-500/30 px-2 py-0.5 text-[10px] font-semibold text-blue-300 shrink-0 flex items-center gap-1">
                            <span class="h-1.5 w-1.5 rounded-full bg-emerald-400"></span>
                            {m.storageActive()}
                        </span>
                    {/if}
                </button>

                <!-- Azure SQL Card -->
                <button
                    type="button"
                    class="group relative flex items-center justify-between rounded-xl border p-3.5 sm:p-4 text-left transition-all duration-150 cursor-pointer {storageType === 'azuresql' ? 'border-sky-500/50 bg-sky-500/10 text-textcolor ring-1 ring-sky-500/30 shadow-xs font-medium' : 'border-darkborderc bg-bgcolor/40 hover:border-sky-500/30 hover:bg-darkbg text-textcolor2'} {config?.azureManagedByEnvironment ? 'pointer-events-none opacity-60' : ''}"
                    onclick={() => onSelectBackend('azuresql')}
                    disabled={config?.azureManagedByEnvironment}
                    title={m.storageBackendAzureSqlDesc()}
                >
                    <div class="flex items-center gap-3 min-w-0">
                        <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-darkbutton text-sky-400 border border-darkborderc">
                            <DatabaseIcon class="h-4.5 w-4.5" />
                        </div>
                        <div class="min-w-0">
                            <div class="text-xs sm:text-sm font-bold text-textcolor">{m.storageBackendAzureSql()}</div>
                            <div class="text-[11px] text-textcolor2 truncate">Azure SQL / MSSQL Blob</div>
                        </div>
                    </div>
                    {#if config?.storageType === 'azuresql' && config.enabled}
                        <span class="rounded-full bg-sky-500/15 border border-sky-500/30 px-2 py-0.5 text-[10px] font-semibold text-sky-300 shrink-0 flex items-center gap-1">
                            <span class="h-1.5 w-1.5 rounded-full bg-emerald-400"></span>
                            {m.storageActive()}
                        </span>
                    {/if}
                </button>
            </div>
        </div>

        <!-- 2-Column Responsive Layout: Connection Form & Tools (Desktop lg:grid-cols-12) -->
        <div class="grid grid-cols-1 lg:grid-cols-12 gap-5 sm:gap-6 items-start">
            <!-- Left Main Column: Connection Form (7 cols) -->
            <div class="lg:col-span-7 xl:col-span-7 space-y-5">
                <!-- S3 Config Form -->
                {#if storageType === 's3'}
                    <div class="rounded-2xl border border-darkborderc bg-darkbg p-4 sm:p-6 shadow-xs space-y-5">
                        <div class="flex items-center justify-between border-b border-darkborderc/60 pb-3">
                            <div class="flex items-center gap-2">
                                <h4 class="text-sm sm:text-base font-bold text-textcolor flex items-center gap-2">
                                    <ServerIcon class="h-4.5 w-4.5 text-blue-400" />
                                    <span>{m.storageConnectionSettings()} (S3 / RustFS)</span>
                                </h4>
                                <button
                                    type="button"
                                    class="text-textcolor2 hover:text-textcolor transition-colors cursor-pointer p-0.5"
                                    title={m.s3StorageDescription()}
                                    onclick={() => alertNormal(m.s3StorageDescription())}
                                    aria-label="도움말"
                                >
                                    <CircleQuestionMarkIcon size={14} />
                                </button>
                            </div>
                        </div>

                        <div class="space-y-4">
                            <!-- S3 Endpoint (Full Width) -->
                            <div>
                                <div class="flex items-center gap-1.5">
                                    <label class="block text-xs font-medium text-textcolor2" for="s3-endpoint">{m.s3Endpoint()}</label>
                                    <button
                                        type="button"
                                        class="text-textcolor2/70 hover:text-textcolor transition-colors cursor-pointer"
                                        title={m.s3EndpointHint()}
                                        onclick={() => alertNormal(m.s3EndpointHint())}
                                        aria-label="엔드포인트 도움말"
                                    >
                                        <CircleQuestionMarkIcon size={13} />
                                    </button>
                                </div>
                                <TextInput id="s3-endpoint" bind:value={endpoint} fullwidth={true} disabled={config?.managedByEnvironment} placeholder="http://127.0.0.1:9000" className="mt-1 text-xs" />
                            </div>

                            <!-- Bucket Name & Region (2 Columns) -->
                            <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                <div>
                                    <label class="block text-xs font-medium text-textcolor2" for="s3-bucket">{m.s3Bucket()}</label>
                                    <TextInput id="s3-bucket" bind:value={bucket} fullwidth={true} disabled={config?.managedByEnvironment} placeholder="risuai-assets" className="mt-1 text-xs" />
                                </div>

                                <div>
                                    <label class="block text-xs font-medium text-textcolor2" for="s3-region">{m.s3Region()}</label>
                                    <TextInput id="s3-region" bind:value={region} fullwidth={true} disabled={config?.managedByEnvironment} placeholder="us-east-1" className="mt-1 text-xs" />
                                </div>
                            </div>

                            <!-- Access Key & Secret Key (2 Columns) -->
                            <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                <div>
                                    <label class="block text-xs font-medium text-textcolor2" for="s3-access-key">{m.s3AccessKeyId()}</label>
                                    <TextInput id="s3-access-key" bind:value={accessKeyId} fullwidth={true} disabled={config?.managedByEnvironment} placeholder="rustfsadmin" className="mt-1 text-xs" />
                                </div>

                                <div>
                                    <label class="block text-xs font-medium text-textcolor2" for="s3-secret-key">{m.s3SecretAccessKey()}</label>
                                    <TextInput id="s3-secret-key" bind:value={secretAccessKey} hideText={true} fullwidth={true} disabled={config?.managedByEnvironment} placeholder={config?.hasSecretAccessKey ? '•••••••••••• (저장됨 / 변경 시 입력)' : 'rustfsadmin'} className="mt-1 text-xs" />
                                </div>
                            </div>
                        </div>

                        <!-- Checkbox Options -->
                        <div class="rounded-xl border border-darkborderc/80 bg-bgcolor/40 p-3.5 space-y-2.5 text-xs">
                            <div class="flex items-center gap-2">
                                <CheckInput bind:check={forcePathStyle} name={m.s3ForcePathStyle()} />
                                <button
                                    type="button"
                                    class="text-textcolor2/70 hover:text-textcolor p-0.5 transition-colors cursor-pointer"
                                    title="RustFS, MinIO, 로컬 S3 에뮬레이터 환경에서 필수입니다."
                                    onclick={() => alertNormal('RustFS, MinIO, 로컬 S3 에뮬레이터 환경에서 필수입니다.')}
                                    aria-label="도움말"
                                >
                                    <CircleQuestionMarkIcon size={14} />
                                </button>
                            </div>
                            <div class="flex items-center gap-2 pt-2 border-t border-darkborderc/40">
                                <CheckInput bind:check={autoCreateBucket} name={m.s3AutoCreateBucket()} />
                                <button
                                    type="button"
                                    class="text-textcolor2/70 hover:text-textcolor p-0.5 transition-colors cursor-pointer"
                                    title="버킷이 존재하지 않을 경우 첫 업로드 시 자동으로 생성합니다."
                                    onclick={() => alertNormal('버킷이 존재하지 않을 경우 첫 업로드 시 자동으로 생성합니다.')}
                                    aria-label="도움말"
                                >
                                    <CircleQuestionMarkIcon size={14} />
                                </button>
                            </div>
                        </div>

                        {#if !config?.managedByEnvironment}
                            <div class="flex flex-wrap items-center gap-2.5 pt-3 border-t border-darkborderc/60">
                                <Button disabled={busy || testingConnection} onclick={onTestConnection}>
                                    {testingConnection ? m.s3Testing() : m.s3TestConnection()}
                                </Button>

                                <Button className="bg-selected hover:opacity-90 font-medium" disabled={busy} onclick={onApplyConfiguration}>
                                    {busy ? m.s3Applying() : m.s3Apply()}
                                </Button>
                            </div>
                        {/if}
                    </div>
                {:else if storageType === 'azuresql'}
                    <!-- Azure SQL Form Fields -->
                    <div class="rounded-2xl border border-darkborderc bg-darkbg p-4 sm:p-6 shadow-xs space-y-5">
                        <div class="flex items-center justify-between border-b border-darkborderc/60 pb-3">
                            <div class="flex items-center gap-2">
                                <h4 class="text-sm sm:text-base font-bold text-textcolor flex items-center gap-2">
                                    <DatabaseIcon class="h-4.5 w-4.5 text-sky-400" />
                                    <span>{m.storageAzureSqlConnectionSettings()}</span>
                                </h4>
                                <button
                                    type="button"
                                    class="text-textcolor2 hover:text-textcolor transition-colors cursor-pointer p-0.5"
                                    title={m.storageBackendAzureSqlDesc()}
                                    onclick={() => alertNormal(m.storageBackendAzureSqlDesc())}
                                    aria-label="도움말"
                                >
                                    <CircleQuestionMarkIcon size={14} />
                                </button>
                            </div>
                        </div>

                        {#if config?.azureManagedByEnvironment}
                            <div class="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs text-amber-200">
                                {m.azureSqlManagedByEnv()}
                            </div>
                        {/if}

                        <div class="space-y-4">
                            <!-- Host & Port (2 Columns) -->
                            <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
                                <div class="sm:col-span-2">
                                    <label class="block text-xs font-medium text-textcolor2" for="azure-server">{m.azureSqlHost()}</label>
                                    <TextInput id="azure-server" bind:value={azureServer} fullwidth={true} disabled={config?.azureManagedByEnvironment} placeholder="your-server.database.windows.net" className="mt-1 text-xs" />
                                </div>

                                <div>
                                    <label class="block text-xs font-medium text-textcolor2" for="azure-port">{m.azureSqlPort()}</label>
                                    <TextInput id="azure-port" bind:value={azurePort} fullwidth={true} disabled={config?.azureManagedByEnvironment} placeholder="1433" className="mt-1 text-xs" />
                                </div>
                            </div>

                            <!-- Database Name (Full Width) -->
                            <div>
                                <label class="block text-xs font-medium text-textcolor2" for="azure-database">{m.azureSqlDatabase()}</label>
                                <TextInput id="azure-database" bind:value={azureDatabase} fullwidth={true} disabled={config?.azureManagedByEnvironment} placeholder="risuai_assets" className="mt-1 text-xs" />
                            </div>

                            <!-- Username & Password (2 Columns) -->
                            <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                <div>
                                    <label class="block text-xs font-medium text-textcolor2" for="azure-user">{m.azureSqlUser()}</label>
                                    <TextInput id="azure-user" bind:value={azureUser} fullwidth={true} disabled={config?.azureManagedByEnvironment} placeholder="admin" className="mt-1 text-xs" />
                                </div>

                                <div>
                                    <label class="block text-xs font-medium text-textcolor2" for="azure-password">{m.azureSqlPassword()}</label>
                                    <TextInput id="azure-password" bind:value={azurePassword} hideText={true} fullwidth={true} disabled={config?.azureManagedByEnvironment} placeholder={config?.hasAzurePassword ? '•••••••••••• (저장됨 / 변경 시 입력)' : ''} className="mt-1 text-xs" />
                                </div>
                            </div>
                        </div>

                        {#if !config?.azureManagedByEnvironment}
                            <div class="flex flex-wrap items-center gap-2.5 pt-3 border-t border-darkborderc/60">
                                <Button disabled={busy || testingConnection} onclick={onTestConnection}>
                                    {testingConnection ? m.s3Testing() : m.s3TestConnection()}
                                </Button>

                                <Button className="bg-selected hover:opacity-90 font-medium" disabled={busy} onclick={onApplyConfiguration}>
                                    {busy ? m.s3Applying() : m.s3Apply()}
                                </Button>
                            </div>
                        {/if}
                    </div>
                {:else}
                    <!-- Local FS Info & Apply -->
                    <div class="rounded-2xl border border-darkborderc bg-darkbg p-4 sm:p-6 shadow-xs space-y-4">
                        <div class="flex items-center justify-between border-b border-darkborderc/60 pb-3">
                            <div class="flex items-center gap-2">
                                <h4 class="text-sm sm:text-base font-bold text-textcolor flex items-center gap-2">
                                    <FolderArchiveIcon class="h-4.5 w-4.5 text-indigo-400" />
                                    <span>{m.storageBackendLocalFs()}</span>
                                </h4>
                                <button
                                    type="button"
                                    class="text-textcolor2 hover:text-textcolor transition-colors cursor-pointer p-0.5"
                                    title={m.storageBackendFsDesc()}
                                    onclick={() => alertNormal(m.storageBackendFsDesc())}
                                    aria-label="도움말"
                                >
                                    <CircleQuestionMarkIcon size={14} />
                                </button>
                            </div>
                        </div>

                        <div class="rounded-xl border border-darkborderc bg-bgcolor/40 p-4 space-y-1.5 text-xs text-textcolor2">
                            <p class="font-medium text-textcolor">기본 로컬 디스크 저장소 모드</p>
                            <p class="text-[11px] leading-relaxed">별도의 외부 클라우드 설정 없이 서버 로컬 디스크(`data/assets`)에 미디어 에셋을 저장합니다.</p>
                        </div>

                        {#if !config?.managedByEnvironment}
                            <div class="pt-2">
                                <Button
                                    className="bg-selected hover:opacity-90 font-medium"
                                    disabled={busy || (!config?.enabled && config?.storageType === 'fs')}
                                    onclick={onApplyConfiguration}
                                >
                                    {busy ? m.s3Applying() : m.s3Apply()}
                                </Button>
                            </div>
                        {/if}
                    </div>
                {/if}
            </div>

            <!-- Right Sidebar Column: Migration & Maintenance Tools (5 cols) -->
            <div class="lg:col-span-5 xl:col-span-5 space-y-5">
                <!-- Migration & Rollback Tools -->
                <div class="rounded-2xl border border-darkborderc bg-darkbg p-4 sm:p-5 shadow-xs space-y-4">
                    <div class="flex items-center justify-between border-b border-darkborderc/60 pb-3">
                        <h4 class="text-sm font-bold text-textcolor flex items-center gap-2">
                            <ArrowRightLeftIcon class="h-4 w-4 text-textcolor" />
                            <span>{m.s3StatsAndTools()}</span>
                        </h4>
                        <button
                            type="button"
                            class="text-textcolor2 hover:text-textcolor transition-colors cursor-pointer p-0.5"
                            title={m.s3StatsAndToolsDescription()}
                            onclick={() => alertNormal(m.s3StatsAndToolsDescription())}
                            aria-label="도움말"
                        >
                            <CircleQuestionMarkIcon size={14} />
                        </button>
                    </div>

                    <div class="space-y-2.5">
                        <!-- Migration Action Item -->
                        <div class="flex items-center justify-between gap-3 rounded-xl border border-darkborderc/80 bg-bgcolor/40 p-3">
                            <div class="flex items-center gap-3 min-w-0">
                                <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-darkbutton text-textcolor border border-darkborderc">
                                    <UploadIcon class="h-4 w-4" />
                                </div>
                                <div class="min-w-0">
                                    <div class="text-xs font-bold text-textcolor">
                                        {config?.storageType === 'azuresql' ? m.azureSqlStorageMigrateFromLocal() : m.s3MigrateFromLocal()}
                                    </div>
                                    <div class="text-[11px] text-textcolor2 truncate">로컬 에셋을 외부 스토리지로 업로드</div>
                                </div>
                            </div>
                            <Button
                                size="sm"
                                disabled={migrating || !config?.enabled}
                                onclick={onMigrateToS3}
                                className="shrink-0 inline-flex items-center gap-1.5 font-medium"
                            >
                                {#if migrating}
                                    <RefreshCwIcon class="h-3.5 w-3.5 animate-spin" />
                                    <span>{m.s3Migrating()}</span>
                                {:else}
                                    <UploadIcon class="h-3.5 w-3.5" />
                                    <span>{m.storageUpload()}</span>
                                {/if}
                            </Button>
                        </div>

                        <!-- Rollback Action Item -->
                        <div class="flex items-center justify-between gap-3 rounded-xl border border-darkborderc/80 bg-bgcolor/40 p-3">
                            <div class="flex items-center gap-3 min-w-0">
                                <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-darkbutton text-textcolor border border-darkborderc">
                                    <DownloadIcon class="h-4 w-4" />
                                </div>
                                <div class="min-w-0">
                                    <div class="text-xs font-bold text-textcolor">
                                        {config?.storageType === 'azuresql' ? m.azureSqlStorageRollbackToLocal() : m.s3RollbackToLocal()}
                                    </div>
                                    <div class="text-[11px] text-textcolor2 truncate">외부 에셋을 로컬 디스크로 다운로드</div>
                                </div>
                            </div>
                            <Button
                                size="sm"
                                disabled={rollingBack || !config?.enabled}
                                onclick={onRollbackToLocal}
                                className="shrink-0 inline-flex items-center gap-1.5 font-medium"
                            >
                                {#if rollingBack}
                                    <RefreshCwIcon class="h-3.5 w-3.5 animate-spin" />
                                    <span>{m.s3RollingBack()}</span>
                                {:else}
                                    <DownloadIcon class="h-3.5 w-3.5" />
                                    <span>{m.storageDownload()}</span>
                                {/if}
                            </Button>
                        </div>

                        <!-- Purge Redundant Local Files (if applicable) -->
                        {#if config?.enabled && (storageSummary?.localFs.totalObjects ?? 0) > 0}
                            <div class="flex items-center justify-between gap-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3">
                                <div class="flex items-center gap-3 min-w-0">
                                    <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-rose-500/20 text-rose-400 border border-rose-500/40">
                                        <Trash2Icon class="h-4 w-4" />
                                    </div>
                                    <div class="min-w-0">
                                        <div class="text-xs font-bold text-rose-200">
                                            {m.storagePurgeLocalFs()}
                                        </div>
                                        <div class="text-[11px] text-rose-300/80 truncate">
                                            중복 로컬 파일 {(storageSummary?.localFs.totalObjects ?? 0).toLocaleString()}개 정리
                                        </div>
                                    </div>
                                </div>
                                <Button
                                    size="sm"
                                    className="shrink-0 inline-flex items-center gap-1.5 bg-rose-600/30 hover:bg-rose-600/50 text-rose-200 border-rose-500/40 font-medium"
                                    disabled={purgingLocal || busy}
                                    onclick={onPurgeLocalFs}
                                >
                                    {#if purgingLocal}
                                        <RefreshCwIcon class="h-3.5 w-3.5 animate-spin" />
                                        <span>{m.storagePurging()}</span>
                                    {:else}
                                        <Trash2Icon class="h-3.5 w-3.5" />
                                        <span>정리</span>
                                    {/if}
                                </Button>
                            </div>
                        {/if}
                    </div>
                </div>
            </div>
        </div>
    {/if}

    <!-- ══════════════════════════════════════════════════════════════ -->
    <!-- SECTION 2: VECTOR / EMBEDDING CACHE                          -->
    <!-- ══════════════════════════════════════════════════════════════ -->
    {#if activeSection === 'cache'}
        <VectorCacheSection
            stats={vectorCache}
            loading={vectorCacheLoading}
            clearing={vectorCacheClearing}
            error={vectorCacheError}
            onRefresh={refreshVectorCache}
            onClear={clearVectorCacheNow}
        />
    {/if}
    <!-- ══════════════════════════════════════════════════════════════ -->
    <!-- SECTION 3: BACKUP DATABASE                                   -->
    <!-- ══════════════════════════════════════════════════════════════ -->
    {#if activeSection === 'backup'}
        <BackupDatabaseSection
            busy={busy}
            initialConfig={backupConfig}
            onUpdated={onBackupUpdated}
            onStatusChange={(status: NodeBackupConfig | null) => backupStatus = status}
        />
    {/if}
</div>
