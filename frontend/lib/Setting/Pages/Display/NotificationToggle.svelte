<script lang="ts">
    import { language } from 'src/lang';
    import { alertError } from 'src/ts/alert';
    import { createSettingsQuery } from "src/ts/storage/sql/sqlQuery.svelte";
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

    const settingsQuery = createSettingsQuery(
        ["notification"] as const,
        { notification: false },
    );
    let notification = $state(false);
    let notificationInitialized = $state(false);
    $effect(() => {
        if (notificationInitialized || !settingsQuery.loaded) return;
        notification = settingsQuery.values.notification;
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
