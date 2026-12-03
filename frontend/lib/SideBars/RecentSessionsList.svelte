<script lang="ts">
    import { onMount } from 'svelte';
    import { appSettings } from "src/ts/storage/sql/settingsStorage.svelte";
import { charactersState, getSelectedCharacterId } from "src/ts/storage/sql/characterStorage.svelte";
    import { language } from 'src/lang';
    import { getCharImage } from 'src/ts/characterImage';
    import { getPreparedNativeThumbnailSrc, preloadThumbnails, preloadThumbnailsDecoded } from 'src/ts/globalApi.svelte';
    import { isCapacitor } from 'src/ts/platform';
    import { shouldEagerLoadRecentSessionThumbnails } from 'src/ts/gui/recentSessionThumbnails';
    import { resolveRecentChatActiveTarget } from 'src/ts/recentChatActivity';
    import { getSafeNavigatorLanguages } from 'src/ts/locale';
    import { sideBarStore, selectedCharID, ReloadGUIPointer } from 'src/ts/stores.svelte';
    import { getSqlRuntime } from 'src/ts/storage/sql/sqlRuntime';
    import SidebarAvatar from './SidebarAvatar.svelte';
    import {
        MessageSquareIcon,
        SearchIcon,
        XIcon,
        ClockIcon,
        UsersIcon,
        FolderIcon,
        MessageCircleIcon,
    } from '@lucide/svelte';

    interface Props {
        reseter?: () => void;
    }

    let { reseter = () => {} }: Props = $props();

    function recentThumbnail(loc: string) {
        return getPreparedNativeThumbnailSrc(loc) ?? getCharImage(loc, 'plain', { thumbnail: true });
    }

    let searchInput = $state('');

    const agoFormatter = new Intl.RelativeTimeFormat(
        getSafeNavigatorLanguages(),
        { style: 'short' }
    );

    function makeAgoText(time: number): string {
        if (!time || time <= 0) {
            return '';
        }
        const diff = Date.now() - time;
        if (diff < 60000) {
            const sec = Math.max(1, Math.floor(diff / 1000));
            return agoFormatter.format(-sec, 'second');
        }
        if (diff < 3600000) {
            const min = Math.floor(diff / 60000);
            return agoFormatter.format(-min, 'minute');
        }
        if (diff < 86400000) {
            const hour = Math.floor(diff / 3600000);
            return agoFormatter.format(-hour, 'hour');
        }
        if (diff < 604800000) {
            const day = Math.floor(diff / 86400000);
            return agoFormatter.format(-day, 'day');
        }
        if (diff < 2592000000) {
            const week = Math.floor(diff / 604800000);
            return agoFormatter.format(-week, 'week');
        }
        if (diff < 31536000000) {
            const month = Math.floor(diff / 2592000000);
            return agoFormatter.format(-month, 'month');
        }
        const year = Math.floor(diff / 31536000000);
        return agoFormatter.format(-year, 'year');
    }

    interface SessionItem {
        charIndex: number;
        chatIndex: number;
        chatId?: string;
        characterName: string;
        characterImage?: string;
        characterId?: string;
        isGroup: boolean;
        chatName: string;
        folderName?: string;
        lastMessageSnippet: string;
        timestamp: number;
        agoText: string;
    }

    function cleanSnippet(text: string): string {
        if (!text) return '';
        return text
            .replace(/!\[.*?\]\(.*?\)/g, '') // remove markdown images
            .replace(/\[.*?\]\(.*?\)/g, '') // remove markdown links
            .replace(/<[^>]*>/g, '') // remove HTML tags
            .replace(/[\r\n\t]+/g, ' ') // collapse whitespaces
            .trim();
    }

    let allSessions = $state<SessionItem[]>([]);
    let refreshToken = 0;
    let eagerRecentSessionThumbnails = $derived(
        shouldEagerLoadRecentSessionThumbnails(
            isCapacitor,
            appSettings.preloadRecentSessionThumbnails,
        ),
    );

    function buildLocalSessionSnapshot(): SessionItem[] {
        const characters = charactersState.list ?? [];
        const sessions: SessionItem[] = [];
        for (let charIdx = 0; charIdx < characters.length; charIdx++) {
            const char = characters[charIdx];
            if (!char || char.trashTime) continue;
            for (let chatIdx = 0; chatIdx < (char.chats?.length ?? 0); chatIdx++) {
                const chat = char.chats[chatIdx];
                if (!chat) continue;
                    const lastMsg = chat.message?.[chat.message.length - 1];
                    const chatTime = chat.lastDate || lastMsg?.time || 0;
                    // Only the active chat inherits the character-level
                    // interaction time; other chats keep their own timestamps.
                    const timestamp =
                        chatIdx === (char.chatPage ?? 0)
                            ? Math.max(chatTime, char.lastInteraction ?? 0)
                            : chatTime;
                const folderName = chat.folderId
                    ? char.chatFolders?.find((folder) => folder.id === chat.folderId)?.name
                    : undefined;
                sessions.push({
                    charIndex: charIdx,
                    chatIndex: chatIdx,
                    chatId: chat.id,
                    characterName: char.name ?? 'Unknown',
                    characterImage: char.image,
                    characterId: char.chaId,
                    isGroup: char.type === 'group',
                    chatName: chat.name || `${language.Chat} ${chatIdx + 1}`,
                    folderName,
                    lastMessageSnippet: cleanSnippet(lastMsg?.data ?? ''),
                    timestamp,
                    agoText: makeAgoText(timestamp),
                });
            }
        }
        return sessions.sort((a, b) => b.timestamp - a.timestamp).slice(0, 50);
    }

    async function refreshSessions() {
        const token = ++refreshToken;
        const storage = getSqlRuntime().storage;
        if (!storage?.chat.listRecent) {
            allSessions = buildLocalSessionSnapshot();
            return;
        }
        // Let the backend pin only the chat that was actually opened so it
        // survives LIMIT. The UI then overlays newer in-memory activity while
        // the lightweight character touch is still waiting to be persisted.
        // RecentSessionsList is normally remounted only after Home has already
        // cleared selectedCharID. Recover the last active chat from the
        // in-memory interaction timestamps so the delayed touch commit cannot
        // leave the just-opened session outside the bounded SQL result.
        const activeTarget = resolveRecentChatActiveTarget(
            charactersState.list ?? [],
            getSelectedCharacterId(),
        );
        const activeChatId = activeTarget?.chatId;
        try {
            const rows = await storage.chat.listRecent(50, activeChatId);
            if (token !== refreshToken) return;
            const indexById = new Map(
                (charactersState.list ?? []).map((character, index) => [character.chaId, index]),
            );
            allSessions = rows.flatMap((row) => {
                const charIndex = indexById.get(row.characterId);
                const char = charIndex !== undefined ? charactersState.list[charIndex] : undefined;
                const folderName = row.folderId
                    ? char?.chatFolders?.find((folder) => folder.id === row.folderId)?.name
                    : undefined;
                const localChat = char?.chats?.find((chat) => chat.id === row.chatId);
                const localLastMessage = localChat?.messagesLoaded === false
                    ? undefined
                    : localChat?.message?.at(-1);
                const ownTimestamp = Math.max(
                    row.lastDate ?? 0,
                    localChat?.lastDate ?? 0,
                    localLastMessage?.time ?? 0,
                );
                const timestamp = row.chatId === activeChatId
                    ? Math.max(ownTimestamp, activeTarget?.timestamp ?? 0)
                    : ownTimestamp;
                const lastMessageSnippet = cleanSnippet(
                    typeof localLastMessage?.data === 'string'
                        ? localLastMessage.data
                        : (row.lastMessage ?? ''),
                );
                return [{
                    charIndex: charIndex ?? -1,
                    chatIndex: row.chatPosition,
                    chatId: row.chatId,
                    characterName: row.characterName || char?.name || 'Unknown',
                    characterImage: row.characterImage ?? char?.image,
                    characterId: row.characterId,
                    isGroup: row.characterType === 'group',
                    chatName: row.chatName || `${language.Chat} ${row.chatPosition + 1}`,
                    folderName,
                    lastMessageSnippet,
                    timestamp,
                    agoText: makeAgoText(timestamp),
                } satisfies SessionItem];
            });
            allSessions.sort((a, b) => b.timestamp - a.timestamp);
        } catch (error) {
            console.warn('[RecentSessions] SQL feed failed; using loaded chats', error);
            if (token === refreshToken) allSessions = buildLocalSessionSnapshot();
        }
    }

    onMount(() => {
        // Sidebar stays mounted while hidden on the dynamic/mobile layout. Fill
        // the feed before the drawer animation so opening it is paint-only.
        void refreshSessions();
    });

    $effect(() => {
        // Re-read when the sidebar opens (after the drawer animation) and when
        // the selected character/chat changes (ReloadGUIPointer fires on both
        // changeChar and changeChatTo), so a session that was just opened
        // moves to the top even while the sidebar stays open.
        void $selectedCharID;
        void $ReloadGUIPointer;
        if (!$sideBarStore) return;
        const delayMs = Math.max(0, Number(appSettings.animationSpeed ?? 0.2) * 1000 + 32);
        const timer = window.setTimeout(() => void refreshSessions(), delayMs);
        return () => window.clearTimeout(timer);
    });

    let filteredSessions = $derived.by(() => {
        const query = searchInput.trim().toLowerCase();
        if (!query) return allSessions;

        return allSessions.filter((session) => {
            return (
                session.characterName.toLowerCase().includes(query) ||
                session.chatName.toLowerCase().includes(query) ||
                session.lastMessageSnippet.toLowerCase().includes(query) ||
                (session.folderName &&
                    session.folderName.toLowerCase().includes(query))
            );
        });
    });

    $effect(() => {
        // Keep hidden Android sidebar avatars lazy by default. The b6803 eager
        // path can be re-enabled explicitly from Advanced Settings.
        if (!eagerRecentSessionThumbnails) return;

        // Batch-fetch every thumbnail up front (the loader coalesces requests
        // into one 10ms window) so scrolling paints cached blobs instead of
        // triggering per-row network loads mid-scroll on supported backends.
        const locations = allSessions
            .map((session) => session.characterImage ?? '')
            .filter((loc) => loc && !/^(https?:|data:|blob:|\/)/i.test(loc));
        if (locations.length === 0) return;

        preloadThumbnails(locations);
        // Warm the blob -> decoded-bitmap path off the scroll frames: once the
        // batch resolves, decode every thumbnail while the browser is idle so
        // rows paint already-decoded images instead of decoding mid-scroll.
        const decodeAll = () => {
            void preloadThumbnailsDecoded(locations);
        };
        const idle = (globalThis as any).requestIdleCallback;
        if (typeof idle === 'function') {
            idle(() => decodeAll(), { timeout: 2500 });
        } else {
            setTimeout(decodeAll, 400);
        }
    });

    async function selectSession(item: SessionItem) {
        const { changeChar } = await import('../../ts/characters');
        let index = item.charIndex;
        if (
            index < 0 ||
            index >= charactersState.list.length ||
            charactersState.list[index]?.chaId !== item.characterId
        ) {
            // The SQL feed is not bound to character-store indices; re-resolve
            // the character by its stable id before navigating.
            index = (charactersState.list ?? []).findIndex(
                (character) => character.chaId === item.characterId,
            );
        }
        if (index < 0 || !charactersState.list[index]) return;

        await changeChar(index, {
            reseter,
            chatId: item.chatId,
        });
    }
