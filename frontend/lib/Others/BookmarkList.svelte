<script lang="ts">
    import { onMount } from "svelte";
    import { SvelteMap, SvelteSet } from "svelte/reactivity";
    import { XIcon, TrashIcon, PencilIcon, BookOpenCheckIcon, BookLockIcon, ArrowRightIcon, ArrowUpDownIcon } from "@lucide/svelte";
    import Chat from "../ChatScreens/Chat.svelte";
    import { getCharImage } from "src/ts/character/image";
    import { getUserName, getUserIcon } from "src/ts/util/util";
    import { findCharacterbyId } from "src/ts/character/lookup";
    import { bookmarkListOpen, ScrollToMessageStore } from "src/ts/core/stores.svelte";
    import { createCharacterParseFields } from "src/ts/character/convert";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
    import { CHARACTER_KEYS } from "@risuai/protocol/domain/character.ts";
    import type { character } from "@risuai/protocol/domain/legacy/character.ts";
    import type { Message } from "@risuai/protocol/domain/database.ts";
    import * as m from "src/paraglide/messages";
    import { alertInput } from "src/ts/gui/alert";

    const close = () => $bookmarkListOpen = false;

    type BookmarkMessage = Message & {
        chatId: string;
        originalIndex: number;
        saying: string;
    };

    type BookmarkedMessage = BookmarkMessage & {
        bookmarkName?: string;
        speaker: character | null;
    };

    const [firstCharacterKey, ...restCharacterKeys] = CHARACTER_KEYS;
    const characterQuery = createSqlQuery({
        domains: ["character"],
        query: async (): Promise<CharacterFields | null> => {
            const chaId = activeSelection.chaId;
            if (!chaId) return null;
            const sql = await getSqlStorage();
            try {
                const fields = await sql.character.read(
                    chaId,
                    firstCharacterKey,
                    ...restCharacterKeys,
                );
                return { ...fields, chaId: fields.chaId };
            } catch {
                return null;
            }
        },
    });
    let chara = $derived(characterQuery.data ?? null);
    const simpleChar = $derived(createCharacterParseFields(chara));

    let userName = $state("");
    $effect(() => {
        let cancelled = false;
        void getUserName().then((name) => {
            if (!cancelled) userName = name;
        });
        return () => {
            cancelled = true;
        };
    });

    function getBookmarkImage(loc?: string | null) {
        if (!loc) return "";
        return getCharImage(loc, 'css', { thumbnail: true }).then((image) => image ?? "");
    }

    async function getUserBookmarkImage() {
        return getBookmarkImage(await getUserIcon());
    }

    const chatQuery = createSqlQuery({
        domains: ["chat"],
        query: async () => {
            const chatId = activeSelection.chatId;
            if (!chatId) return null;
            const sql = await getSqlStorage();
            return sql.chat.read(chatId, "bookmarks");
        },
    });
    let bookmarkData = $derived(chatQuery.data ?? null);

    const messagesQuery = createSqlQuery({
        domains: ["message", "chat"],
        query: async () => {
            const chatId = activeSelection.chatId;
            if (!chatId) return [];
            const sql = await getSqlStorage();
            return sql.message.list(chatId);
        },
    });
    let activeMessages = $derived(messagesQuery.data ?? []);

    const messageMap = $derived.by(() => {
        const map = new SvelteMap<string, BookmarkMessage>();
        if (!chara) return map;

        activeMessages.forEach((message, index) => {
            if (!message.chatId) return;
            map.set(message.chatId, {
                ...message,
                chatId: message.chatId,
                originalIndex: index,
                saying: message.saying ?? '',
            });
        });

        return map;
    });

    let speakerMap = $state<Record<string, character | undefined>>({});
    $effect(() => {
        const ids = new SvelteSet<string>();
        for (const entry of bookmarkData?.bookmarks ?? []) {
            const message = messageMap.get(entry.messageId);
            if (message?.saying) ids.add(message.saying);
        }
        if (ids.size === 0) return;
        const status = { cancelled: false };
        void (async () => {
            const next: Record<string, character | undefined> = {};
            for (const id of ids) {
                next[id] = await findCharacterbyId(id);
            }
            if (!status.cancelled) speakerMap = next;
        })();
        return () => {
            status.cancelled = true;
        };
    });

    let sortByMessageOrder = $state(true);

    const bookmarkedMessages = $derived.by(() => {
        const messages: BookmarkedMessage[] = [];
        if (!chara) return messages;

        const entries = bookmarkData?.bookmarks ?? [];
        for (const entry of entries) {
            const message = messageMap.get(entry.messageId);
            if (!message) continue;
            const speaker = message.saying ? (speakerMap[message.saying] ?? null) : null;
            messages.push({ ...message, bookmarkName: entry.name, speaker });
        }
        if (sortByMessageOrder) {
            messages.sort((a, b) => a.originalIndex - b.originalIndex);
        }
        return messages;
    });

    /**
     * Strips HTML tags from message text to build a readable fallback bookmark title.
     * 메시지 텍스트에서 HTML 태그를 제거하여 읽기 쉬운 기본 북마크 제목을 만듭니다.
     *
     * @param raw - Raw message content. 원본 메시지 내용.
     * @returns Plain-text preview string. 평문 미리보기 문자열.
     */
    function stripPreviewText(raw: string): string {
        return raw.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    }

    let expandedBookmarks = $state<Set<string>>(new Set());
    let expandAll = $state(false);

    onMount(() => {
        const handleKeydown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                close();
            }
        };
        window.addEventListener('keydown', handleKeydown);
        return () => {
            window.removeEventListener('keydown', handleKeydown);
        };
    });

    function toggleExpand(chatId: string) {
        if (expandAll) {
            expandAll = false;
            const allIds = bookmarkedMessages.map(m => m.chatId);
            const newSet = new SvelteSet(allIds);
            newSet.delete(chatId);
            expandedBookmarks = newSet;
        } else {
            const newSet = new SvelteSet(expandedBookmarks);
            if (newSet.has(chatId)) {
                newSet.delete(chatId);
            } else {
                newSet.add(chatId);
            }
            expandedBookmarks = newSet;
        }
    }

    function toggleExpandAll() {
        expandAll = !expandAll;
        if (expandAll) {
            expandedBookmarks.clear();
        }
    }

    async function editName(chatId: string) {
        const bookmarks = bookmarkData?.bookmarks ?? [];
        const index = bookmarks.findIndex(v => v.messageId === chatId);
        if (index < 0) return;
        const bookmark = bookmarks[index];

        const newName = await alertInput(m.bookmarkAskNameOrCancel(), [], bookmark.name || '');
        if (newName && newName.trim() !== '') {
            const next = [...bookmarks];
            next[index] = { ...bookmark, name: newName };
            const chatId = activeSelection.chatId;
            if (chatId) {
                void (async () => {
                    const sql = await getSqlStorage();
                    await sql.chat.update(chatId, { bookmarks: next });
                })();
            }
        }
    }

    function removeBookmark(chatId: string) {
        const bookmarks = bookmarkData?.bookmarks;
        if (!bookmarks) return;

        const next = bookmarks.filter(v => v.messageId !== chatId);
        if (next.length !== bookmarks.length) {
            const activeChatId = activeSelection.chatId;
            if (activeChatId) {
                void (async () => {
                    const sql = await getSqlStorage();
                    await sql.chat.update(activeChatId, { bookmarks: next });
                })();
            }
        }
    }

    function goToChat(index: number) {
        ScrollToMessageStore.value = index;
        close();
    }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
    class="fixed top-0 left-0 w-full h-full z-[920] bg-black/50 flex justify-center items-center"
    onclick={(event) => {
        if (event.target === event.currentTarget) {
            close();
        }
    }}
    onkeydown={(event) => {
        if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
            close();
        }
    }}
