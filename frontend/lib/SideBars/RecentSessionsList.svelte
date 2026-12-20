<script lang="ts">
    import { onMount } from 'svelte';
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { language } from 'src/lang';
    import { getCharImage } from 'src/ts/character/image';
    import { getPreparedNativeThumbnailSrc, preloadThumbnails, preloadThumbnailsDecoded } from 'src/ts/core/globalApi.svelte';
    import { isCapacitor } from 'src/ts/core/platform';
    import { shouldEagerLoadRecentSessionThumbnails } from 'src/ts/gui/recentSessionThumbnails';
    import { resolveRecentChatActiveTarget } from 'src/ts/chat/recentChatActivity';
    import { getSafeNavigatorLanguages } from 'src/ts/util/locale';
    import { sideBarStore, selectedCharID } from 'src/ts/core/stores.svelte';
    import { displayController } from 'src/ts/chatRender';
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

    async function recentThumbnail(loc: string): Promise<string> {
        return getPreparedNativeThumbnailSrc(loc)
            ?? (await getCharImage(loc, 'plain', { thumbnail: true }))
            ?? '/none.webp';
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
    const settingsKeys = [
        "preloadRecentSessionThumbnails",
        "animationSpeed",
        "roundIcons",
    ] as const;
    const settingsDefaults = {
        preloadRecentSessionThumbnails: false,
        animationSpeed: 0.2,
        roundIcons: false,
    };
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
    let eagerRecentSessionThumbnails = $derived(
        shouldEagerLoadRecentSessionThumbnails(
            isCapacitor,
            settings.preloadRecentSessionThumbnails,
        ),
    );

    async function refreshSessions() {
        const token = ++refreshToken;
        const activeChaId = activeSelection.chaId;
        const activeChatIdSelection = activeSelection.chatId;
        try {
            const storage = await getSqlStorage();
            const total = await storage.character.count();
            const items = total > 0
                ? await storage.character.list({ offset: 0, limit: total })
                : [];
            const activeCharacterIndex = activeChaId
                ? items.findIndex((item) => item.chaId === activeChaId)
                : -1;
            const activeChats = activeChaId
                ? await storage.chat.list(activeChaId)
                : [];
            const activeChatIndex = activeChatIdSelection
                ? activeChats.findIndex((chat) => chat.id === activeChatIdSelection)
                : -1;
            // Let the backend pin only the chat that was actually opened so it
            // survives LIMIT. The UI then overlays newer in-memory activity while
            // the lightweight character touch is still waiting to be persisted.
            const activeTarget = resolveRecentChatActiveTarget(
                items.map((item, index) => ({
                    chaId: item.chaId,
                    trashTime: item.trashTime ?? undefined,
                    lastInteraction: item.lastInteraction ?? undefined,
                    chatPage: index === activeCharacterIndex ? activeChatIndex : -1,
                    chats: index === activeCharacterIndex ? activeChats : [],
                })),
                activeCharacterIndex,
            );
            const pinnedChatId = activeTarget?.chatId;
            const rows = await storage.chat.listRecent(50, pinnedChatId);
            const folderChaIds = Array.from(
                new Set(
                    rows
                        .filter((row) => Boolean(row.folderId))
                        .map((row) => row.characterId),
                ),
            );
            const folderNamesByChar = new Map<string, Map<string, string>>();
            if (folderChaIds.length > 0) {
                const folderLists = await Promise.all(
                    folderChaIds.map(async (chaId) => {
                        try {
                            return [chaId, await storage.chat.folder.list(chaId)] as const;
                        } catch {
                            return [chaId, []] as const;
                        }
                    }),
                );
                for (const [chaId, folders] of folderLists) {
                    const byId = new Map<string, string>();
                    for (const folder of folders) {
                        if (folder.name) byId.set(folder.id, folder.name);
                    }
                    folderNamesByChar.set(chaId, byId);
                }
            }
            let activeLastMessage: { data?: unknown; time?: number } | undefined;
            if (activeChatIdSelection) {
                const page = await storage.message.page(activeChatIdSelection, undefined, 1);
                activeLastMessage = page.messages.at(-1);
            }
            if (token !== refreshToken) return;
            const indexById = new Map(
                items.map((character, index) => [character.chaId, index]),
            );
            allSessions = rows.flatMap((row) => {
                const charIndex = indexById.get(row.characterId);
                const listItem = charIndex !== undefined
                    ? items[charIndex]
                    : undefined;
                const isActiveCharacter = row.characterId === activeChaId;
                const localChat = isActiveCharacter
                    ? activeChats.find((chat) => chat.id === row.chatId)
                    : undefined;
                const isRowActiveChat = row.chatId === activeChatIdSelection;
                const localLastMessage = isRowActiveChat ? activeLastMessage : undefined;
                const ownTimestamp = Math.max(
                    row.lastDate ?? 0,
                    localChat?.lastDate ?? 0,
                    localLastMessage?.time ?? 0,
                );
                const timestamp = row.chatId === pinnedChatId
                    ? Math.max(ownTimestamp, activeTarget?.timestamp ?? 0)
                    : ownTimestamp;
                const lastMessageSnippet = cleanSnippet(
                    typeof localLastMessage?.data === 'string'
                        ? localLastMessage.data
                        : (row.lastMessage ?? ''),
                );
                const folderName = row.folderId
                    ? folderNamesByChar.get(row.characterId)?.get(row.folderId)
                    : undefined;
                return [{
                    charIndex: charIndex ?? -1,
                    chatIndex: row.chatPosition,
                    chatId: row.chatId,
                    characterName: row.characterName || listItem?.name || 'Unknown',
                    characterImage: row.characterImage ?? listItem?.image ?? undefined,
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
            console.warn('[RecentSessions] SQL feed failed; keeping the previous feed', error);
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
        void displayController.revision;
        if (!$sideBarStore) return;
        const delayMs = Math.max(0, Number(settings.animationSpeed ?? 0.2) * 1000 + 32);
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
        const { changeChar } = await import('../../ts/character/operations');
        const sql = await getSqlStorage();
        const total = await sql.character.count();
        const items = total > 0
            ? await sql.character.list({ offset: 0, limit: total })
            : [];
        let index = item.charIndex;
        if (
            index < 0 ||
            index >= items.length ||
            items[index]?.chaId !== item.characterId
        ) {
            // The SQL feed is not bound to character-list indices; re-resolve
            // the character by its stable id before navigating.
            index = items.findIndex(
                (character) => character.chaId === item.characterId,
            );
        }
        if (index < 0) return;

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
                            rounded={settings.roundIcons}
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
