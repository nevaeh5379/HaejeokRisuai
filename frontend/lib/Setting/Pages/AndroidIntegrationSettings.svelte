<script lang="ts">
    import { useSettingsSave } from "src/ts/setting/debouncedWrite";
    import Button from '../../UI/GUI/Button.svelte';
    import NumberInput from '../../UI/GUI/NumberInput.svelte';
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import {
        DEFAULT_WIDGET_BOT_COUNT,
        MAX_WIDGET_BOT_COUNT,
        MIN_WIDGET_BOT_COUNT,
        refreshAndroidNativeSurfaces,
    } from 'src/ts/android/androidNativeSurfaces';
    import {
        requestAndroidQuickSettingsTile,
        requestAndroidWidget,
        type AndroidWidgetType,
    } from 'src/ts/android/androidNativeIntegration';

    const ko = typeof navigator !== 'undefined' && navigator.language.toLowerCase().startsWith('ko');
    let busy = $state(false);
    let status = $state('');

    const rootKeys = ["androidWidgetBotCount"] as const;
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(rootKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(rootKeys);
        },
    });

    let botCount = $state(DEFAULT_WIDGET_BOT_COUNT);
    $effect(() => {
        const count = settingsQuery.data?.androidWidgetBotCount ?? DEFAULT_WIDGET_BOT_COUNT;
        if (!settingsSave.pending) botCount = count;
    });

    const settingsSave = useSettingsSave();

    /**
     * Persists the widget bot display count to SQL storage.
     * 위젯 봇 표시 개수를 SQL 저장소에 저장함.
     *
     * @param count - Clamped bot count to persist. 저장할 보정된 봇 개수.
     */
    function saveBotCount(count: number): void {
        settingsSave.schedule(async () => {
            const sql = await getSqlStorage();
            await sql.setting.set("androidWidgetBotCount", count);
            await refreshAndroidNativeSurfaces();
        });
    }

    function onBotCountChange() {
        const clamped = Math.max(
            MIN_WIDGET_BOT_COUNT,
            Math.min(MAX_WIDGET_BOT_COUNT, Math.floor(botCount || DEFAULT_WIDGET_BOT_COUNT))
        );
        botCount = clamped;
        saveBotCount(clamped);
    }

    /**
     * Builds the status message for a widget pin request result.
     * 위젯 고정 요청 결과에 대한 상태 메시지를 만듭니다.
     *
     * @param supported - Whether the launcher supports widget pin requests. 런처가 위젯 고정 요청을 지원하는지 여부.
     * @param accepted - Whether the launcher accepted the request. 런처가 요청을 받았는지 여부.
     * @returns Localized status message. 지역화된 상태 메시지.
     */
    function widgetStatus(supported: boolean, accepted: boolean): string {
        if (!supported) {
            return ko ? '이 런처는 앱의 위젯 추가 요청을 지원하지 않습니다.' : 'This launcher does not support widget pin requests.';
        }
        if (accepted) {
            return ko ? '홈 화면 위젯 추가 요청을 보냈습니다.' : 'Widget pin request sent.';
        }
        return ko ? '런처가 위젯 추가 요청을 받지 않았습니다.' : 'The launcher did not accept the widget request.';
    }

    /**
     * Builds the status message for a Quick Settings tile request result.
     * 빠른 설정 타일 요청 결과에 대한 상태 메시지를 만듭니다.
     *
     * @param supported - Whether programmatic tile requests are supported. 프로그래밍 방식 타일 요청이 지원되는지 여부.
     * @returns Localized status message. 지역화된 상태 메시지.
     */
    function tileStatus(supported: boolean): string {
        if (supported) {
            return ko ? '빠른 설정 타일 추가 요청을 보냈습니다.' : 'Quick Settings tile request sent.';
        }
        return ko ? 'Android 13 이상에서 앱이 타일 추가를 요청할 수 있습니다.' : 'Programmatic tile requests require Android 13 or newer.';
    }

    async function addWidget(type: AndroidWidgetType) {
        busy = true;
        try {
            await refreshAndroidNativeSurfaces();
            const result = await requestAndroidWidget(type);
            status = widgetStatus(result.supported, result.accepted);
        } finally {
            busy = false;
        }
    }

    async function addTile() {
        busy = true;
        try {
            const result = await requestAndroidQuickSettingsTile();
            status = tileStatus(result.supported);
        } finally {
            busy = false;
        }
    }

    async function refreshSurfaces() {
        busy = true;
        try {
            await refreshAndroidNativeSurfaces();
            status = ko ? 'Android 시스템 항목을 갱신했습니다.' : 'Android system surfaces refreshed.';
        } finally {
            busy = false;
        }
    }
</script>

<section class="mt-6 border border-darkborderc rounded-xl p-4 bg-darkbg/40">
    <h3 class="text-lg font-semibold text-textcolor">Android integration</h3>
    <p class="mt-1 text-sm text-textcolor2">
        {ko
            ? '최근 채팅을 위젯, 빠른 설정, 공유 메뉴와 연결합니다.'
            : 'Connect recent chats to widgets, Quick Settings, and Android sharing.'}
    </p>
    <div class="mt-4 flex flex-wrap gap-2">
        <Button onclick={() => addWidget('recent')} disabled={busy}>
            {ko ? '최근 채팅 카드 추가' : 'Add recent chat card'}
        </Button>
        <Button onclick={() => addWidget('compact')} disabled={busy}>
            {ko ? '최근 봇 아이콘 추가' : 'Add recent bot icon'}
        </Button>
        <Button onclick={() => addWidget('grid')} disabled={busy}>
            {ko ? '최근 봇 그리드 추가' : 'Add recent bot grid'}
        </Button>
        <Button onclick={() => addWidget('strip')} disabled={busy}>
            {ko ? '최근 봇 가로줄 추가' : 'Add recent bot strip'}
        </Button>
        <Button onclick={addTile} disabled={busy}>
            {ko ? '빠른 설정 타일 추가' : 'Add Quick Settings tile'}
        </Button>
        <Button styled="outlined" onclick={refreshSurfaces} disabled={busy}>
            {ko ? '시스템 항목 새로고침' : 'Refresh system surfaces'}
        </Button>
    </div>
    <div class="mt-4 pt-4 border-t border-darkborderc/60 flex flex-col gap-2">
        <label for="android-widget-bot-count" class="text-sm font-medium text-textcolor">
            {ko ? '위젯 봇 표시 개수' : 'Widget bot display count'}
        </label>
        <p class="text-xs text-textcolor2">
            {ko
                ? `최근 봇 그리드 및 가로줄 위젯에 표시할 봇 개수입니다. (기본값: ${DEFAULT_WIDGET_BOT_COUNT})`
                : `Number of bots to display in the grid and strip widgets. (Default: ${DEFAULT_WIDGET_BOT_COUNT})`}
        </p>
        <div class="w-32">
            <NumberInput
                id="android-widget-bot-count"
                min={MIN_WIDGET_BOT_COUNT}
                max={MAX_WIDGET_BOT_COUNT}
                bind:value={botCount}
                onChange={onBotCountChange}
            />
        </div>
    </div>
    {#if status}
        <p class="mt-3 text-sm text-textcolor2" aria-live="polite">{status}</p>
    {/if}
</section>
