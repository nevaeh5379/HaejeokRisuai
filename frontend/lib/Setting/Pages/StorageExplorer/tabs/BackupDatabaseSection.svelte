<script lang="ts">
    import { onMount } from 'svelte'
    import {
        CircleQuestionMarkIcon,
        ClockIcon,
        DatabaseIcon,
        RefreshCwIcon,
        ShieldCheckIcon,
        ShieldIcon,
        Trash2Icon,
        ZapIcon
    } from '@lucide/svelte'
    import * as m from "src/paraglide/messages";
    import Button from 'src/lib/UI/GUI/Button.svelte'
    import CheckInput from 'src/lib/UI/GUI/CheckInput.svelte'
    import NumberInput from 'src/lib/UI/GUI/NumberInput.svelte'
    import TextInput from 'src/lib/UI/GUI/TextInput.svelte'
    import { alertConfirm, alertError, alertNormal } from 'src/ts/gui/alert'
    import { getNodeStorage } from '../utils'
    import {
        buildSqlVendorParams,
        isSqlVendorParamsComplete,
        type DbVendor,
        type NodeBackupConfig,
        type NodeBackupProgressEvent,
        type SqlVendorConnectionParams,
        type SqlVendorFormValues
    } from 'src/ts/storage/sql/nodeStorageTypes'
    import type { JsonObject, JsonValue } from "@risuai/protocol/json.ts"

    interface Props {
        busy: boolean
        initialConfig?: NodeBackupConfig | null
        onUpdated?: () => void
        onStatusChange?: (status: NodeBackupConfig | null) => void
    }

    const { busy, initialConfig, onUpdated, onStatusChange }: Props = $props()

    let localBackup = $state<NodeBackupConfig | null>(null)
    let backupLoadError = $state('')
    let backupTesting = $state(false)
    let backupResyncing = $state(false)
    let backupRestoring = $state(false)
    let backupRemoving = $state(false)
    let backupApplying = $state(false)
    let backupProgressData = $state<NodeBackupProgressEvent | null>(null)

    let backupVendor = $state<DbVendor>('postgres')
    let backupPgConnectionString = $state('')
    let backupOracleUser = $state('')
    let backupOraclePassword = $state('')
    let backupOracleTnsAlias = $state('')
    let backupOracleWalletPath = $state('')
    let backupOracleWalletPassword = $state('')
    let backupAzureHost = $state('')
    let backupAzureDatabase = $state('')
    let backupAzureUsername = $state('')
    let backupAzurePassword = $state('')
    let backupAzurePort = $state(1433)
    let backupPoolMax = $state(10)
    let backupMirroring = $state(true)
    let backupSnapshotEnabled = $state(false)
    let backupSnapshotInterval = $state(60)

    /**
     * Stores a backup status snapshot and forwards it to the parent page.
     * 백업 상태 스냅샷을 저장하고 상위 페이지로 전달합니다.
     *
     * @param status - New backup status, or null when unknown. 새로운 백업 상태이며, 알 수 없는 경우 null입니다.
     */
    function setLocalBackup(status: NodeBackupConfig | null) {
        localBackup = status
        onStatusChange?.(status)
    }

    /**
     * Reads a string field from untyped SQL vendor params JSON.
     * 타입 없는 SQL 벤더 파라미터 JSON에서 문자열 필드를 읽습니다.
     *
     * @param value - Raw JSON value. 원시 JSON 값입니다.
     * @returns The string value, or an empty string. 문자열 값이며, 없으면 빈 문자열입니다.
     */
    function jsonString(value: JsonValue): string {
        return typeof value === "string" ? value : ""
    }

    /**
     * Reads a nonzero number field from untyped SQL vendor params JSON.
     * 타입 없는 SQL 벤더 파라미터 JSON에서 0이 아닌 숫자 필드를 읽습니다.
     *
     * @param value - Raw JSON value. 원시 JSON 값입니다.
     * @param fallback - Value used when the field is not a nonzero number. 필드가 0이 아닌 숫자가 아닐 때 사용하는 값입니다.
     * @returns The numeric value or the fallback. 숫자 값 또는 대체값입니다.
     */
    function jsonNumber(value: JsonValue, fallback: number): number {
        return typeof value === "number" && value !== 0 ? value : fallback
    }

    /**
     * Fills the backup form fields with vendor-specific connection params.
     * 벤더별 연결 파라미터로 백업 폼 필드를 채웁니다.
     *
     * @param vendor - Selected SQL vendor. 선택된 SQL 벤더입니다.
     * @param params - Raw vendor params JSON. 원시 벤더 파라미터 JSON입니다.
     */
    function applyVendorParams(vendor: DbVendor, params: JsonObject) {
        backupPgConnectionString = jsonString(params.connectionString)
        backupPoolMax = jsonNumber(params.poolMax, 10)
        if (vendor === 'oracle') {
            backupOracleUser = jsonString(params.user)
            backupOracleTnsAlias = jsonString(params.tnsAlias)
            backupOracleWalletPath = jsonString(params.walletPath)
        } else if (vendor === 'azure') {
            backupAzureHost = jsonString(params.server)
            backupAzureDatabase = jsonString(params.database)
            backupAzureUsername = jsonString(params.user)
            backupAzurePort = jsonNumber(params.port, 1433)
        }
    }

    /**
     * Applies a configured backup status to the local state and form fields.
     * 구성된 백업 상태를 로컬 상태와 폼 필드에 적용합니다.
     *
     * @param source - Backup status to apply. 적용할 백업 상태입니다.
     */
    function syncBackupFormFromConfig(source: NodeBackupConfig) {
        setLocalBackup(source)
        if (!source.configured || !source.vendor) return
        backupVendor = source.vendor
        applyVendorParams(source.vendor, source.params)
        backupMirroring = source.mirroring.enabled
        backupSnapshotEnabled = source.snapshot.enabled
        backupSnapshotInterval = source.snapshot.intervalMinutes || 60
    }

    $effect(() => {
        if (initialConfig) {
            syncBackupFormFromConfig(initialConfig)
        }
    })

    function getBackupFormValues(vendor: DbVendor): SqlVendorFormValues {
        return {
            connectionString: backupPgConnectionString,
            server: backupAzureHost,
            database: backupAzureDatabase,
            user: vendor === 'oracle' ? backupOracleUser : backupAzureUsername,
            password: vendor === 'oracle' ? backupOraclePassword : backupAzurePassword,
            tnsAlias: backupOracleTnsAlias,
            walletPath: backupOracleWalletPath,
            walletPassword: backupOracleWalletPassword,
            port: backupAzurePort,
            poolMax: backupPoolMax
        }
    }

    function buildBackupParams(vendor: DbVendor): SqlVendorConnectionParams {
        return buildSqlVendorParams(vendor, getBackupFormValues(vendor))
    }

    function isBackupParamsComplete(vendor: DbVendor): boolean {
        return isSqlVendorParamsComplete(vendor, getBackupFormValues(vendor))
    }

    async function refreshBackupStatus() {
        backupLoadError = ''
        try {
            const storage = getNodeStorage()
            const status = await storage.sql.getBackupStatus()
            syncBackupFormFromConfig(status)
            onUpdated?.()
        } catch (error) {
            setLocalBackup(null)
            backupLoadError = `${error}`
        }
    }

    async function testBackupConnection() {
        if (!isBackupParamsComplete(backupVendor)) {
            void alertError(m.sqlConfigIncomplete())
            return
        }
        backupTesting = true
        try {
            const storage = getNodeStorage()
            const result = await storage.sql.testBackupConnection(backupVendor, buildBackupParams(backupVendor))
            if (result.success) {
                alertNormal(m.sqlConnectionSuccess())
            } else {
                void alertError(result.error || m.sqlConnectionFailed())
            }
        } catch (error) {
            void alertError(error)
        } finally {
            backupTesting = false
        }
    }

    async function applyBackupConfiguration() {
        if (!isBackupParamsComplete(backupVendor)) {
            void alertError(m.sqlConfigIncomplete())
            return
        }
        if (!await alertConfirm(m.sqlBackupApplyConfirm())) {
            return
        }
        backupApplying = true
        try {
            const storage = getNodeStorage()
            setLocalBackup(await storage.sql.configureBackup({
                vendor: backupVendor,
                params: { ...buildBackupParams(backupVendor) },
                mirroring: { enabled: backupMirroring },
                snapshot: { enabled: backupSnapshotEnabled, intervalMinutes: backupSnapshotInterval }
            }))
            alertNormal(m.sqlBackupApplySuccess())
            await refreshBackupStatus()
        } catch (error) {
            void alertError(error)
        } finally {
            backupApplying = false
        }
    }

    async function resyncBackupNow() {
        if (!await alertConfirm(m.sqlBackupResyncConfirm())) {
            return
        }
        backupResyncing = true
        backupProgressData = {
            stage: 'reading',
            percentage: 5,
            message: m.sqlBackupProgressReading()
        }
        try {
            const storage = getNodeStorage()
            await storage.sql.resyncBackup((event) => {
                backupProgressData = event
            })
            alertNormal(m.sqlBackupResyncSuccess())
            await refreshBackupStatus()
        } catch (error) {
            void alertError(error)
        } finally {
            backupResyncing = false
            setTimeout(() => {
                backupProgressData = null
            }, 1200)
        }
    }

    async function restoreFromBackupNow() {
        if (!await alertConfirm(m.sqlBackupRestoreToMainConfirm())) {
            return
        }
        backupRestoring = true
        backupProgressData = {
            stage: 'reading',
            percentage: 5,
            message: m.sqlBackupProgressRestoring()
        }
        try {
            const storage = getNodeStorage()
            await storage.sql.restoreFromBackup((event) => {
                backupProgressData = event
            })
            alertNormal(m.sqlBackupRestoreToMainSuccess())
            setTimeout(() => location.reload(), 500)
        } catch (error) {
            void alertError(error)
            backupRestoring = false
            backupProgressData = null
        }
    }

    async function removeBackupConfiguration() {
        if (!await alertConfirm(m.sqlBackupRemoveConfirm())) {
            return
        }
        backupRemoving = true
        try {
            const storage = getNodeStorage()
            await storage.sql.removeBackup()
            alertNormal(m.sqlBackupRemoveSuccess())
            setLocalBackup(null)
            await refreshBackupStatus()
        } catch (error) {
            void alertError(error)
        } finally {
            backupRemoving = false
        }
    }

    /**
     * Formats a timestamp for the backup status dashboard.
     * 백업 상태 대시보드용 타임스탬프를 형식화합니다.
     *
     * @param value - ISO timestamp, if any. ISO 타임스탬프(있는 경우).
     * @returns Localized date string or the "never" label. 지역화된 날짜 문자열 또는 "never" 레이블입니다.
     */
    function formatTime(value: string | null | undefined) {
        if (!value) return m.sqlBackupNever()
        return new Date(value).toLocaleString()
    }

    onMount(() => {
        void refreshBackupStatus()
    })
