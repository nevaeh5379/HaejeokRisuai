<script lang="ts">
    import { createDatabaseSnapshot } from "src/ts/storage/database/databaseSnapshot";
    import * as m from "src/paraglide/messages";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { alertConfirm, alertError, alertMd, alertNormal } from "src/ts/gui/alert";
    import { downloadFile, getRequestLog } from "src/ts/core/globalApi.svelte";
    import { clearImageCache } from "src/ts/core/globalApi/media/assets";
    
    import { isCapacitorAndroid, isNodeServer, isTauri } from "src/ts/core/platform";
    import { shareAndroidDiagnostics } from "src/ts/android/androidCrashDiagnostics";
    import { z } from "zod";

    const jsonObjectSchema = z.record(z.string(), z.json());

    const settingsKeys = ["statics"] as const;
    const settingsDefaults = { statics: { messages: 0, imports: 0 } };
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(settingsKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(settingsKeys);
        },
    });
    const appSettings = $derived({
        ...settingsDefaults,
        ...(settingsQuery.data ?? {}),
    });

    const SHARED_TEXT_ENCODER = new TextEncoder();
    const KEYS_TO_REMOVE = new Set([
        'characters', 'loreBook', 'plugins', 'account', 'personas', 'username', 'userIcon', 'userNote',
        'modules', 'enabledModules', 'botPresets', 'characterOrder', 'webUiUrl',
        'hordeConfig', 'novelai', 'koboldURL', 'ooba', 'ainconfig', 'personaPrompt', 'promptTemplate',
        'deeplOptions', 'google', 'customPromptTemplateToggle', 'globalChatVariables', 'comfyConfig',
        'comfyUiUrl', 'translatorPrompt', 'translatorPresets', 'translatorPresetId', 'customModels', 'mcpURLs', 'authRefreshes'
    ]);

    /**
     * Reports whether an export key must be redacted from a bug-report snapshot.
     * 버그 리포트 스냅샷에서 삭제해야 하는 키인지 알려줍니다.
     *
     * @param key - Snapshot top-level key to inspect. 검사할 스냅샷 최상위 키.
     * @returns Whether the key should be removed. 키를 제거해야 하는지 여부.
     */
    function shouldRemoveExportKey(key: string): boolean {
        if (KEYS_TO_REMOVE.has(key)) return true;
        const lower = key.toLowerCase();
        return lower.includes('key') || lower.includes('proxy') || lower.includes('hypa');
    }

    /**
     * Serializes a snapshot for bug-report export, removing sensitive keys.
     * 버그 리포트 내보내기용으로 스냅샷을 직렬화하고 민감한 키를 제거함.
     *
     * @param snapshot - Snapshot value to serialize. 직렬화할 스냅샷 값.
     * @returns Pretty-printed JSON, or `null` when the snapshot is not a JSON object. 예쁘게 인쇄한 JSON이며, 스냅샷이 JSON 객체가 아니면 `null`.
     */
    function buildSettingsExportJson(snapshot: unknown): string | null {
        const parsed = jsonObjectSchema.safeParse(JSON.parse(JSON.stringify(snapshot)));
        if (!parsed.success) return null;
        const report = parsed.data;
        for (const key of Object.keys(report)) {
            if (shouldRemoveExportKey(key)) delete report[key];
        }
        report.meta = {
            isTauri: isTauri,
            isNodeServer: isNodeServer,
            protocol: location.protocol,
        };
        return JSON.stringify(report, null, 2);
    }

    /**
     * Shares Android diagnostics, reporting failures with an alert.
     * Android 진단 정보를 공유하고 실패 시 알림으로 보고함.
     */
    async function shareDiagnostics(): Promise<void> {
        try {
            await shareAndroidDiagnostics();
        } catch {
            await alertError(m.androidDiagnosticsShareFailed());
        }
    }

    /**
     * Shows the request log in a markdown alert.
     * 요청 로그를 마크다운 알림으로 표시함.
     */
    function showRequestLog(): void {
        alertMd(getRequestLog());
    }

    /**
     * Shows stored statistics as a markdown table.
     * 저장된 통계를 마크다운 표로 표시함.
     */
    function showStatistics(): void {
        let mdTable = "| Type | Value |\n| --- | --- |\n";
        const statics = appSettings.statics;
        for (const [key, value] of Object.entries(statics)) {
            mdTable += `| ${key} | ${value} |\n`;
        }
        mdTable += `\n\n<small>${m.staticsDisclaimer()}</small>`;
        alertMd(mdTable);
    }

    /**
     * Exports a redacted settings snapshot as a JSON file and copies it to the clipboard.
     * 민감한 키를 제거한 설정 스냅샷을 JSON 파일로 내보내고 클립보드에 복사함.
     */
    async function exportSettingsForBugReport(): Promise<void> {
        const snapshot = await createDatabaseSnapshot();
        const json = buildSettingsExportJson(snapshot);
        if (json === null) {
            await alertError("Invalid settings snapshot");
            return;
        }
        await downloadFile('risuai-settings-report.json', SHARED_TEXT_ENCODER.encode(json));
        await navigator.clipboard.writeText(json);
        alertNormal(m.settingsExported());
    }

    async function handleClearImageCache(): Promise<void> {
        const confirmed = await alertConfirm(m.clearImageCacheConfirm());
        if (!confirmed) return;
        await clearImageCache();
        alertNormal(m.clearImageCacheDone());
    }

</script>

{#if isCapacitorAndroid}
    <Button className="mt-4" onclick={shareDiagnostics}>
        {m.androidDiagnosticsShare()}
    </Button>
{/if}

<Button className="mt-4" onclick={showRequestLog}>
    {m.ShowLog()}
</Button>

<Button className="mt-4" onclick={showStatistics}>
Show Statistics
</Button>

<Button className="mt-4" onclick={() => void exportSettingsForBugReport()}>
Export Settings for Bug Report
</Button>

<Button className="mt-4" onclick={() => void handleClearImageCache()}>
{m.clearImageCache()}
</Button>
