<script lang="ts">
    import { language } from 'src/lang';
    import { alertError } from 'src/ts/gui/alert';
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import Check from 'src/lib/UI/GUI/CheckInput.svelte';
    import {
        requestNativeChatNotificationPermission,
        usesNativeChatLifecycle,
    } from 'src/ts/android/androidChatLifecycle';
    import {
        subscribeChatResponsePush,
        unsubscribeChatResponsePush,
    } from 'src/ts/network/pushSubscriptions';

    const settingsKeys = ["notification"] as const;
    const settingsDefaults = { notification: false };
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(settingsKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(settingsKeys);
        },
    });
    const settings = $derived({
        ...settingsDefaults,
        ...(settingsQuery.data ?? {}),
    });
    let notification = $state(false);
    let notificationInitialized = $state(false);
    $effect(() => {
        if (notificationInitialized || settingsQuery.data == null) return;
        notification = settings.notification;
        notificationInitialized = true;
    });

    /**
     * Persists the notification preference and updates local UI state.
     * 알림 설정을 저장하고 로컬 UI 상태를 갱신합니다.
     *
     * @param enabled - Whether notifications should be enabled. 알림 활성화 여부입니다.
     */
    async function saveNotification(enabled: boolean): Promise<void> {
        notification = enabled;
        const sql = await getSqlStorage();
        await sql.setting.set("notification", enabled);
    }
</script>

<div class="flex items-center mt-2">
    <Check
        check={notification}
        name={language.notification}
        onChange={async (checked) => {
            if (!checked) {
                await saveNotification(false);
                await unsubscribeChatResponsePush();
                return;
            }
            await saveNotification(true);
            if (usesNativeChatLifecycle()) {
                const granted = await requestNativeChatNotificationPermission();
                if (!granted) {
                    alertError(language.permissionDenied);
                    await saveNotification(false);
                }
                return;
            }
            if (typeof Notification === 'undefined') {
                alertError(language.permissionDenied);
                await saveNotification(false);
                return;
            }
            if (Notification.permission !== 'granted') {
                const permission = await Notification.requestPermission();
                if (permission !== 'granted') {
                    alertError(language.permissionDenied);
                    await saveNotification(false);
                    return;
                }
            }
            await subscribeChatResponsePush();
        }}
    />
</div>