</script>

<div class="rs-recent-sessions flex flex-col w-full h-full min-h-0 select-none">
    <!-- Header -->
    <div class="flex items-center justify-between mb-3 px-1 shrink-0">
        <div class="flex items-center gap-2">
            <ClockIcon size={18} class="text-textcolor2" />
            <h2 class="text-base font-bold text-textcolor m-0">
                {language.recentSessions ?? 'Recent Sessions'}
            </h2>
        </div>
        {#if allSessions.length > 0}
            <span
                class="text-xs px-2 py-0.5 rounded-full bg-textcolor/10 text-textcolor2 font-mono"
            >
                {allSessions.length}
            </span>
        {/if}
    </div>

    <!-- Search Input -->
    {#if allSessions.length > 3}
        <div class="relative mb-3 shrink-0">
            <SearchIcon
                size={16}
                class="absolute left-2.5 top-1/2 -translate-y-1/2 text-textcolor2 pointer-events-none"
            />
            <input
                type="text"
                bind:value={searchInput}
                placeholder={language.searchSessions ?? 'Search sessions...'}
                class="rs-recent-session-search w-full bg-bgcolor border border-darkborderc rounded-lg pl-8 pr-8 py-1.5 text-xs text-textcolor placeholder-textcolor2/60 focus:outline-none focus:border-selected transition-colors"
            />
            {#if searchInput}
                <button
                    class="absolute right-2 top-1/2 -translate-y-1/2 text-textcolor2 hover:text-textcolor p-0.5 rounded cursor-pointer"
                    onclick={() => (searchInput = '')}
                >
                    <XIcon size={14} />
                </button>
            {/if}
        </div>
    {/if}

    <!-- Session List -->
    <div
        class="flex flex-col gap-1.5 overflow-y-auto grow min-h-0 pr-1 rs-custom-scroll"
    >
        {#if allSessions.length === 0}
            <!-- Empty state when no chats exist at all -->
            <div
                class="flex flex-col items-center justify-center text-center p-6 my-auto text-textcolor2"
            >
                <div
                    class="w-12 h-12 rounded-full bg-textcolor/5 flex items-center justify-center mb-3"
                >
                    <MessageSquareIcon size={24} class="text-textcolor2" />
                </div>
                <h3 class="text-sm font-semibold text-textcolor mb-1">
                    Welcome to RisuAI!
                </h3>
                <p class="text-xs text-textcolor2 max-w-xs">
                    {language.noRecentSessions ?? 'Select a bot to start chatting'}
                </p>
            </div>
        {:else if filteredSessions.length === 0}
            <!-- Empty state when search has no matches -->
            <div
                class="flex flex-col items-center justify-center text-center p-6 my-auto text-textcolor2"
            >
                <SearchIcon size={24} class="text-textcolor2/60 mb-2" />
                <p class="text-xs text-textcolor2">
                    {language.noMatchingSessions ?? 'No sessions found matching your search'}
                </p>
            </div>
        {:else}
            {#each filteredSessions as session (`${session.characterId ?? session.charIndex}-${session.chatId ?? session.chatIndex}`)}
                <button
                    type="button"
                    class="rs-recent-session-card flex items-center gap-2.5 p-2 rounded-lg text-left transition-colors bg-bgcolor/40 hover:bg-bgcolor border border-darkborderc/40 hover:border-selected/60 group w-full cursor-pointer overflow-hidden relative shrink-0"
                    onclick={() => void selectSession(session)}
                >
                    <!-- Avatar with Group Badge -->
                    <div class="relative shrink-0">
                        <SidebarAvatar
                            src={session.characterImage
                                ? () => recentThumbnail(session.characterImage!)
                                : '/none.webp'}
                            size="40"
                            rounded={appSettings.roundIcons}
                            name={session.characterName}
                            chaId={session.characterId}
                            eager={eagerRecentSessionThumbnails}
                        />
                        {#if session.isGroup}
                            <div
                                class="rs-recent-group-badge absolute -bottom-1 -right-1 bg-selected text-white rounded-full p-0.5 shadow"
                                title="Group Chat"
                            >
                                <UsersIcon size={10} />
                            </div>
                        {/if}
                    </div>

                    <!-- Content -->
                    <div class="flex flex-col grow min-w-0">
                        <!-- Top Line: Character Name & Ago Text -->
                        <div class="flex items-center justify-between gap-1 w-full">
                            <span
                                class="rs-recent-session-title font-semibold text-xs text-textcolor truncate group-hover:text-selected transition-colors"
                            >
                                {session.characterName}
                            </span>
                            {#if session.agoText}
                                <span
                                    class="text-[10px] text-textcolor2/70 shrink-0 font-mono"
                                >
                                    {session.agoText}
                                </span>
                            {/if}
                        </div>

                        <!-- Mid Line: Chat Name / Folder -->
                        <div
                            class="flex items-center gap-1 text-[11px] text-textcolor2 truncate mt-0.5"
                        >
                            <MessageCircleIcon
                                size={11}
                                class="shrink-0 text-textcolor2/60"
                            />
                            {#if session.folderName}
                                <span
                                    class="inline-flex items-center gap-0.5 text-[10px] px-1 py-0.2 rounded bg-textcolor/5 text-textcolor2 shrink-0 max-w-[80px] truncate"
                                >
                                    <FolderIcon size={9} />
                                    {session.folderName}
                                </span>
                            {/if}
                            <span class="truncate font-medium text-textcolor2">
                                {session.chatName}
                            </span>
                        </div>

                        <!-- Bottom Line: Last Message Snippet (if available) -->
                        {#if session.lastMessageSnippet}
                            <p
                                class="text-[10px] text-textcolor2/60 truncate mt-0.5 m-0 font-normal"
                            >
                                {session.lastMessageSnippet}
                            </p>
                        {/if}
                    </div>
                </button>
            {/each}
        {/if}
    </div>
</div>
