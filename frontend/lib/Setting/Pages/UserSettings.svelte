<script lang="ts">
    import { useRootSettingsSave } from "src/ts/setting/settingsSave";
    import type { HelpKey } from "src/lang";
    import * as m from "src/paraglide/messages";
    import { alertConfirm, alertError, alertNormal } from "src/ts/gui/alert";
    import { loadInternalBackup } from "src/ts/core/globalApi.svelte";
    import { isTauri, isNodeServer } from "src/ts/core/platform";
    import { getActiveStorageRuntime } from "src/ts/storage/runtime/activeStorageRuntime";
    import { checkDriver } from "src/ts/drive/drive";
    import { LoadLocalBackup, SaveLocalBackup, SavePartialLocalBackup } from "src/ts/drive/backup/local";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import NumberInput from "src/lib/UI/GUI/NumberInput.svelte";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
    import {
        DEFAULT_LOCAL_BACKUP_PERFORMANCE,
        LOCAL_BACKUP_PERFORMANCE_LIMITS,
    } from "src/ts/storage/backup/localBackupPerformance";
    import { exportAsDataset } from "src/ts/storage/backup/exportAsDataset";
    import { cleanColdStorage } from "src/ts/process/coldstorage/coldstorage.svelte";
    import { migrateLocalInlaysToServer } from "src/ts/process/files/inlays";
    import Help from "src/lib/Others/Help.svelte";
    import CollapsibleSettingsSection from "src/lib/Setting/Wrappers/CollapsibleSettingsSection.svelte";
    import { requestedSettingAnchor } from "src/ts/setting/searchIndex";

    let inlayMigrating = $state(false);
    const isRemoteStorage = (() => {
        if (isNodeServer) return true;
        try {
            return getActiveStorageRuntime().isRemote;
        } catch {
            return false;
        }
    })();

    const backupPerformanceKeys = [
        "localBackupDatabasePageRecords",
        "localBackupFragmentRecords",
        "localBackupWriterBufferKiB",
        "localBackupProgressUpdateMs",
    ] as const;
    type BackupPerformanceKey = (typeof backupPerformanceKeys)[number];
    type BackupPerformanceSettings = Required<Pick<SettingFields, BackupPerformanceKey>>;
    const defaultBackupPerformance: BackupPerformanceSettings = {
        localBackupDatabasePageRecords: DEFAULT_LOCAL_BACKUP_PERFORMANCE.databasePageRecords,
        localBackupFragmentRecords: DEFAULT_LOCAL_BACKUP_PERFORMANCE.fragmentRecords,
        localBackupWriterBufferKiB: DEFAULT_LOCAL_BACKUP_PERFORMANCE.writerBufferKiB,
        localBackupProgressUpdateMs: DEFAULT_LOCAL_BACKUP_PERFORMANCE.progressUpdateMs,
    };
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(backupPerformanceKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(backupPerformanceKeys);
        },
    });
    const settings = $derived({
        ...defaultBackupPerformance,
        ...(settingsQuery.data ?? {}),
    });
    let appSettings = $state<BackupPerformanceSettings>({
        ...defaultBackupPerformance,
    });
    let settingsInitialized = $state(false);
    let previousSettingsSnapshot: BackupPerformanceSettings | null = null;
    let lastSettingsSnapshot = "";
    const settingsSave = useRootSettingsSave();

    $effect(() => {
        if (settingsInitialized || settingsQuery.data == null) return;
        const values = settings;
        const merged: BackupPerformanceSettings = structuredClone($state.snapshot({
            localBackupDatabasePageRecords: values.localBackupDatabasePageRecords,
            localBackupFragmentRecords: values.localBackupFragmentRecords,
            localBackupWriterBufferKiB: values.localBackupWriterBufferKiB,
            localBackupProgressUpdateMs: values.localBackupProgressUpdateMs,
        }));
        appSettings = merged;
        previousSettingsSnapshot = structuredClone(merged);
        lastSettingsSnapshot = JSON.stringify(merged);
        settingsInitialized = true;
    });

    $effect(() => {
        if (!settingsInitialized || previousSettingsSnapshot === null) return;
        const snapshot = $state.snapshot(appSettings);
        const allFiniteNumbers = backupPerformanceKeys.every(
            (key) => typeof snapshot[key] === "number" && Number.isFinite(snapshot[key]),
        );
        if (!allFiniteNumbers) return;
        const serialized = JSON.stringify(snapshot);
        if (serialized === lastSettingsSnapshot) return;
        const previous = previousSettingsSnapshot;
        previousSettingsSnapshot = structuredClone(snapshot);
        lastSettingsSnapshot = serialized;
        for (const key of backupPerformanceKeys) {
            if (previous[key] === snapshot[key]) continue;
            settingsSave.set(key, snapshot[key]);
        }
    });
    let backupSaveOpen = $state(true);
    let backupRestoreOpen = $state(true);
    let dataToolsOpen = $state(false);
    let localBackupPerformanceOpen = $state(false);

    $effect(() => {
        const anchor = $requestedSettingAnchor;
        if (!anchor) return;
        if (anchor.startsWith("backup.save")) {
            backupSaveOpen = true;
        } else if (anchor.startsWith("backup.load")) {
            backupRestoreOpen = true;
        } else if (
            anchor.startsWith("backup.clean") ||
            anchor.startsWith("backup.inlay") ||
            anchor.startsWith("backup.export")
        ) {
            dataToolsOpen = true;
        } else if (anchor.startsWith("backup.performance")) {
            localBackupPerformanceOpen = true;
        }
    });

    function resetLocalBackupPerformance() {
        appSettings.localBackupDatabasePageRecords = DEFAULT_LOCAL_BACKUP_PERFORMANCE.databasePageRecords;
        appSettings.localBackupFragmentRecords = DEFAULT_LOCAL_BACKUP_PERFORMANCE.fragmentRecords;
        appSettings.localBackupWriterBufferKiB = DEFAULT_LOCAL_BACKUP_PERFORMANCE.writerBufferKiB;
        appSettings.localBackupProgressUpdateMs = DEFAULT_LOCAL_BACKUP_PERFORMANCE.progressUpdateMs;
    }

    async function runInlayMigration() {
        if (inlayMigrating) return;
        inlayMigrating = true;
        try {
            const result = await migrateLocalInlaysToServer();
            if (result.failed > 0) {
                void alertError(m.inlayMigrationPartial({ migrated: result.migrated, failed: result.failed }));
            } else {
                alertNormal(m.inlayMigrationDone({ count: result.migrated }));
            }
        } catch (error) {
            void alertError(error);
        } finally {
            inlayMigrating = false;
        }
    }

    async function uploadInlayImages() {
        if (inlayMigrating) return;
        if (await alertConfirm(m.inlayMigrationConfirm())) {
            await runInlayMigration();
        }
    }

    async function saveNativeBackup() {
        await settingsSave.flush();
        if (await alertConfirm(m.backupConfirm())) {
            void SaveLocalBackup("native");
        }
    }

    async function saveCompatibleBackup() {
        await settingsSave.flush();
        if (await alertConfirm(m.backupConfirm())) {
            void SaveLocalBackup("compatible");
        }
    }

    async function saveDriveBackup() {
        await settingsSave.flush();
        if (await alertConfirm(m.backupConfirm())) {
            localStorage.setItem("backup", "save");
            void checkDriver(isTauri || isNodeServer ? "savetauri" : "save");
        }
    }

    async function restoreLocalBackup() {
        if (
            (await alertConfirm(m.backupLoadConfirm())) &&
            (await alertConfirm(m.backupLoadConfirm2()))
        ) {
            void LoadLocalBackup();
        }
    }

    async function restoreInternalBackup() {
        if (
            (await alertConfirm(m.backupLoadConfirm())) &&
            (await alertConfirm(m.backupLoadConfirm2()))
        ) {
            void loadInternalBackup();
        }
    }

    async function loadDriveBackup() {
        if (
            (await alertConfirm(m.backupLoadConfirm())) &&
            (await alertConfirm(m.backupLoadConfirm2()))
        ) {
            localStorage.setItem("backup", "load");
            void checkDriver(isTauri || isNodeServer ? "loadtauri" : "load");
        }
    }

    async function cleanUnusedColdStorage() {
        if (await alertConfirm(m.cleanColdStorageConfirm())) {
            void cleanColdStorage();
        }
    }
