<script lang="ts">
    import { onMount, onDestroy } from "svelte";
    import { XIcon, TrashIcon, PencilIcon, BookOpenCheckIcon, BookLockIcon, ArrowRightIcon } from "@lucide/svelte";
    import Chat from "../ChatScreens/Chat.svelte";
    import { getCharImage } from "src/ts/character/image";
    import { getUserName, getUserIcon } from "src/ts/util/util";
    import { findCharacterbyId } from "src/ts/character/lookup";
    import { bookmarkListOpen, ScrollToMessageStore } from "src/ts/core/stores.svelte";
    import { createSimpleCharacter } from "src/ts/character/convert";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
    import { CHARACTER_KEYS } from "@risuai/protocol/domain/character.ts";
    import type { character } from "@risuai/protocol/domain/legacy/character.ts";
    import { language } from "src/lang";
    import { alertInput } from "src/ts/gui/alert";

    const close = () => $bookmarkListOpen = false;

    const characterQuery = createSqlQuery({
        domains: ["character"],
        query: async (): Promise<CharacterFields | null> => {
            const chaId = activeSelection.chaId;
            if (!chaId) return null;
            const sql = await getSqlStorage();
            try {
                const fields = await sql.character.read(
                    chaId,
                    ...(CHARACTER_KEYS as [keyof CharacterFields, ...(keyof CharacterFields)[]]),
                );
                return { ...fields, chaId: fields.chaId ?? chaId };
            } catch {
                return null;
            }
        },
    });
    let chara = $derived(characterQuery.data ?? null);
    const simpleChar = $derived(createSimpleCharacter(chara));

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
        if (!chara) return new Map();

        const map = new Map();
        
        activeMessages.forEach((m, index) => {
            map.set(m.chatId, { ...m, originalIndex: index, saying: m.saying ?? '' });
        });

        return map;
    });

    let speakerMap = $state<Record<string, character>>({});
    $effect(() => {
        const ids = new Set<string>();
        for (const entry of bookmarkData?.bookmarks ?? []) {
            const message = messageMap.get(entry.messageId);
            if (message?.saying) ids.add(message.saying);
        }
        if (ids.size === 0) return;
        let cancelled = false;
        void (async () => {
            const next: Record<string, character> = {};
            for (const id of ids) {
                next[id] = await findCharacterbyId(id);
            }
            if (!cancelled) speakerMap = next;
        })();
        return () => {
            cancelled = true;
        };
    });

    const bookmarkedMessages = $derived.by(() => {
        if (!chara) return [];

        const entries = bookmarkData?.bookmarks ?? [];
        const map = messageMap; 

        const messages = entries
            .map(entry => {
                const message = map.get(entry.messageId); 
                if (!message) return null;

                const speaker = message.saying ? (speakerMap[message.saying] ?? null) : null;
                
                return { ...message, bookmarkName: entry.name, speaker };
            })
            .filter(Boolean);

        return messages;
    });

    let expandedBookmarks = $state(new Set<string>());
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
            const newSet = new Set(allIds);
            newSet.delete(chatId);
            expandedBookmarks = newSet;
        } else {
            const newSet = new Set(expandedBookmarks);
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

        const newName = await alertInput(language.bookmarkAskNameOrCancel, [], bookmark.name || '');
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
            <h2 class="text-xl font-bold">{language.bookmarks}</h2>
            <div class="ml-auto flex items-center gap-2">
                <button 
                    class="text-textcolor2 hover:text-green-500" 
                    onclick={toggleExpandAll}
                    title={expandAll ? language.collapseAll : language.expandAll}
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
            <p class="text-textcolor2">{language.noBookmarks}</p>
        {:else}
            <div class="flex flex-col gap-2">
                {#each bookmarkedMessages as msg (msg.chatId)}
                    <div class="border border-darkborderc rounded-lg">
                        <div 
                            class="flex items-center p-3 cursor-pointer hover:bg-selected transition-colors"
                            onclick={() => toggleExpand(msg.chatId)}
                            onkeydown={(e) => e.key === 'Enter' && toggleExpand(msg.chatId)}
                            role="button"
                            tabindex="0"
                        >
                            <span class="grow text-left truncate">{msg.bookmarkName || msg.data.substring(0, 30) + '...'}</span>
                            <div class="shrink-0 flex items-center gap-2 ml-2">
                                <button class="text-textcolor2 hover:text-blue-500" title={language.goToChat} onclick={(e) => { e.stopPropagation(); goToChat(msg.originalIndex); }}>
                                    <ArrowRightIcon size={20} />
                                </button>
                                <button class="text-textcolor2 hover:text-green-500" onclick={(e) => { e.stopPropagation(); editName(msg.chatId); }}>
                                    <PencilIcon size={16} />
                                </button>
                                <button class="text-textcolor2 hover:text-red-500" onclick={(e) => { e.stopPropagation(); removeBookmark(msg.chatId); }}>
                                    <TrashIcon size={16} />
                                </button>
                            </div>
                        </div>

                        {#if expandAll || expandedBookmarks.has(msg.chatId)}
                            <div class="p-1 border-t border-darkborderc">
                                {#if (chara as { type?: string } | null)?.type === 'group'}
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