>
    <div class="bg-darkbg p-3 rounded-md flex flex-col max-w-4xl w-full max-h-[90%] overflow-y-auto">
        <div class="flex items-center text-textcolor mb-4">
            <h2 class="text-xl font-bold">{m.bookmarks()}</h2>
            <div class="ml-auto flex items-center gap-2">
                <button
                    class="text-textcolor2 hover:text-green-500 flex items-center gap-1 text-xs px-2 py-1 rounded border border-darkborderc"
                    onclick={() => { sortByMessageOrder = !sortByMessageOrder; }}
                    title={sortByMessageOrder ? m.sortByMessageOrder() : m.sortByAddedOrder()}
                >
                    <ArrowUpDownIcon size={14} />
                    <span>{sortByMessageOrder ? m.sortByMessageOrder() : m.sortByAddedOrder()}</span>
                </button>
                <button 
                    class="text-textcolor2 hover:text-green-500" 
                    onclick={toggleExpandAll}
                    title={expandAll ? m.collapseAll() : m.expandAll()}
                >
                    {#if expandAll}
                        <BookLockIcon size={20} />
                    {:else}
                        <BookOpenCheckIcon size={20} />
                    {/if}   
                </button>
                <button class="text-textcolor2 hover:text-green-500" onclick={close}>
                    <XIcon size={24}/>
                </button>
            </div>
        </div>
        
        {#if bookmarkedMessages.length === 0}
            <p class="text-textcolor2">{m.noBookmarks()}</p>
        {:else}
            <div class="flex flex-col gap-2">
                {#each bookmarkedMessages as msg (msg.chatId)}
                    <div class="border border-darkborderc rounded-lg">
                        <div 
                            class="flex items-center p-3 cursor-pointer hover:bg-selected transition-colors"
                            onclick={() => toggleExpand(msg.chatId)}
                            onkeydown={(e) => { if (e.key === 'Enter') toggleExpand(msg.chatId); }}
                            role="button"
                            tabindex="0"
                        >
                            <span class="grow text-left line-clamp-2 text-sm">
                                <span class="text-textcolor2 mr-1.5 font-mono text-xs">#{msg.originalIndex + 1}</span>
                                {msg.bookmarkName || stripPreviewText(msg.data)}
                            </span>
                            <div class="shrink-0 flex items-center gap-2 ml-2">
                                <button class="text-textcolor2 hover:text-blue-500" title={m.goToChat()} onclick={(e) => { e.stopPropagation(); goToChat(msg.originalIndex); }}>
                                    <ArrowRightIcon size={20} />
                                </button>
                                <button class="text-textcolor2 hover:text-green-500" onclick={(e) => { e.stopPropagation(); void editName(msg.chatId); }}>
                                    <PencilIcon size={16} />
                                </button>
                                <button class="text-textcolor2 hover:text-red-500" onclick={(e) => { e.stopPropagation(); removeBookmark(msg.chatId); }}>
                                    <TrashIcon size={16} />
                                </button>
                            </div>
                        </div>

                        {#if expandAll || expandedBookmarks.has(msg.chatId)}
                            <div class="p-1 border-t border-darkborderc">
                                {#if chara && String(chara.type) === 'group'}
                                    <Chat
                                        idx={msg.originalIndex}
                                        message={msg.data}
                                        name={msg.speaker?.name}
                                        img={getBookmarkImage(msg.speaker?.image)}
                                        role={msg.role}
                                        messageGenerationInfo={msg.generationInfo}
                                        rerollIcon={false}
                                        largePortrait={msg.speaker?.largePortrait}
                                        character={msg.saying}
                                        isLastMemory={false}
                                    />
                                {:else}
                                    <Chat
                                        idx={msg.originalIndex}
                                        message={msg.data}
                                        name={msg.role === 'user' ? userName : chara?.name}
                                        img={msg.role === 'user' ? getUserBookmarkImage() : getBookmarkImage(chara?.image)}
                                        role={msg.role}
                                        messageGenerationInfo={msg.generationInfo}
                                        rerollIcon={false}
                                        largePortrait={chara?.largePortrait}
                                        character={simpleChar}
                                        isLastMemory={false}
                                    />
                                {/if}
                            </div>
                        {/if}
                    </div>
                {/each}
            </div>
        {/if}
    </div>
</div>