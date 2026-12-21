<script lang="ts">
    import { onMount } from 'svelte'
    import * as m from "src/paraglide/messages";import Button from 'src/lib/UI/GUI/Button.svelte'
    import CheckInput from 'src/lib/UI/GUI/CheckInput.svelte'
    import NumberInput from 'src/lib/UI/GUI/NumberInput.svelte'
    import TextInput from 'src/lib/UI/GUI/TextInput.svelte'
    import { alertConfirm, alertError, alertNormal } from 'src/ts/gui/alert'
    import { forageStorage } from 'src/ts/core/globalApi.svelte'
    import { NodeStorage } from 'src/ts/storage/files/nodeStorage'
    import {
        buildSqlVendorParams,
        isSqlVendorParamsComplete,
        type DbVendor,
        type NodeBackupConfig,
        type NodeBackupProgressEvent,
        type NodePostgresRevision,
        type NodePostgresServerConfig,
        type NodePostgresTokenUsage,
        type SqlVendorConnectionParams,
        type SqlVendorFormValues,
    } from 'src/ts/storage/sql/nodeStorageTypes'
    import type { RemoteDatabaseConfig } from "@risuai/storage-remote/remoteDatabaseAdminClient"
    import type { JsonObject, JsonValue } from "@risuai/protocol/json.ts"

    let config = $state<NodePostgresServerConfig|null>(null)

    // 폼에서 선택 중인 vendor (서버의 활성 vendor와 별개)
    let selectedVendor = $state<DbVendor>('postgres')
    let migrate = $state(false)

    // PostgreSQL 레거시 호환 폼 상태
    let connectionString = $state('')
    let poolMax = $state(10)

    // Oracle 폼 상태
    let oracleUser = $state('')
    let oraclePassword = $state('')
    let oracleTnsAlias = $state('')
    let oracleWalletPath = $state('')
    let oracleWalletPassword = $state('')

    // Azure 폼 상태
    let azureHost = $state('')
    let azureDatabase = $state('')
    let azureUsername = $state('')
    let azurePassword = $state('')
    let azurePort = $state(1433)

    // 범용 폼 poolMax (oracle/azure 공통)
    let vendorPoolMax = $state(10)

    let busy = $state(false)
    let loadError = $state('')
    let revisions = $state<NodePostgresRevision[]>([])
    let tokenUsage = $state<NodePostgresTokenUsage[]>([])

    // ── 백업 데이터베이스 상태 ──
    let backup = $state<NodeBackupConfig | null>(null)
    let backupLoadError = $state('')
    let backupTesting = $state(false)
    let backupResyncing = $state(false)
    let backupProgressData = $state<NodeBackupProgressEvent | null>(null)
    let backupRemoving = $state(false)
    let backupApplying = $state(false)

    let backupVendor = $state<DbVendor | null>(null)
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

    function getNodeStorage() {
        if(!(forageStorage.realStorage instanceof NodeStorage)){
            throw new Error('Node storage is not available')
        }
        return forageStorage.realStorage
    }

    /**
     * Coerces a numeric form parameter that may arrive as a string into a number.
     * 문자열로 올 수 있는 숫자 폼 매개변수를 숫자로 변환합니다.
     *
     * @param value - Numeric value, numeric string, or `undefined`. 숫자, 숫자 문자열, 또는 `undefined`입니다.
     * @param fallback - Value used when the input is missing or not finite. 입력이 없거나 유한하지 않을 때 사용할 값입니다.
     * @returns Finite number, or the fallback. 유한한 숫자이며, 아니면 대체값입니다.
     */
    function coerceNumberValue(value: number | string | undefined, fallback: number): number {
        if (typeof value === 'number') {
            return Number.isFinite(value) && value !== 0 ? value : fallback
        }
        if (typeof value === 'string') {
            const parsed = Number(value)
            return Number.isFinite(parsed) && parsed !== 0 ? parsed : fallback
        }
        return fallback
    }

    /**
     * Coerces a JSON value into a string.
     * JSON 값을 문자열로 변환합니다.
     *
     * @param value - JSON value to coerce. 변환할 JSON 값입니다.
     * @returns The string value, or an empty string for other JSON types. 문자열 값이며, 다른 JSON 유형이면 빈 문자열입니다.
     */
    function coerceJsonString(value: JsonValue | undefined): string {
        return typeof value === 'string' ? value : ''
    }

    /**
     * Coerces a JSON value into a finite number.
     * JSON 값을 유한한 숫자로 변환합니다.
     *
     * @param value - JSON value to coerce. 변환할 JSON 값입니다.
     * @param fallback - Value used when the input is missing or not finite. 입력이 없거나 유한하지 않을 때 사용할 값입니다.
     * @returns Finite number, or the fallback. 유한한 숫자이며, 아니면 대체값입니다.
     */
    function coerceJsonNumber(value: JsonValue | undefined, fallback: number): number {
        if (typeof value === 'number' || typeof value === 'string') {
            return coerceNumberValue(value, fallback)
        }
        return fallback
    }

    /**
     * Resolves the vendor whose form should be shown for a database configuration.
     * 데이터베이스 구성에 표시할 제공자를 결정합니다.
     *
     * @param dbConfig - Database configuration from the server. 서버에서 받은 데이터베이스 구성입니다.
     * @returns Vendor to show the form for. 폼을 표시할 제공자입니다.
     */
    function resolveEffectiveVendor(dbConfig: RemoteDatabaseConfig): DbVendor {
        if (dbConfig.vendor === 'oracle' || dbConfig.storedVendor === 'oracle') {
            return 'oracle'
        }
        if (dbConfig.vendor === 'azure' || dbConfig.storedVendor === 'azure') {
            return 'azure'
        }
        return 'postgres'
    }

    /**
     * Fills the vendor forms from a database configuration.
     * 데이터베이스 구성에서 벤더 폼을 채웁니다.
     *
     * @param dbConfig - Database configuration from the server. 서버에서 받은 데이터베이스 구성입니다.
     */
    function applyDatabaseConfigToForm(dbConfig: RemoteDatabaseConfig): void {
        vendorPoolMax = coerceNumberValue(dbConfig.params.poolMax, 10)
        selectedVendor = resolveEffectiveVendor(dbConfig)
        if (selectedVendor === 'oracle') {
            oracleUser = dbConfig.params.user ?? ''
            oracleTnsAlias = dbConfig.params.tnsAlias ?? ''
            oracleWalletPath = dbConfig.params.walletPath ?? ''
        } else if (selectedVendor === 'azure') {
            azureHost = dbConfig.params.server ?? ''
            azureDatabase = dbConfig.params.database ?? ''
            azureUsername = dbConfig.params.user ?? ''
            azurePort = coerceNumberValue(dbConfig.params.port, 1433)
        } else {
            connectionString = dbConfig.params.connectionString ?? ''
        }
    }

    async function refresh() {
        busy = true
        loadError = ''
        try {
            const storage = getNodeStorage()
            config = await storage.sql.getServerConfig()
            poolMax = config.poolMax
            try {
                applyDatabaseConfigToForm(await storage.sql.getDatabaseConfig())
            } catch {
                // /api/db-config 미지원 서버일 수 있음 - 레거시 폼으로 폴백
            }
            revisions = config.enabled ? await storage.sql.revision.list(20) : []
            tokenUsage = config.enabled ? await storage.sql.stats.tokenUsage() : []
        } catch (error) {
            loadError = `${error}`
        } finally {
            busy = false
        }
    }

    async function restoreRevision(revision:NodePostgresRevision) {
        if(busy || !await alertConfirm(m.postgresRestoreConfirm({ revision: revision.id }))){
            return
        }
        busy = true
        try {
            await getNodeStorage().sql.revision.restore(revision.id)
            alertNormal(m.postgresRestoreSuccess())
            setTimeout(() => location.reload(), 300)
        } catch (error) {
            await alertError(error)
            busy = false
        }
    }

    /**
     * Collects the primary form values for one vendor.
     * 하나의 벤더에 대한 기본 폼 값을 수집합니다.
     *
     * @param vendor - Selected database vendor. 선택한 데이터베이스 벤더입니다.
     * @returns Form values for the vendor. 벤더용 폼 값입니다.
     */
    function getPrimaryFormValues(vendor: DbVendor): SqlVendorFormValues {
        return {
            connectionString,
            server: azureHost,
            database: azureDatabase,
            user: vendor === 'oracle' ? oracleUser : azureUsername,
            password: vendor === 'oracle' ? oraclePassword : azurePassword,
            tnsAlias: oracleTnsAlias,
            walletPath: oracleWalletPath,
            walletPassword: oracleWalletPassword,
            port: azurePort,
            poolMax: vendor === 'postgres' ? poolMax : vendorPoolMax,
        }
    }

    function buildParams(vendor: DbVendor): SqlVendorConnectionParams {
        return buildSqlVendorParams(vendor, getPrimaryFormValues(vendor))
    }

    async function applyConfiguration() {
        if(!config || config.managedByEnvironment || busy){
            return
        }
        const vendor: DbVendor = selectedVendor
        const params = buildParams(vendor)

        if(!isSqlVendorParamsComplete(vendor, getPrimaryFormValues(vendor))){
            await alertError(m.sqlConfigIncomplete())
            return
        }

        if(!await alertConfirm(m.postgresApplyConfirm())){
            return
        }

        busy = true
        try {
            const storage = getNodeStorage()
            await storage.sql.applyDatabaseConfig(vendor, params, migrate)
            alertNormal(m.postgresApplySuccess())
            setTimeout(() => location.reload(), 300)
        } catch (error) {
            await alertError(error)
            busy = false
        }
    }

    async function testConnection() {
        if(busy || !config){
            return
        }
        const vendor: DbVendor = selectedVendor
        const params = buildParams(vendor)
        if(!isSqlVendorParamsComplete(vendor, getPrimaryFormValues(vendor))){
            await alertError(m.sqlConfigIncomplete())
            return
        }
        busy = true
        try {
            const result = await getNodeStorage().sql.testConnection(vendor, params)
            if (result.success) {
                alertNormal(m.sqlConnectionSuccess())
            } else {
                await alertError(result.error || m.sqlConnectionFailed())
            }
        } catch (error) {
            await alertError(error)
        } finally {
            busy = false
        }
    }

    // ── 백업 데이터베이스 함수 ──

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
            poolMax: backupPoolMax,
        }
    }

    function buildBackupParams(vendor: DbVendor): SqlVendorConnectionParams {
        return buildSqlVendorParams(vendor, getBackupFormValues(vendor))
    }

    /**
     * Converts vendor connection parameters into a JSON object for backup configuration.
     * 백업 구성용 JSON 객체로 벤더 연결 매개변수를 변환합니다.
     *
     * @param params - Vendor connection parameters. 벤더 연결 매개변수입니다.
     * @returns JSON object containing only defined parameters. 정의된 매개변수만 담은 JSON 객체입니다.
     */
    /**
     * Converts the string fields of vendor connection parameters into a JSON object.
     * 벤더 연결 매개변수의 문자열 필드를 JSON 객체로 변환합니다.
     *
     * @param params - Vendor connection parameters. 벤더 연결 매개변수입니다.
     * @returns JSON object containing only defined string parameters. 정의된 문자열 매개변수만 담은 JSON 객체입니다.
     */
    function toBackupStringParams(params: SqlVendorConnectionParams): JsonObject {
        const result: JsonObject = {}
        if (params.connectionString !== undefined) result.connectionString = params.connectionString
        if (params.server !== undefined) result.server = params.server
        if (params.database !== undefined) result.database = params.database
        if (params.user !== undefined) result.user = params.user
        if (params.password !== undefined) result.password = params.password
        if (params.tnsAlias !== undefined) result.tnsAlias = params.tnsAlias
        if (params.walletPath !== undefined) result.walletPath = params.walletPath
        if (params.walletPassword !== undefined) result.walletPassword = params.walletPassword
        return result
    }

    /**
     * Converts the numeric fields of vendor connection parameters into a JSON object.
     * 벤더 연결 매개변수의 숫자 필드를 JSON 객체로 변환합니다.
     *
     * @param params - Vendor connection parameters. 벤더 연결 매개변수입니다.
     * @returns JSON object containing only defined numeric parameters. 정의된 숫자 매개변수만 담은 JSON 객체입니다.
     */
    function toBackupNumericParams(params: SqlVendorConnectionParams): JsonObject {
        const result: JsonObject = {}
        if (params.port !== undefined) result.port = params.port
        if (params.poolMax !== undefined) result.poolMax = params.poolMax
        return result
    }

    function toBackupParamsJson(params: SqlVendorConnectionParams): JsonObject {
        return { ...toBackupStringParams(params), ...toBackupNumericParams(params) }
    }

    function isBackupParamsComplete(vendor: DbVendor): boolean {
        return isSqlVendorParamsComplete(vendor, getBackupFormValues(vendor))
    }

    /**
     * Fills the backup forms from a configured backup status.
     * 구성된 백업 상태로 백업 폼을 채웁니다.
     *
     * @param backupConfig - Backup status from the server. 서버에서 받은 백업 상태입니다.
     */
    function applyBackupConfigToForm(backupConfig: NodeBackupConfig): void {
        backupVendor = backupConfig.vendor
        const p = backupConfig.params
        backupPgConnectionString = coerceJsonString(p.connectionString)
        backupPoolMax = coerceJsonNumber(p.poolMax, 10)
        if (backupConfig.vendor === 'oracle') {
            backupOracleUser = coerceJsonString(p.user)
            backupOracleTnsAlias = coerceJsonString(p.tnsAlias)
            backupOracleWalletPath = coerceJsonString(p.walletPath)
        } else if (backupConfig.vendor === 'azure') {
            backupAzureHost = coerceJsonString(p.server)
            backupAzureDatabase = coerceJsonString(p.database)
            backupAzureUsername = coerceJsonString(p.user)
            backupAzurePort = coerceJsonNumber(p.port, 1433)
        }
        backupMirroring = backupConfig.mirroring.enabled
        backupSnapshotEnabled = backupConfig.snapshot.enabled
        backupSnapshotInterval = backupConfig.snapshot.intervalMinutes || 60
    }

    async function refreshBackup() {
        backupLoadError = ''
        try {
            backup = await getNodeStorage().sql.getBackupStatus()
            if (backup.configured && backup.vendor) {
                applyBackupConfigToForm(backup)
            }
        } catch (error) {
            // /api/db-backup 미지원(구버전) 서버일 수 있음
            backup = null
            backupLoadError = `${error}`
        }
    }

    async function testBackupConnection() {
        if (!backupVendor) {
            await alertError(m.sqlSelectVendorFirst())
            return
        }
        if (!isBackupParamsComplete(backupVendor)) {
            await alertError(m.sqlConfigIncomplete())
            return
        }
        backupTesting = true
        try {
            const result = await getNodeStorage().sql.testBackupConnection(backupVendor, buildBackupParams(backupVendor))
            if (result.success) {
                alertNormal(m.sqlConnectionSuccess())
            } else {
                await alertError(result.error || m.sqlConnectionFailed())
            }
        } catch (error) {
            await alertError(error)
        } finally {
            backupTesting = false
        }
    }

    async function applyBackupConfiguration() {
        if (!backupVendor) {
            await alertError(m.sqlSelectVendorFirst())
            return
        }
        if (!isBackupParamsComplete(backupVendor)) {
            await alertError(m.sqlConfigIncomplete())
            return
        }
        if (!await alertConfirm(m.sqlBackupApplyConfirm())) {
            return
        }
        backupApplying = true
        try {
            backup = await getNodeStorage().sql.configureBackup({
                vendor: backupVendor,
                params: toBackupParamsJson(buildBackupParams(backupVendor)),
                mirroring: { enabled: backupMirroring },
                snapshot: { enabled: backupSnapshotEnabled, intervalMinutes: backupSnapshotInterval },
            })
            alertNormal(m.sqlBackupApplySuccess())
            await refreshBackup()
        } catch (error) {
            await alertError(error)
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
            message: m.sqlBackupProgressReading(),
        }
        try {
            await getNodeStorage().sql.resyncBackup((event) => {
                backupProgressData = event
            })
            alertNormal(m.sqlBackupResyncSuccess())
            await refreshBackup()
        } catch (error) {
            await alertError(error)
        } finally {
            backupResyncing = false
            setTimeout(() => {
                backupProgressData = null
            }, 1200)
        }
    }

    async function removeBackupConfiguration() {
        if (!await alertConfirm(m.sqlBackupRemoveConfirm())) {
            return
        }
        backupRemoving = true
        try {
            await getNodeStorage().sql.removeBackup()
            alertNormal(m.sqlBackupRemoveSuccess())
            backup = null
            backupVendor = null
            await refreshBackup()
        } catch (error) {
            await alertError(error)
        } finally {
            backupRemoving = false
        }
    }

    /**
     * Returns the localized label for a database vendor.
     * 데이터베이스 벤더의 현지화된 라벨을 반환합니다.
     *
     * @param vendor - Database vendor to label. 라벨을 표시할 데이터베이스 벤더입니다.
     * @returns Localized vendor label. 현지화된 벤더 라벨입니다.
     */
    function vendorLabel(vendor: DbVendor): string {
        if (vendor === 'oracle') return m.sqlVendorOracle()
        if (vendor === 'azure') return m.sqlVendorAzure()
        return m.sqlVendorPostgres()
    }

    function formatBackupTime(value: string | null | undefined) {
        if (!value) return m.sqlBackupNever()
        return new Date(value).toLocaleString()
    }

    onMount(() => {
        void refresh()
        void refreshBackup()
    })
