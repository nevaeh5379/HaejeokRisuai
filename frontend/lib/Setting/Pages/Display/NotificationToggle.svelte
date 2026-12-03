<script lang="ts">
    import { language } from 'src/lang';
    import { alertError } from 'src/ts/alert';
    import { appSettings } from "src/ts/storage/sql/settingsStorage.svelte";
    import Check from 'src/lib/UI/GUI/CheckInput.svelte';
    import {
        requestNativeChatNotificationPermission,
        usesNativeChatLifecycle,
    } from 'src/ts/android/androidChatLifecycle';
    import {
        subscribeChatResponsePush,
        unsubscribeChatResponsePush,
    } from 'src/ts/network/pushSubscriptions';
</script>

<div class="flex items-center mt-2">
    <Check
        bind:check={appSettings.notification}
        name={language.notification}
        onChange={async () => {
            if (!appSettings.notification) {
                await unsubscribeChatResponsePush();
                return;
            }
            if (usesNativeChatLifecycle()) {
                const granted = await requestNativeChatNotificationPermission();
                if (!granted) {
                    alertError(language.permissionDenied);
                    appSettings.notification = false;
                }
                return;
            }
            if (typeof Notification === 'undefined') {
                alertError(language.permissionDenied);
                appSettings.notification = false;
                return;
            }
            if (Notification.permission !== 'granted') {
                const permission = await Notification.requestPermission();
                if (permission !== 'granted') {
                    alertError(language.permissionDenied);
                    appSettings.notification = false;
                    return;
                }
            }
            await subscribeChatResponsePush();
        }}
    />
</div>
