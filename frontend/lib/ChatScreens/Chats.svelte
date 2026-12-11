<script lang="ts">
    import type { Message } from "@risuai/protocol/domain/database.ts";
    import { onDestroy } from 'svelte';
    import { selectedCharID } from 'src/ts/stores.svelte';
    import { appSettings } from "src/ts/storage/sql/settingsStorage.svelte";
    import { activeCharacterState } from "src/ts/storage/sql/activeCharacter.svelte";
    import { ChatListRenderer } from "src/ts/chatRender";
    import { get } from 'svelte/store';

    const getCurrentChatRoomId = () => {
        if (targetCharacterIndex < 0 || targetChatIndex < 0) return null;
        return activeCharacterState.activeChatId;
    };

    let {
        messages,
        onReroll = () => {},
        unReroll = () => {},
        currentUsername,
        userIcon,
        loadPages = messages.length,
        userIconPortrait,
        hasNewUnreadMessage = $bindable(false),
        hideButtons = false,
        renderFromBeginning = false,
        targetCharacterIndex = get(selectedCharID),
        targetChatIndex = activeCharacterState.activeChatIndex,
    }:{
        messages: Message[]
        onReroll?: (messageIndex?: number) => void | Promise<void>
        unReroll?: (messageIndex?: number) => void | Promise<void>
        currentUsername: string
        userIcon: string
        loadPages?: number
        userIconPortrait?: boolean
        hasNewUnreadMessage?: boolean
        hideButtons?: boolean
        renderFromBeginning?: boolean
        targetCharacterIndex?: number
        targetChatIndex?: number
    } = $props();

    let chatBody: HTMLDivElement;
    const renderer = new ChatListRenderer();

    onDestroy(() => {
        renderer.dispose();
    });

    function checkIfAtBottom() {
        if (!chatBody || !chatBody.parentElement) return true;
        const sc = chatBody.parentElement;
        const lastEl = chatBody.firstElementChild;
        if (!lastEl) return true;
        const rect = lastEl.getBoundingClientRect();
        const scRect = sc.getBoundingClientRect();
        return rect.top <= scRect.bottom + 100;
    }

    export const scrollToLatestMessage = () => {
        if (!chatBody) return;
        hasNewUnreadMessage = false;
        const element = chatBody.firstElementChild;
        if (element) {
            element.scrollIntoView({ behavior: 'instant', block: 'start' });
        }
    };

    let previousLength = 0;
    let previousChatRoomId: string | null = null;

    $effect(() => {
        renderer.attach(chatBody ?? null);
        const currentChatRoomId = getCurrentChatRoomId();
        const isSameChat = currentChatRoomId === previousChatRoomId;
        if (!isSameChat) {
            renderer.clear();
        }
        const wasAtBottom = checkIfAtBottom();
        renderer.sync({
            messages,
            currentUsername,
            userIcon,
            loadPages,
            userIconPortrait,
            hideButtons,
            renderFromBeginning,
            onReroll,
            unReroll,
        });

        // Only auto-scroll if it's the same chat and new messages were added
        if (!hideButtons && isSameChat && messages.length > previousLength) {
            const lastMsg = messages[messages.length - 1];
            if (lastMsg && lastMsg.role === 'char' && appSettings.autoScrollToNewMessage) {
                if (renderFromBeginning) {
                    hasNewUnreadMessage = true;
                } else if (wasAtBottom || appSettings.alwaysScrollToNewMessage) {
                    const element = chatBody.firstElementChild;
                    if (element) {
                        setTimeout(() => {
                            element.scrollIntoView({ behavior: 'instant', block: 'start' });
                        }, 700);
                    }
                } else {
                    hasNewUnreadMessage = true;
                }
            }
        }
        previousLength = messages.length;
        previousChatRoomId = currentChatRoomId;
    });
</script>

<div class="flex flex-col-reverse" bind:this={chatBody}></div>