</script>



<section class="mt-5 rounded-lg border border-darkborderc bg-darkbg/40 p-4 text-textcolor">
    <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
            <h3 class="text-base font-semibold">{m.sqlStorage()}</h3>
            <p class="mt-1 text-sm text-textcolor2">{m.sqlStorageDescription()}</p>
        </div>
        <div class="flex items-center gap-2">
            {#if config?.enabled}
                <span class="rounded-full bg-bgcolor/60 px-2 py-1 text-xs text-textcolor2">
                    {vendorLabel(config.vendor)}
                </span>
            {/if}
            {#if config}
                <span class="rounded-full px-2 py-1 text-xs {config.enabled ? 'bg-selected text-textcolor' : 'bg-darkbutton text-textcolor2'}">
                    {config.enabled ? m.postgresStatusEnabled() : m.postgresStatusDisabled()}
                </span>
            {/if}
        </div>
    </div>

    {#if loadError}
        <p class="mt-3 rounded-md border border-draculared/50 bg-draculared/10 p-2 text-sm text-draculared">{loadError}</p>
    {:else if !config}
        <p class="mt-3 text-sm text-textcolor2">{m.postgresStatusLoading()}</p>
    {:else}
        {#if config.managedByEnvironment}
            <p class="mt-3 rounded-md border border-borderc bg-bgcolor/40 p-2 text-sm text-textcolor2">
                {m.postgresEnvironmentManaged()}
            </p>
        {/if}

        <!-- ── 데이터베이스 제공자 선택 ── -->
        <p class="mt-4 text-sm font-medium">{m.sqlQuickSetupChooseVendor()}</p>
        <div class="mt-2 grid gap-2 sm:grid-cols-3">
            <button
                class="rounded-lg border p-3 text-left transition {selectedVendor === 'postgres' ? 'border-selected bg-selected/10' : 'border-darkborderc bg-darkbg hover:border-selected hover:bg-selected/10'} {config.managedByEnvironment ? 'pointer-events-none opacity-60' : ''}"
                onclick={() => selectedVendor = 'postgres'}
            >
                <div class="text-sm font-semibold">{m.sqlVendorPostgres()}</div>
                <div class="mt-1 text-xs text-textcolor2">{m.sqlVendorPostgresDesc()}</div>
            </button>
            <button
                class="rounded-lg border p-3 text-left transition {selectedVendor === 'oracle' ? 'border-selected bg-selected/10' : 'border-darkborderc bg-darkbg hover:border-selected hover:bg-selected/10'} {config.managedByEnvironment ? 'pointer-events-none opacity-60' : ''}"
                onclick={() => selectedVendor = 'oracle'}
            >
                <div class="text-sm font-semibold">{m.sqlVendorOracle()}</div>
                <div class="mt-1 text-xs text-textcolor2">{m.sqlVendorOracleDesc()}</div>
            </button>
            <button
                class="rounded-lg border p-3 text-left transition {selectedVendor === 'azure' ? 'border-selected bg-selected/10' : 'border-darkborderc bg-darkbg hover:border-selected hover:bg-selected/10'} {config.managedByEnvironment ? 'pointer-events-none opacity-60' : ''}"
                onclick={() => selectedVendor = 'azure'}
            >
                <div class="text-sm font-semibold">{m.sqlVendorAzure()}</div>
                <div class="mt-1 text-xs text-textcolor2">{m.sqlVendorAzureDesc()}</div>
            </button>
        </div>

        <!-- ── PostgreSQL 폼 ── -->
        {#if selectedVendor === 'postgres'}
            <label class="mt-4 block text-sm text-textcolor2" for="postgres-connection-string">
                {m.postgresConnectionString()}
            </label>
<TextInput id="postgres-connection-string" bind:value={connectionString} fullwidth={true} disabled={config.managedByEnvironment} placeholder={config.connectionDisplay || 'postgresql://user:password@host:5432/database'} className="mt-1" />
            <p class="mt-1 text-xs text-textcolor2">{m.postgresConnectionSecurity()}</p>

            <label class="mt-4 block text-sm text-textcolor2" for="postgres-pool-size">
                {m.postgresPoolSize()}
            </label>
<NumberInput id="postgres-pool-size" bind:value={poolMax} min={1} max={100} fullwidth={true} disabled={config.managedByEnvironment} className="mt-1" />
        {/if}

        <!-- ── Oracle 폼 ── -->
        {#if selectedVendor === 'oracle'}
            <label class="mt-4 block text-sm text-textcolor2" for="oracle-user">
                {m.oracleUser()}
            </label>
<TextInput id="oracle-user" bind:value={oracleUser} fullwidth={true} disabled={config.managedByEnvironment} className="mt-1" />

            <label class="mt-4 block text-sm text-textcolor2" for="oracle-password">
                {m.oraclePassword()}
            </label>
<TextInput id="oracle-password" bind:value={oraclePassword} hideText={true} fullwidth={true} disabled={config.managedByEnvironment} className="mt-1" />

            <label class="mt-4 block text-sm text-textcolor2" for="oracle-tns-alias">
                {m.oracleTnsAlias()}
            </label>
<TextInput id="oracle-tns-alias" bind:value={oracleTnsAlias} fullwidth={true} disabled={config.managedByEnvironment} className="mt-1" />

            <label class="mt-4 block text-sm text-textcolor2" for="oracle-wallet-path">
                {m.oracleWalletPath()}
            </label>
<TextInput id="oracle-wallet-path" bind:value={oracleWalletPath} fullwidth={true} disabled={config.managedByEnvironment} className="mt-1" />

            <label class="mt-4 block text-sm text-textcolor2" for="oracle-wallet-password">
                {m.oracleWalletPassword()}
            </label>
<TextInput id="oracle-wallet-password" bind:value={oracleWalletPassword} hideText={true} fullwidth={true} disabled={config.managedByEnvironment} className="mt-1" />

            <label class="mt-4 block text-sm text-textcolor2" for="oracle-pool-size">
                {m.postgresPoolSize()}
            </label>
<NumberInput id="oracle-pool-size" bind:value={vendorPoolMax} min={1} max={100} fullwidth={true} disabled={config.managedByEnvironment} className="mt-1" />
        {/if}

        <!-- ── Azure 폼 ── -->
        {#if selectedVendor === 'azure'}
            <label class="mt-4 block text-sm text-textcolor2" for="azure-host">
                {m.azureHost()}
            </label>
<TextInput id="azure-host" bind:value={azureHost} fullwidth={true} disabled={config.managedByEnvironment} placeholder="server.database.windows.net" className="mt-1" />

            <label class="mt-4 block text-sm text-textcolor2" for="azure-database">
                {m.azureDatabase()}
            </label>
<TextInput id="azure-database" bind:value={azureDatabase} fullwidth={true} disabled={config.managedByEnvironment} className="mt-1" />

            <label class="mt-4 block text-sm text-textcolor2" for="azure-username">
                {m.azureUsername()}
            </label>
<TextInput id="azure-username" bind:value={azureUsername} fullwidth={true} disabled={config.managedByEnvironment} className="mt-1" />

            <label class="mt-4 block text-sm text-textcolor2" for="azure-password">
                {m.azurePassword()}
            </label>
<TextInput id="azure-password" bind:value={azurePassword} hideText={true} fullwidth={true} disabled={config.managedByEnvironment} className="mt-1" />

            <label class="mt-4 block text-sm text-textcolor2" for="azure-port">
                {m.azurePort()}
            </label>
<NumberInput id="azure-port" bind:value={azurePort} min={1} max={65535} fullwidth={true} disabled={config.managedByEnvironment} className="mt-1" />

            <label class="mt-4 block text-sm text-textcolor2" for="azure-pool-size">
                {m.postgresPoolSize()}
            </label>
<NumberInput id="azure-pool-size" bind:value={vendorPoolMax} min={1} max={100} fullwidth={true} disabled={config.managedByEnvironment} className="mt-1" />
        {/if}

        {#if config.enabled}
            <p class="mt-3 text-xs text-textcolor2">
                {m.postgresRevision()}: {config.revision ?? 0} · {config.initialized ? m.postgresInitialized() : m.postgresWaitingMigration()}
            </p>
        {/if}

        {#if !config.managedByEnvironment}
            <!-- 마이그레이션 옵션 -->
            <div class="mt-4 rounded-md border border-borderc bg-bgcolor/30 p-3">
                <CheckInput bind:check={migrate} name={m.sqlQuickSetupMigration()} />
                <p class="mt-1 pl-7 text-xs text-textcolor2">{m.sqlQuickSetupMigrationDescription()}</p>
            </div>

            <div class="mt-4 flex flex-wrap gap-2">
                <Button disabled={busy} onclick={testConnection}>
                    {busy ? m.sqlTesting() : m.sqlTestConnection()}
                </Button>
                <Button disabled={busy} onclick={applyConfiguration}>
                    {busy ? m.postgresApplying() : m.sqlApplyAndConnect()}
                </Button>
            </div>
        {/if}

        {#if config.enabled}
            <div class="mt-5 border-t border-darkborderc pt-4">
                <h4 class="text-sm font-semibold">{m.postgresTokenUsage()}</h4>
                <p class="mt-1 text-xs text-textcolor2">{m.postgresTokenUsageDescription()}</p>
                {#if tokenUsage.length === 0}
                    <p class="mt-3 text-sm text-textcolor2">{m.postgresTokenUsageEmpty()}</p>
                {:else}
                    <div class="mt-3 max-h-72 space-y-2 overflow-y-auto">
                        {#each tokenUsage as usage, tokenIndex (tokenIndex)}
                            <div class="flex items-center justify-between gap-3 rounded-md border border-darkborderc bg-bgcolor/30 p-2">
                                <div class="min-w-0 text-xs">
                                    <div class="font-medium text-textcolor">{usage.model}</div>
                                    <div class="mt-0.5 text-textcolor2">
                                        {usage.messageCount} {m.postgresTokenUsageMessages()}
                                    </div>
                                </div>
                                <div class="text-right text-xs text-textcolor2">
                                    <div>{m.postgresTokenUsageInput()}: {usage.totalInputTokens.toLocaleString()}</div>
                                    <div>{m.postgresTokenUsageOutput()}: {usage.totalOutputTokens.toLocaleString()}</div>
                                </div>
                            </div>
                        {/each}
                    </div>
                {/if}
            </div>

            <div class="mt-5 border-t border-darkborderc pt-4">
                <h4 class="text-sm font-semibold">{m.postgresHistory()}</h4>
                <p class="mt-1 text-xs text-textcolor2">{m.postgresHistoryDescription()}</p>
                {#if revisions.length === 0}
                    <p class="mt-3 text-sm text-textcolor2">{m.postgresHistoryEmpty()}</p>
                {:else}
                    <div class="mt-3 max-h-72 space-y-2 overflow-y-auto">
                        {#each revisions as revision (revision.id)}
                            <div class="flex items-center justify-between gap-3 rounded-md border border-darkborderc bg-bgcolor/30 p-2">
                                <div class="min-w-0 text-xs">
                                    <div class="font-medium text-textcolor">
                                        #{revision.id} · {revision.scope} / {revision.action}
                                    </div>
                                    <div class="mt-0.5 text-textcolor2">
                                        {new Date(revision.created_at).toLocaleString()} · {revision.change_count} {m.postgresHistoryChanges()}
                                    </div>
                                </div>
                                <Button disabled={busy || revision.id === revisions[0]?.id} onclick={() => restoreRevision(revision)}>
                                    {m.postgresRestore()}
                                </Button>
                            </div>
                        {/each}
                    </div>
                {/if}
            </div>
        {/if}
    {/if}
</section>

<!-- ─────────────────────────────────────────────────────────────
     백업 데이터베이스
──────────────────────────────────────────────────────────── -->
<section class="mt-5 rounded-lg border border-darkborderc bg-darkbg/40 p-4 text-textcolor">
    <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
            <h3 class="text-base font-semibold">{m.sqlBackupTitle()}</h3>
            <p class="mt-1 text-sm text-textcolor2">{m.sqlBackupDescription()}</p>
        </div>
        {#if backup}
            <span class="rounded-full px-2 py-1 text-xs {backup.enabled ? 'bg-selected text-textcolor' : 'bg-darkbutton text-textcolor2'}">
                {backup.enabled ? m.sqlBackupStatusEnabled() : m.sqlBackupStatusDisabled()}
            </span>
        {/if}
    </div>

    {#if backupLoadError}
        <p class="mt-3 rounded-md border border-draculared/50 bg-draculared/10 p-2 text-sm text-draculared">{backupLoadError}</p>
    {:else if backup === null}
        <p class="mt-3 text-sm text-textcolor2">{m.sqlBackupNotConfigured()}</p>
    {:else}
        <!-- 제공자 선택 -->
        <p class="mt-4 text-sm font-medium">{m.sqlBackupChooseVendor()}</p>
        <div class="mt-2 grid gap-2 sm:grid-cols-3">
            <button
                class="rounded-lg border p-3 text-left transition {backupVendor === 'postgres' ? 'border-selected bg-selected/10' : 'border-darkborderc bg-darkbg hover:border-selected hover:bg-selected/10'}"
                onclick={() => backupVendor = 'postgres'}
            >
                <div class="text-sm font-semibold">{m.sqlVendorPostgres()}</div>
                <div class="mt-1 text-xs text-textcolor2">{m.sqlVendorPostgresDesc()}</div>
            </button>
            <button
                class="rounded-lg border p-3 text-left transition {backupVendor === 'oracle' ? 'border-selected bg-selected/10' : 'border-darkborderc bg-darkbg hover:border-selected hover:bg-selected/10'}"
                onclick={() => backupVendor = 'oracle'}
            >
                <div class="text-sm font-semibold">{m.sqlVendorOracle()}</div>
                <div class="mt-1 text-xs text-textcolor2">{m.sqlVendorOracleDesc()}</div>
            </button>
            <button
                class="rounded-lg border p-3 text-left transition {backupVendor === 'azure' ? 'border-selected bg-selected/10' : 'border-darkborderc bg-darkbg hover:border-selected hover:bg-selected/10'}"
                onclick={() => backupVendor = 'azure'}
            >
                <div class="text-sm font-semibold">{m.sqlVendorAzure()}</div>
                <div class="mt-1 text-xs text-textcolor2">{m.sqlVendorAzureDesc()}</div>
            </button>
        </div>

        <!-- 연결 정보 폼 (vendor별) -->
        {#if backupVendor === 'postgres'}
            <label class="mt-4 block text-sm text-textcolor2" for="backup-pg-connection-string">
                {m.postgresConnectionString()}
            </label>
<TextInput id="backup-pg-connection-string" bind:value={backupPgConnectionString} fullwidth={true} placeholder="postgresql://user:password@host:5432/database" className="mt-1" />
        {:else if backupVendor === 'oracle'}
            <label class="mt-4 block text-sm text-textcolor2" for="backup-oracle-user">{m.oracleUser()}</label>
            <TextInput id="backup-oracle-user" bind:value={backupOracleUser} fullwidth={true} className="mt-1" />

            <label class="mt-4 block text-sm text-textcolor2" for="backup-oracle-password">{m.oraclePassword()}</label>
            <TextInput id="backup-oracle-password" bind:value={backupOraclePassword} hideText={true} fullwidth={true} className="mt-1" />

            <label class="mt-4 block text-sm text-textcolor2" for="backup-oracle-tns">{m.oracleTnsAlias()}</label>
            <TextInput id="backup-oracle-tns" bind:value={backupOracleTnsAlias} fullwidth={true} className="mt-1" />

            <label class="mt-4 block text-sm text-textcolor2" for="backup-oracle-wallet">{m.oracleWalletPath()}</label>
            <TextInput id="backup-oracle-wallet" bind:value={backupOracleWalletPath} fullwidth={true} className="mt-1" />

            <label class="mt-4 block text-sm text-textcolor2" for="backup-oracle-wallet-password">{m.oracleWalletPassword()}</label>
            <TextInput id="backup-oracle-wallet-password" bind:value={backupOracleWalletPassword} hideText={true} fullwidth={true} className="mt-1" />
        {:else if backupVendor === 'azure'}
            <label class="mt-4 block text-sm text-textcolor2" for="backup-azure-host">{m.azureHost()}</label>
            <TextInput id="backup-azure-host" bind:value={backupAzureHost} fullwidth={true} placeholder="server.database.windows.net" className="mt-1" />

            <label class="mt-4 block text-sm text-textcolor2" for="backup-azure-database">{m.azureDatabase()}</label>
            <TextInput id="backup-azure-database" bind:value={backupAzureDatabase} fullwidth={true} className="mt-1" />

            <label class="mt-4 block text-sm text-textcolor2" for="backup-azure-username">{m.azureUsername()}</label>
            <TextInput id="backup-azure-username" bind:value={backupAzureUsername} fullwidth={true} className="mt-1" />

            <label class="mt-4 block text-sm text-textcolor2" for="backup-azure-password">{m.azurePassword()}</label>
            <TextInput id="backup-azure-password" bind:value={backupAzurePassword} hideText={true} fullwidth={true} className="mt-1" />

            <label class="mt-4 block text-sm text-textcolor2" for="backup-azure-port">{m.azurePort()}</label>
            <NumberInput id="backup-azure-port" bind:value={backupAzurePort} min={1} max={65535} fullwidth={true} className="mt-1" />
        {/if}

        {#if backupVendor}
            <label class="mt-4 block text-sm text-textcolor2" for="backup-pool-size">{m.postgresPoolSize()}</label>
            <NumberInput id="backup-pool-size" bind:value={backupPoolMax} min={1} max={100} fullwidth={true} className="mt-1" />
        {/if}

        <!-- 백업 옵션 -->
        <div class="mt-4 rounded-md border border-borderc bg-bgcolor/30 p-3">
            <CheckInput bind:check={backupMirroring} name={m.sqlBackupMirroring()} />
            <p class="mt-1 pl-7 text-xs text-textcolor2">{m.sqlBackupMirroringDescription()}</p>
            <div class="mt-3">
                <CheckInput bind:check={backupSnapshotEnabled} name={m.sqlBackupSnapshot()} />
                <p class="mt-1 pl-7 text-xs text-textcolor2">{m.sqlBackupSnapshotDescription()}</p>
            </div>
            {#if backupSnapshotEnabled}
                <div class="mt-3 pl-7">
                    <label class="block text-sm text-textcolor2" for="backup-snapshot-interval">
                        {m.sqlBackupSnapshotInterval()}
                    </label>
<NumberInput id="backup-snapshot-interval" bind:value={backupSnapshotInterval} min={5} max={1440} fullwidth={true} className="mt-1" />
                </div>
            {/if}
        </div>

        <!-- 상태 (설정됨) -->
        {#if backup.configured}
            <div class="mt-4 rounded-md border border-borderc bg-bgcolor/30 p-3 text-xs text-textcolor2">
                <div class="flex flex-wrap gap-x-6 gap-y-1">
                    <span>{m.sqlBackupPrimaryRevision()}: {backup.primaryRevision ?? '—'}</span>
                    <span>{m.sqlBackupBackupRevision()}: {backup.backupRevision ?? '—'}</span>
                    {#if backup.lag !== null}
                        <span class="flex items-center gap-1">
                            {m.sqlBackupLag()}:
                            <span class={backup.lag > 0 ? 'text-draculared' : 'text-textcolor'}>{backup.lag}</span>
                        </span>
                    {/if}
                </div>
                <div class="mt-2 space-y-0.5">
                    <p>{m.sqlBackupLastMirror()}: {formatBackupTime(backup.lastMirrorAt)}</p>
                    <p>{m.sqlBackupLastSnapshot()}: {formatBackupTime(backup.lastSnapshotAt)}</p>
                    <p>{m.sqlBackupLastFullSync()}: {formatBackupTime(backup.lastFullSyncAt)}</p>
                </div>
                {#if backup.inFlight && !backupResyncing}
                    <p class="mt-2 text-textcolor">{m.sqlBackupInProgress()}</p>
                {/if}
                {#if backup.lastMirrorError}
                    <p class="mt-2 text-draculared">{m.sqlBackupLastError()}: {backup.lastMirrorError}</p>
                {/if}
                {#if backup.lastSnapshotError}
                    <p class="mt-2 text-draculared">{m.sqlBackupLastError()}: {backup.lastSnapshotError}</p>
                {/if}
                {#if backup.lastFullSyncError}
                    <p class="mt-2 text-draculared">{m.sqlBackupLastError()}: {backup.lastFullSyncError}</p>
                {/if}
            </div>
        {/if}

        <!-- 실시간 백업 진행 상황 표시 -->
        {#if backupResyncing && backupProgressData}
            <div class="mt-4 rounded-lg border border-selected/40 bg-selected/10 p-4 text-textcolor shadow-md transition-all duration-300">
                <div class="flex items-center justify-between gap-2">
                    <div class="flex items-center gap-2">
                        <svg class="h-4 w-4 animate-spin text-selected" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                            <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
                            <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z"></path>
                        </svg>
                        <span class="text-sm font-semibold text-textcolor">
                            {#if backupProgressData.stage === 'reading'}
                                {m.sqlBackupProgressReading()}
                            {:else if backupProgressData.stage === 'preparing'}
                                {m.sqlBackupProgressPreparing()}
                            {:else if backupProgressData.stage === 'connecting'}
                                {m.sqlBackupProgressConnecting()}
                            {:else if backupProgressData.stage === 'settings'}
                                {m.sqlBackupProgressSettings()}
                            {:else if backupProgressData.stage === 'characters'}
                                {m.sqlBackupProgressCharacters()}
                            {:else if backupProgressData.stage === 'chats'}
                                {m.sqlBackupProgressChats()}
                            {:else if backupProgressData.stage === 'messages'}
                                {m.sqlBackupProgressMessages()}
                            {:else if backupProgressData.stage === 'finalizing'}
                                {m.sqlBackupProgressFinalizing()}
                            {:else if backupProgressData.stage === 'done'}
                                {m.sqlBackupProgressDone()}
                            {:else}
                                {backupProgressData.message || m.sqlBackupInProgress()}
                            {/if}
                        </span>
                    </div>
                    <span class="text-sm font-bold text-selected">
                        {backupProgressData.percentage ?? 0}%
                    </span>
                </div>

                <!-- Progress bar track -->
                <div class="mt-3 h-2.5 w-full overflow-hidden rounded-full border border-darkborderc bg-bgcolor/50">
                    <div
                        class="h-full bg-selected transition-all duration-300"
                        style="width: {backupProgressData.percentage ?? 0}%"
                    ></div>
                </div>

                <!-- Details / Stats -->
                {#if backupProgressData.settingsCount !== undefined || backupProgressData.charactersCount !== undefined || backupProgressData.chatsCount !== undefined || backupProgressData.messagesCount !== undefined}
                    <div class="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-textcolor2">
                        {#if backupProgressData.settingsCount !== undefined}
                            <span>{m.sqlBackupStatsSettings()}: <span class="font-medium text-textcolor">{backupProgressData.settingsCount}</span></span>
                        {/if}
                        {#if backupProgressData.charactersCount !== undefined}
                            <span>{m.sqlBackupStatsCharacters()}: <span class="font-medium text-textcolor">{backupProgressData.charactersCount}</span></span>
                        {/if}
                        {#if backupProgressData.chatsCount !== undefined}
                            <span>{m.sqlBackupStatsChats()}: <span class="font-medium text-textcolor">{backupProgressData.chatsCount}</span></span>
                        {/if}
                        {#if backupProgressData.messagesCount !== undefined}
                            <span>{m.sqlBackupStatsMessages()}: <span class="font-medium text-textcolor">{backupProgressData.messagesCount.toLocaleString()}</span></span>
                        {/if}
                    </div>
                {/if}
            </div>
        {/if}

        <!-- 버튼 -->
        <div class="mt-4 flex flex-wrap gap-2">
            <Button disabled={backupTesting || backupApplying || !backupVendor} onclick={testBackupConnection}>
                {backupTesting ? m.sqlTesting() : m.sqlTestConnection()}
            </Button>
            <Button disabled={backupApplying || backupResyncing || !backupVendor} onclick={applyBackupConfiguration}>
                {backupApplying ? m.postgresApplying() : m.sqlBackupApply()}
            </Button>
            {#if backup.configured}
                <Button disabled={backupResyncing || backupApplying} onclick={resyncBackupNow}>
                    {backupResyncing ? m.sqlBackupResyncBusy() : m.sqlBackupResync()}
                </Button>
                <Button styled="danger" disabled={backupRemoving || backupResyncing || backupApplying} onclick={removeBackupConfiguration}>
                    {backupRemoving ? m.postgresApplying() : m.sqlBackupRemove()}
                </Button>
            {/if}
        </div>
    {/if}
</section>