</script>
        <!-- Backup Vendor Selector Cards (Full Width) -->
        <div class="rounded-2xl border border-darkborderc bg-darkbg p-4 sm:p-5 shadow-xs space-y-4">
            <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex items-center gap-2.5">
                    <div class="flex h-9 w-9 items-center justify-center rounded-xl bg-darkbutton text-textcolor border border-darkborderc">
                        <ShieldCheckIcon class="h-5 w-5" />
                    </div>
                    <div class="flex items-center gap-2">
                        <h3 class="text-sm sm:text-base font-bold text-textcolor">{m.sqlBackupTitle()}</h3>
                        <button
                            type="button"
                            class="text-textcolor2 hover:text-textcolor transition-colors cursor-pointer p-0.5"
                            title={m.sqlBackupDescription()}
                            onclick={() => alertNormal(m.sqlBackupDescription())}
                            aria-label="도움말"
                        >
                            <CircleQuestionMarkIcon size={14} />
                        </button>
                    </div>
                </div>

                <div class="flex items-center gap-2">
                    {#if localBackup}
                        <span class="rounded-full px-2.5 py-0.5 text-xs font-medium {localBackup.enabled ? 'bg-darkbutton border border-darkborderc text-textcolor flex items-center gap-1' : 'bg-darkbutton text-textcolor2'}">
                            {#if localBackup.enabled}
                                <span class="h-1.5 w-1.5 rounded-full bg-emerald-400"></span>
                            {/if}
                            {localBackup.enabled ? m.sqlBackupStatusEnabled() : m.sqlBackupStatusDisabled()}
                        </span>
                    {/if}
                    <button
                        type="button"
                        class="p-1.5 text-textcolor2 hover:text-textcolor hover:bg-darkbutton rounded-lg transition-colors cursor-pointer"
                        onclick={refreshBackupStatus}
                        title="Refresh Backup Status"
                    >
                        <RefreshCwIcon class="h-4 w-4" />
                    </button>
                </div>
            </div>

            {#if backupLoadError}
                <div class="rounded-xl border border-draculared/50 bg-draculared/10 p-3 text-xs text-draculared">
                    {backupLoadError}
                </div>
            {/if}

            <!-- Vendor Selector Cards -->
            <div class="space-y-2 pt-1">
                <span class="text-xs font-semibold uppercase tracking-wider text-textcolor2">{m.sqlBackupChooseVendor()}</span>
                <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <button
                        type="button"
                        class="rounded-xl border p-4 text-left transition-all cursor-pointer {backupVendor === 'postgres' ? 'border-darkborderc bg-selected text-textcolor ring-1 ring-darkborderc shadow-xs font-medium' : 'border-darkborderc bg-bgcolor/40 hover:border-darkborderc/80 hover:bg-darkbg text-textcolor2'}"
                        onclick={() => backupVendor = 'postgres'}
                        title={m.sqlVendorPostgresDesc()}
                    >
                        <div class="text-xs sm:text-sm font-bold text-textcolor">{m.sqlVendorPostgres()}</div>
                        <div class="mt-1 text-[11px] text-textcolor2 truncate">{m.sqlVendorPostgresDesc()}</div>
                    </button>

                    <button
                        type="button"
                        class="rounded-xl border p-4 text-left transition-all cursor-pointer {backupVendor === 'oracle' ? 'border-darkborderc bg-selected text-textcolor ring-1 ring-darkborderc shadow-xs font-medium' : 'border-darkborderc bg-bgcolor/40 hover:border-darkborderc/80 hover:bg-darkbg text-textcolor2'}"
                        onclick={() => backupVendor = 'oracle'}
                        title={m.sqlVendorOracleDesc()}
                    >
                        <div class="text-xs sm:text-sm font-bold text-textcolor">{m.sqlVendorOracle()}</div>
                        <div class="mt-1 text-[11px] text-textcolor2 truncate">{m.sqlVendorOracleDesc()}</div>
                    </button>

                    <button
                        type="button"
                        class="rounded-xl border p-4 text-left transition-all cursor-pointer {backupVendor === 'azure' ? 'border-darkborderc bg-selected text-textcolor ring-1 ring-darkborderc shadow-xs font-medium' : 'border-darkborderc bg-bgcolor/40 hover:border-darkborderc/80 hover:bg-darkbg text-textcolor2'}"
                        onclick={() => backupVendor = 'azure'}
                        title={m.sqlVendorAzureDesc()}
                    >
                        <div class="text-xs sm:text-sm font-bold text-textcolor">{m.sqlVendorAzure()}</div>
                        <div class="mt-1 text-[11px] text-textcolor2 truncate">{m.sqlVendorAzureDesc()}</div>
                    </button>
                </div>
            </div>
        </div>

        <!-- 2-Column Responsive Dashboard for Backup (Desktop lg:grid-cols-12) -->
        <div class="grid grid-cols-1 lg:grid-cols-12 gap-5 sm:gap-6 items-start">
            <!-- Left Main Column: Form & Options (7 cols) -->
            <div class="lg:col-span-7 xl:col-span-7 space-y-5">
                <!-- Connection Form Card -->
                <div class="rounded-2xl border border-darkborderc bg-darkbg p-4 sm:p-6 shadow-xs space-y-4">
                    <h4 class="text-sm font-bold text-textcolor flex items-center gap-2 border-b border-darkborderc/60 pb-3">
                        <DatabaseIcon class="h-4 w-4 text-textcolor" />
                        <span>백업 데이터베이스 연결 정보</span>
                    </h4>

                    {#if backupVendor === 'postgres'}
                        <div class="space-y-4">
                            <div>
                                <label class="block text-xs font-medium text-textcolor2" for="backup-pg-connection-string">
                                    {m.postgresConnectionString()}
                                </label>
                                <TextInput
                                    id="backup-pg-connection-string"
                                    bind:value={backupPgConnectionString}
                                    fullwidth={true}
                                    placeholder="postgresql://user:password@host:5432/backup_database"
                                    className="mt-1 text-xs"
                                />
                            </div>

                            <div class="w-full sm:w-48">
                                <label class="block text-xs font-medium text-textcolor2" for="backup-pool-size">{m.postgresPoolSize()}</label>
                                <NumberInput id="backup-pool-size" bind:value={backupPoolMax} min={1} max={100} fullwidth={true} className="mt-1 text-xs" />
                            </div>
                        </div>
                    {:else if backupVendor === 'oracle'}
                        <div class="space-y-4">
                            <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                <div>
                                    <label class="block text-xs font-medium text-textcolor2" for="backup-oracle-user">{m.oracleUser()}</label>
                                    <TextInput id="backup-oracle-user" bind:value={backupOracleUser} fullwidth={true} className="mt-1 text-xs" />
                                </div>
                                <div>
                                    <label class="block text-xs font-medium text-textcolor2" for="backup-oracle-password">{m.oraclePassword()}</label>
                                    <TextInput id="backup-oracle-password" bind:value={backupOraclePassword} hideText={true} fullwidth={true} className="mt-1 text-xs" />
                                </div>
                                <div>
                                    <label class="block text-xs font-medium text-textcolor2" for="backup-oracle-tns">{m.oracleTnsAlias()}</label>
                                    <TextInput id="backup-oracle-tns" bind:value={backupOracleTnsAlias} fullwidth={true} className="mt-1 text-xs" />
                                </div>
                                <div>
                                    <label class="block text-xs font-medium text-textcolor2" for="backup-oracle-pool">{m.postgresPoolSize()}</label>
                                    <NumberInput id="backup-oracle-pool" bind:value={backupPoolMax} min={1} max={100} fullwidth={true} className="mt-1 text-xs" />
                                </div>
                                <div>
                                    <label class="block text-xs font-medium text-textcolor2" for="backup-oracle-wallet">{m.oracleWalletPath()}</label>
                                    <TextInput id="backup-oracle-wallet" bind:value={backupOracleWalletPath} fullwidth={true} className="mt-1 text-xs" />
                                </div>
                                <div>
                                    <label class="block text-xs font-medium text-textcolor2" for="backup-oracle-wallet-password">{m.oracleWalletPassword()}</label>
                                    <TextInput id="backup-oracle-wallet-password" bind:value={backupOracleWalletPassword} hideText={true} fullwidth={true} className="mt-1 text-xs" />
                                </div>
                            </div>
                        </div>
                    {:else}
                        <div class="space-y-4">
                            <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
                                <div class="sm:col-span-2">
                                    <label class="block text-xs font-medium text-textcolor2" for="backup-azure-host">{m.azureHost()}</label>
                                    <TextInput id="backup-azure-host" bind:value={backupAzureHost} fullwidth={true} placeholder="server.database.windows.net" className="mt-1 text-xs" />
                                </div>
                                <div>
                                    <label class="block text-xs font-medium text-textcolor2" for="backup-azure-port">{m.azurePort()}</label>
                                    <NumberInput id="backup-azure-port" bind:value={backupAzurePort} min={1} max={65535} fullwidth={true} className="mt-1 text-xs" />
                                </div>
                            </div>

                            <div>
                                <label class="block text-xs font-medium text-textcolor2" for="backup-azure-database">{m.azureDatabase()}</label>
                                <TextInput id="backup-azure-database" bind:value={backupAzureDatabase} fullwidth={true} className="mt-1 text-xs" />
                            </div>

                            <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                <div>
                                    <label class="block text-xs font-medium text-textcolor2" for="backup-azure-username">{m.azureUsername()}</label>
                                    <TextInput id="backup-azure-username" bind:value={backupAzureUsername} fullwidth={true} className="mt-1 text-xs" />
                                </div>
                                <div>
                                    <label class="block text-xs font-medium text-textcolor2" for="backup-azure-password">{m.azurePassword()}</label>
                                    <TextInput id="backup-azure-password" bind:value={backupAzurePassword} hideText={true} fullwidth={true} className="mt-1 text-xs" />
                                </div>
                            </div>

                            <div class="w-full sm:w-48">
                                <label class="block text-xs font-medium text-textcolor2" for="backup-azure-pool">{m.postgresPoolSize()}</label>
                                <NumberInput id="backup-azure-pool" bind:value={backupPoolMax} min={1} max={100} fullwidth={true} className="mt-1 text-xs" />
                            </div>
                        </div>
                    {/if}
                </div>

                <!-- Backup Options: Mirroring & Snapshot -->
                <div class="rounded-2xl border border-darkborderc bg-darkbg p-4 sm:p-5 shadow-xs space-y-4">
                    <h4 class="text-sm font-bold text-textcolor flex items-center gap-2 border-b border-darkborderc/60 pb-3">
                        <ClockIcon class="h-4 w-4 text-textcolor" />
                        <span>복제 및 스냅샷 옵션</span>
                    </h4>

                    <div class="rounded-xl border border-darkborderc/80 bg-bgcolor/40 p-3.5 space-y-3">
                        <div class="flex items-center gap-2">
                            <CheckInput bind:check={backupMirroring} name={m.sqlBackupMirroring()} />
                            <button
                                type="button"
                                class="text-textcolor2/70 hover:text-textcolor p-0.5 transition-colors cursor-pointer"
                                title={m.sqlBackupMirroringDescription()}
                                onclick={() => alertNormal(m.sqlBackupMirroringDescription())}
                                aria-label="도움말"
                            >
                                <CircleQuestionMarkIcon size={14} />
                            </button>
                        </div>

                        <div class="space-y-2 pt-2 border-t border-darkborderc/40">
                            <div class="flex items-center gap-2">
                                <CheckInput bind:check={backupSnapshotEnabled} name={m.sqlBackupSnapshot()} />
                                <button
                                    type="button"
                                    class="text-textcolor2/70 hover:text-textcolor p-0.5 transition-colors cursor-pointer"
                                    title={m.sqlBackupSnapshotDescription()}
                                    onclick={() => alertNormal(m.sqlBackupSnapshotDescription())}
                                    aria-label="도움말"
                                >
                                    <CircleQuestionMarkIcon size={14} />
                                </button>
                            </div>

                            {#if backupSnapshotEnabled}
                                <div class="pl-6 pt-1 w-full sm:w-64">
                                    <label class="block text-xs font-medium text-textcolor2" for="backup-snapshot-interval">
                                        {m.sqlBackupSnapshotInterval()}
                                    </label>
                                    <NumberInput
                                        id="backup-snapshot-interval"
                                        bind:value={backupSnapshotInterval}
                                        min={5}
                                        max={1440}
                                        fullwidth={true}
                                        className="mt-1 text-xs"
                                    />
                                </div>
                            {/if}
                        </div>
                    </div>

                    <!-- Action Toolbar -->
                    <div class="flex flex-wrap items-center gap-2.5 pt-2">
                        <Button disabled={busy || backupTesting} onclick={testBackupConnection}>
                            {backupTesting ? m.s3Testing() : m.s3TestConnection()}
                        </Button>

                        <Button className="bg-selected hover:opacity-90 font-medium" disabled={busy || backupApplying} onclick={applyBackupConfiguration}>
                            {backupApplying ? m.s3Applying() : m.sqlBackupApply()}
                        </Button>
                    </div>
                </div>
            </div>

            <!-- Right Sidebar Column: Live Status & Actions (5 cols) -->
            <div class="lg:col-span-5 xl:col-span-5 space-y-5">
                <!-- Live Status Dashboard -->
                {#if localBackup?.configured}
                    <div class="rounded-2xl border border-darkborderc bg-darkbg p-4 sm:p-5 shadow-xs text-xs text-textcolor2 space-y-4">
                        <div class="flex items-center justify-between border-b border-darkborderc/60 pb-3">
                            <span class="font-bold text-textcolor text-sm flex items-center gap-2">
                                <ShieldCheckIcon class="h-4 w-4 text-textcolor" />
                                <span>백업 복제 상태</span>
                            </span>
                            {#if localBackup.inFlight && !backupResyncing && !backupRestoring}
                                <span class="text-xs text-textcolor2 font-mono animate-pulse">{m.sqlBackupInProgress()}</span>
                            {/if}
                        </div>

                        <!-- 3 Metric Tiles -->
                        <div class="grid grid-cols-3 gap-2 font-mono">
                            <div class="rounded-xl bg-bgcolor/40 p-2.5 border border-darkborderc/60 text-center">
                                <div class="text-[10px] text-textcolor2 uppercase font-medium">{m.sqlBackupPrimaryRevision()}</div>
                                <div class="text-base font-bold text-textcolor mt-0.5">#{localBackup.primaryRevision ?? '—'}</div>
                            </div>

                            <div class="rounded-xl bg-bgcolor/40 p-2.5 border border-darkborderc/60 text-center">
                                <div class="text-[10px] text-textcolor2 uppercase font-medium">{m.sqlBackupBackupRevision()}</div>
                                <div class="text-base font-bold text-textcolor mt-0.5">#{localBackup.backupRevision ?? '—'}</div>
                            </div>

                            <div class="rounded-xl bg-bgcolor/40 p-2.5 border border-darkborderc/60 text-center">
                                <div class="text-[10px] text-textcolor2 uppercase font-medium">{m.sqlBackupLag()}</div>
                                <div class="text-base font-bold mt-0.5 {(localBackup.lag ?? 0) > 0 ? 'text-amber-400' : 'text-textcolor'}">
                                    {localBackup.lag ?? 0}
                                </div>
                            </div>
                        </div>

                        <div class="space-y-1.5 pt-1 text-[11px] border-t border-darkborderc/40">
                            <p class="flex items-center justify-between py-0.5">
                                <span>{m.sqlBackupLastMirror()}:</span>
                                <span class="text-textcolor font-mono">{formatTime(localBackup.lastMirrorAt)}</span>
                            </p>
                            <p class="flex items-center justify-between py-0.5">
                                <span>{m.sqlBackupLastSnapshot()}:</span>
                                <span class="text-textcolor font-mono">{formatTime(localBackup.lastSnapshotAt)}</span>
                            </p>
                            <p class="flex items-center justify-between py-0.5">
                                <span>{m.sqlBackupLastFullSync()}:</span>
                                <span class="text-textcolor font-mono">{formatTime(localBackup.lastFullSyncAt)}</span>
                            </p>
                        </div>

                        {#if localBackup.lastMirrorError}
                            <p class="text-xs text-draculared bg-rose-500/10 border border-rose-500/20 p-2.5 rounded-xl">{m.sqlBackupLastError()}: {localBackup.lastMirrorError}</p>
                        {/if}
                        {#if localBackup.lastSnapshotError}
                            <p class="text-xs text-draculared bg-rose-500/10 border border-rose-500/20 p-2.5 rounded-xl">{m.sqlBackupLastError()}: {localBackup.lastSnapshotError}</p>
                        {/if}
                        {#if localBackup.lastFullSyncError}
                            <p class="text-xs text-draculared bg-rose-500/10 border border-rose-500/20 p-2.5 rounded-xl">{m.sqlBackupLastError()}: {localBackup.lastFullSyncError}</p>
                        {/if}
                    </div>

                    <!-- Maintenance & Recovery Card -->
                    <div class="rounded-2xl border border-darkborderc bg-darkbg p-4 sm:p-5 shadow-xs space-y-4">
                        <h4 class="text-sm font-bold text-textcolor flex items-center gap-2 border-b border-darkborderc/60 pb-3">
                            <ZapIcon class="h-4 w-4 text-textcolor" />
                            <span>유지보수 및 복구 도구</span>
                        </h4>

                        <div class="space-y-2.5">
                            <!-- Full Resync Action Item -->
                            <div class="flex items-center justify-between gap-3 rounded-xl border border-darkborderc/80 bg-bgcolor/40 p-3">
                                <div class="flex items-center gap-3 min-w-0">
                                    <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-darkbutton text-textcolor border border-darkborderc">
                                        <RefreshCwIcon class="h-4 w-4 {backupResyncing ? 'animate-spin' : ''}" />
                                    </div>
                                    <div class="min-w-0">
                                        <div class="text-xs font-bold text-textcolor">
                                            {m.sqlBackupResync()}
                                        </div>
                                        <div class="text-[11px] text-textcolor2 truncate">메인 데이터베이스 전체 백업</div>
                                    </div>
                                </div>
                                <Button
                                    size="sm"
                                    disabled={busy || backupResyncing}
                                    onclick={resyncBackupNow}
                                    className="shrink-0 inline-flex items-center gap-1.5 font-medium"
                                >
                                    {#if backupResyncing}
                                        <RefreshCwIcon class="h-3.5 w-3.5 animate-spin" />
                                        <span>{m.sqlBackupResyncBusy()}</span>
                                    {:else}
                                        <span>백업 실행</span>
                                    {/if}
                                </Button>
                            </div>

                            <!-- Restore to Main Action Item -->
                            <div class="flex items-center justify-between gap-3 rounded-xl border border-darkborderc/80 bg-bgcolor/40 p-3">
                                <div class="flex items-center gap-3 min-w-0">
                                    <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-darkbutton text-textcolor border border-darkborderc">
                                        <ZapIcon class="h-4 w-4" />
                                    </div>
                                    <div class="min-w-0">
                                        <div class="text-xs font-bold text-textcolor">
                                            {m.sqlBackupRestoreToMain()}
                                        </div>
                                        <div class="text-[11px] text-textcolor2 truncate">백업 DB의 데이터를 메인 DB로 복원</div>
                                    </div>
                                </div>
                                <Button
                                    size="sm"
                                    className="shrink-0 inline-flex items-center gap-1.5 font-medium"
                                    disabled={busy || backupRestoring}
                                    onclick={restoreFromBackupNow}
                                >
                                    {#if backupRestoring}
                                        <RefreshCwIcon class="h-3.5 w-3.5 animate-spin" />
                                        <span>{m.sqlBackupRestoringBusy()}</span>
                                    {:else}
                                        <span>복구 실행</span>
                                    {/if}
                                </Button>
                            </div>

                            <!-- Remove Backup Action Item -->
                            <div class="flex items-center justify-between gap-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3">
                                <div class="flex items-center gap-3 min-w-0">
                                    <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-rose-500/20 text-rose-400 border border-rose-500/40">
                                        <Trash2Icon class="h-4 w-4" />
                                    </div>
                                    <div class="min-w-0">
                                        <div class="text-xs font-bold text-rose-200">
                                            {m.sqlBackupRemove()}
                                        </div>
                                        <div class="text-[11px] text-rose-300/80 truncate">백업 데이터베이스 연결 해제</div>
                                    </div>
                                </div>
                                <Button
                                    size="sm"
                                    className="shrink-0 inline-flex items-center gap-1.5 bg-rose-600/30 hover:bg-rose-600/50 text-rose-200 border-rose-500/40 font-medium"
                                    disabled={busy || backupRemoving}
                                    onclick={removeBackupConfiguration}
                                >
                                    <Trash2Icon class="h-3.5 w-3.5" />
                                    <span>해제</span>
                                </Button>
                            </div>
                        </div>
                    </div>
                {:else}
                    <!-- Information Card when not configured -->
                    <div class="rounded-2xl border border-darkborderc/70 bg-darkbg/60 p-4 sm:p-5 shadow-xs space-y-3 text-xs text-textcolor2">
                        <div class="flex items-center gap-2 font-semibold text-textcolor text-sm">
                            <ShieldIcon class="h-4.5 w-4.5 text-textcolor" />
                            <span>백업 데이터베이스 소개</span>
                        </div>
                        <p class="leading-relaxed">
                            메인 데이터베이스와 독립된 별도의 2차 SQL 데이터베이스를 구성하여 실시간 미러링 및 주기적 스냅샷 백업을 수행합니다.
                        </p>
                        <ul class="space-y-1.5 text-[11px] leading-relaxed list-disc list-inside pt-1">
                            <li><strong class="text-textcolor">실시간 미러링</strong>: 메인 DB 변경 즉시 동기화</li>
                            <li><strong class="text-textcolor">정기 스냅샷</strong>: 지정된 주기마다 전체 일관성 백업</li>
                            <li><strong class="text-textcolor">원클릭 복구</strong>: 장애 발생 시 백업에서 메인 DB로 즉시 복구</li>
                        </ul>
                    </div>
                {/if}

                <!-- Real-time Progress HUD for Sync/Restore -->
                {#if (backupResyncing || backupRestoring) && backupProgressData}
                    <div class="rounded-2xl border border-darkborderc bg-selected p-4 text-textcolor shadow-md animate-in fade-in duration-200">
                        <div class="flex items-center justify-between text-xs font-semibold">
                            <span>{backupProgressData.message || (backupRestoring ? m.sqlBackupProgressRestoring() : m.sqlBackupResyncBusy())}</span>
                            <span class="font-mono text-textcolor">{backupProgressData.percentage}%</span>
                        </div>
                        <div class="mt-2 h-2 w-full overflow-hidden rounded-full bg-darkbg">
                            <div class="h-full bg-textcolor2 transition-all duration-300" style="width: {backupProgressData.percentage}%"></div>
                        </div>
                    </div>
                {/if}
            </div>
        </div>