</script>

{#snippet backupAction(anchorId: string, helpKey: HelpKey, action: () => void, label: string)}
    <div class="flex items-center gap-2" data-setting-id={anchorId}>
        <Button className="grow" onclick={action}>{label}</Button>
        <Help key={helpKey} />
    </div>
{/snippet}

<h2 class="mb-2 text-2xl font-bold mt-2">{m.data()} & {m.backup()}</h2>

<div class="flex max-w-3xl flex-col gap-5">
    <CollapsibleSettingsSection
        title={m.backupSaveSection()}
        help="backupSaveSection"
        bind:open={backupSaveOpen}
    >
        {@render backupAction("backup.saveNative", "saveBackupLocalNative", () => { void saveNativeBackup(); }, m.saveBackupLocalNative())}
        {@render backupAction("backup.saveCompatible", "saveBackupLocalCompatible", () => { void saveCompatibleBackup(); }, m.saveBackupLocalCompatible())}
        {@render backupAction("backup.savePartial", "savePartialLocalBackup", () => { void settingsSave.flush().then(() => SavePartialLocalBackup()); }, m.savePartialLocalBackup())}
        {@render backupAction("backup.saveDrive", "savebackup", () => { void saveDriveBackup(); }, m.savebackup())}
    </CollapsibleSettingsSection>

    <CollapsibleSettingsSection
        anchorId="backup.performance"
        title={m.localBackupPerformanceTitle()}
        bind:open={localBackupPerformanceOpen}
    >
        <div class="grid gap-3 md:grid-cols-2">
            <div>
                <div class="flex items-center gap-1">
                    <label class="text-xs font-medium text-textcolor2" for="local-backup-page-records">{m.localBackupDatabasePageRecords()}</label>
                    <Help key="localBackupDatabasePageRecords" />
                </div>
                <NumberInput
                    id="local-backup-page-records"
                    bind:value={appSettings.localBackupDatabasePageRecords}
                    min={LOCAL_BACKUP_PERFORMANCE_LIMITS.databasePageRecords.min}
                    max={LOCAL_BACKUP_PERFORMANCE_LIMITS.databasePageRecords.max}
                    fullwidth={true}
                    className="mt-1"
                />
            </div>
            <div>
                <div class="flex items-center gap-1">
                    <label class="text-xs font-medium text-textcolor2" for="local-backup-fragment-records">{m.localBackupFragmentRecords()}</label>
                    <Help key="localBackupFragmentRecords" />
                </div>
                <NumberInput
                    id="local-backup-fragment-records"
                    bind:value={appSettings.localBackupFragmentRecords}
                    min={LOCAL_BACKUP_PERFORMANCE_LIMITS.fragmentRecords.min}
                    max={LOCAL_BACKUP_PERFORMANCE_LIMITS.fragmentRecords.max}
                    fullwidth={true}
                    className="mt-1"
                />
            </div>
            <div>
                <div class="flex items-center gap-1">
                    <label class="text-xs font-medium text-textcolor2" for="local-backup-writer-buffer">{m.localBackupWriterBufferKiB()}</label>
                    <Help key="localBackupWriterBufferKiB" />
                </div>
                <NumberInput
                    id="local-backup-writer-buffer"
                    bind:value={appSettings.localBackupWriterBufferKiB}
                    min={LOCAL_BACKUP_PERFORMANCE_LIMITS.writerBufferKiB.min}
                    max={LOCAL_BACKUP_PERFORMANCE_LIMITS.writerBufferKiB.max}
                    fullwidth={true}
                    className="mt-1"
                />
            </div>
            <div>
                <div class="flex items-center gap-1">
                    <label class="text-xs font-medium text-textcolor2" for="local-backup-progress-interval">{m.localBackupProgressUpdateMs()}</label>
                    <Help key="localBackupProgressUpdateMs" />
                </div>
                <NumberInput
                    id="local-backup-progress-interval"
                    bind:value={appSettings.localBackupProgressUpdateMs}
                    min={LOCAL_BACKUP_PERFORMANCE_LIMITS.progressUpdateMs.min}
                    max={LOCAL_BACKUP_PERFORMANCE_LIMITS.progressUpdateMs.max}
                    fullwidth={true}
                    className="mt-1"
                />
            </div>
        </div>
        <Button styled="outlined" size="sm" onclick={resetLocalBackupPerformance}>
            {m.localBackupPerformanceReset()}
        </Button>
    </CollapsibleSettingsSection>

    <CollapsibleSettingsSection
        title={m.backupRestoreSection()}
        help="backupRestoreSection"
        bind:open={backupRestoreOpen}
    >
        {@render backupAction("backup.loadLocal", "loadBackupLocal", () => { void restoreLocalBackup(); }, m.loadBackupLocal())}
        {@render backupAction("backup.loadInternal", "loadInternalBackup", () => { void restoreInternalBackup(); }, m.loadInternalBackup())}
        {@render backupAction("backup.loadDrive", "loadbackup", () => { void loadDriveBackup(); }, m.loadbackup())}
    </CollapsibleSettingsSection>

    <CollapsibleSettingsSection
        title={m.dataToolsSection()}
        help="dataToolsSection"
        bind:open={dataToolsOpen}
    >
        {@render backupAction("backup.cleanColdStorage", "cleanColdStorage", () => { void cleanUnusedColdStorage(); }, m.cleanColdStorage())}
        {#if isRemoteStorage}
            <div class="flex items-center gap-2" data-setting-id="backup.inlayMigration">
                <Button className="grow" disabled={inlayMigrating} onclick={() => { void uploadInlayImages(); }}>
                    {inlayMigrating ? m.inlayMigrationRunning() : m.inlayMigrationButton()}
                </Button>
                <Help key="inlayMigration" />
            </div>
        {/if}
        {@render backupAction("backup.exportDataset", "exportAsDataset", () => { void exportAsDataset(); }, m.exportAsDataset())}
    </CollapsibleSettingsSection>
</div>