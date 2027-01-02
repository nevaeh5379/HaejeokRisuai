<script lang="ts">
import type { loreBook } from "@risuai/protocol/domain/database.ts";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import LoreBookData from "./LoreBookData.svelte";
    import Sortable from 'sortablejs';
    import { onDestroy, onMount, tick } from "svelte";
    import { sleep, sortableOptions } from "src/ts/util/util";
    import { v4 } from "uuid";
    import { alertError } from "src/ts/gui/alert";
    import { SvelteSet } from "svelte/reactivity";
    import { reorderLoreBooks, revertSortableDomMove } from "./loreBookDrag";
    import { createDebouncedLoreSaver, shouldSkipLoreHydration } from "./loreBookPersistence";

    interface Props {
        globalMode?: boolean;
        submenu?: number;
        lorePlus?: boolean;
        externalLoreBooks?: loreBook[];
        showFolder?: string
    }

    let { globalMode = false, submenu = 0, lorePlus = false, externalLoreBooks = $bindable<loreBook[] | undefined>(undefined), showFolder = '' }: Props = $props();
    let stb: Sortable | null = null
    let ele = $state<HTMLDivElement | undefined>(undefined)
    let sorted = $state(0)
    let idgroup = 'a' + v4() //make should it starts with alphabetic character

    const settingsKeys = ["loreBook", "loreBookPage"] as const;
    const settingsDefaults: { loreBook: { name: string; data: loreBook[] }[]; loreBookPage: number } = {
        loreBook: [],
        loreBookPage: 0,
    };
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(settingsKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(settingsKeys);
        },
    });
    const settings = $derived({ ...settingsDefaults, ...(settingsQuery.data ?? {}) });

    const globalLoreQuery = createSqlQuery({
        domains: ["character"],
        query: async () => {
            const chaId = activeSelection.chaId;
            if (!chaId) return null;
            const sql = await getSqlStorage();
            const fields = await sql.character.read(chaId, "globalLore");
            return { chaId, entries: fields.globalLore };
        },
    });
    const localLoreQuery = createSqlQuery({
        domains: ["chat"],
        query: async () => {
            const chatId = activeSelection.chatId;
            if (!chatId) return null;
            const sql = await getSqlStorage();
            const fields = await sql.chat.read(chatId, "localLore");
            return { chatId, entries: fields.localLore };
        },
    });

    // Local editable lorebook arrays for the active character / active chat.
    let globalLore = $state<loreBook[]>([]);
    let localLore = $state<loreBook[]>([]);
    let globalBookLore = $state<loreBook[]>([]);

    let lastHydratedChaId: string | null = null;
    let lastGlobalLoreJson = "[]";
    let lastGlobalLoreData: loreBook[] | null = null;
    let globalLoreHydrated = $state(false);
    const globalLoreSaver = createDebouncedLoreSaver<string, loreBook[]>();

    /**
     * Persists edited character lorebook entries to SQL storage.
     * 편집된 캐릭터 로어북 항목을 SQL 저장소에 저장함.
     *
     * @param chaId - Target character ID. 대상 캐릭터 ID.
     * @param entries - Updated lorebook entries. 갱신된 로어북 항목 목록.
     */
    async function persistGlobalLore(chaId: string, entries: loreBook[]): Promise<void> {
        const sql = await getSqlStorage();
        await sql.character.update(chaId, { globalLore: entries });
    }

    $effect(() => {
        const chaId = activeSelection.chaId;
        const queryResult = globalLoreQuery.data;
        if (chaId !== lastHydratedChaId) {
            globalLoreSaver.flush();
            lastHydratedChaId = chaId;
            lastGlobalLoreData = null;
            globalLoreSaver.resetEcho(null);
            globalLoreHydrated = false;
        }
        if (!chaId || !queryResult || queryResult.chaId !== chaId) {
            globalLore = [];
            lastGlobalLoreJson = "[]";
            lastGlobalLoreData = null;
            globalLoreHydrated = false;
            return;
        }
        const data = queryResult.entries;
        if (data === lastGlobalLoreData) return;
        const incoming = structuredClone($state.snapshot(data));
        const incomingJson = JSON.stringify(incoming);
        lastGlobalLoreData = data;
        if (
            globalLoreHydrated &&
            shouldSkipLoreHydration({
                incomingJson,
                currentJson: lastGlobalLoreJson,
                hasPendingSave: globalLoreSaver.hasPending(),
                isSaveEcho: globalLoreSaver.isEcho(incomingJson),
            })
        ) {
            return;
        }
        globalLore = incoming;
        lastGlobalLoreJson = incomingJson;
        globalLoreSaver.resetEcho(incomingJson);
        globalLoreHydrated = true;
    });
    $effect(() => {
        const chaId = activeSelection.chaId;
        const hydrated = globalLoreHydrated;
        const json = JSON.stringify(globalLore);
        if (!chaId || !hydrated) return;
        if (json === lastGlobalLoreJson) return;
        lastGlobalLoreJson = json;
        const snapshot = structuredClone($state.snapshot(globalLore));
        globalLoreSaver.schedule(chaId, snapshot, json, persistGlobalLore);
    });

    let lastHydratedChatId: string | null = null;
    let lastLocalLoreJson = "[]";
    let lastLocalLoreData: loreBook[] | null = null;
    let localLoreHydrated = $state(false);
    const localLoreSaver = createDebouncedLoreSaver<string, loreBook[]>();

    /**
     * Persists edited chat-local lorebook entries to SQL storage.
     * 편집된 채팅 로컬 로어북 항목을 SQL 저장소에 저장함.
     *
     * @param chatId - Target chat ID. 대상 채팅 ID.
     * @param entries - Updated lorebook entries. 갱신된 로어북 항목 목록.
     */
    async function persistLocalLore(chatId: string, entries: loreBook[]): Promise<void> {
        const sql = await getSqlStorage();
        await sql.chat.update(chatId, { localLore: entries });
    }

    $effect(() => {
        const chatId = activeSelection.chatId;
        const queryResult = localLoreQuery.data;
        if (chatId !== lastHydratedChatId) {
            localLoreSaver.flush();
            lastHydratedChatId = chatId;
            lastLocalLoreData = null;
            localLoreSaver.resetEcho(null);
            localLoreHydrated = false;
        }
        if (!chatId || !queryResult || queryResult.chatId !== chatId) {
            localLore = [];
            lastLocalLoreJson = "[]";
            lastLocalLoreData = null;
            localLoreHydrated = false;
            return;
        }
        const data = queryResult.entries;
        if (data === lastLocalLoreData) return;
        const incoming = structuredClone($state.snapshot(data));
        const incomingJson = JSON.stringify(incoming);
        lastLocalLoreData = data;
        if (
            localLoreHydrated &&
            shouldSkipLoreHydration({
                incomingJson,
                currentJson: lastLocalLoreJson,
                hasPendingSave: localLoreSaver.hasPending(),
                isSaveEcho: localLoreSaver.isEcho(incomingJson),
            })
        ) {
            return;
        }
        localLore = incoming;
        lastLocalLoreJson = incomingJson;
        localLoreSaver.resetEcho(incomingJson);
        localLoreHydrated = true;
    });
    $effect(() => {
        const chatId = activeSelection.chatId;
        const hydrated = localLoreHydrated;
        const json = JSON.stringify(localLore);
        if (!chatId || !hydrated) return;
        if (json === lastLocalLoreJson) return;
        lastLocalLoreJson = json;
        const snapshot = structuredClone($state.snapshot(localLore));
        localLoreSaver.schedule(chatId, snapshot, json, persistLocalLore);
    });

    let lastSettingBooksRef: typeof settings.loreBook | null = null;
    let lastSettingPage: number | null = null;
    let lastGlobalBookLoreJson = "[]";
    let globalBookLoreHydrated = $state(false);
    const globalBookLoreSaver = createDebouncedLoreSaver<
        { page: number; books: { name: string; data: loreBook[] }[] },
        loreBook[]
    >();

    /**
     * Persists edited global lorebook preset entries to SQL settings storage.
     * 편집된 전역 로어북 프리셋 항목을 SQL 설정 저장소에 저장함.
     *
     * @param target - Target page index and cloned lorebook preset array. 대상 페이지 인덱스와 복제된 로어북 프리셋 배열.
     * @param entries - Updated lorebook entries for the target page. 대상 페이지의 갱신된 로어북 항목 목록.
     */
    async function persistGlobalBookLore(
        target: { page: number; books: { name: string; data: loreBook[] }[] },
        entries: loreBook[],
    ): Promise<void> {
        if (!target.books[target.page]) return;
        target.books[target.page].data = entries;
        const sql = await getSqlStorage();
        await sql.setting.set("loreBook", target.books);
    }

    $effect(() => {
        const books = settings.loreBook;
        const page = settings.loreBookPage;
        if (page !== lastSettingPage && lastSettingPage !== null) {
            globalBookLoreSaver.flush();
            globalBookLoreSaver.resetEcho(null);
            globalBookLoreHydrated = false;
        }
        if (books === lastSettingBooksRef && page === lastSettingPage) return;
        lastSettingBooksRef = books;
        lastSettingPage = page;
        const data = books[page]?.data ?? [];
        const incoming = structuredClone($state.snapshot(data));
        const incomingJson = JSON.stringify(incoming);
        if (
            globalBookLoreHydrated &&
            shouldSkipLoreHydration({
                incomingJson,
                currentJson: lastGlobalBookLoreJson,
                hasPendingSave: globalBookLoreSaver.hasPending(),
                isSaveEcho: globalBookLoreSaver.isEcho(incomingJson),
            })
        ) {
            return;
        }
        globalBookLore = incoming;
        lastGlobalBookLoreJson = incomingJson;
        globalBookLoreSaver.resetEcho(incomingJson);
        globalBookLoreHydrated = true;
    });
    $effect(() => {
        const hydrated = globalBookLoreHydrated;
        const json = JSON.stringify(globalBookLore);
        if (!hydrated) return;
        if (json === lastGlobalBookLoreJson) return;
        lastGlobalBookLoreJson = json;
        const target = {
            page: settings.loreBookPage,
            books: structuredClone($state.snapshot(settings.loreBook)),
        };
        const snapshot = structuredClone($state.snapshot(globalBookLore));
        globalBookLoreSaver.schedule(target, snapshot, json, persistGlobalBookLore);
    });
    
    // DOM stabilization waiting function
    const waitForDOMReady = async () => {
        // 1. Wait for Svelte tick - component state update completion
        await tick();
        
        // 2. Wait for next frame - DOM rendering completion
        await new Promise(resolve => requestAnimationFrame(resolve));
        
        // 3. Element validity verification
        if (!ele || !ele.isConnected) {
            await new Promise(resolve => setTimeout(resolve, 50));
            if (!ele || !ele.isConnected) {
                throw new Error('Container element is not ready');
            }
        }
        
        // 4. Calculate expected number of child elements
        let expectedElements = 0;
        if (externalLoreBooks) {
            expectedElements = externalLoreBooks.filter(item => 
                (!showFolder && !item.folder) || (showFolder === item.folder)
            ).length;
        } else if (submenu === 1) {
            expectedElements = localLore.filter(item => 
                (!showFolder && !item.folder) || (showFolder === item.folder)
            ).length;
        } else if (globalMode) {
            expectedElements = globalBookLore.filter(item => 
                (!showFolder && !item.folder) || (showFolder === item.folder)
            ).length;
        } else {
            expectedElements = globalLore.filter(item => 
                (!showFolder && !item.folder) || (showFolder === item.folder)
            ).length;
        }
        
        // 5. Wait until all child elements are rendered (max 200ms)
        let attempts = 0;
        const maxAttempts = 20;
        while (ele.children.length < expectedElements && attempts < maxAttempts) {
            await new Promise(resolve => setTimeout(resolve, 10));
            attempts++;
        }
        
        // 6. Final stabilization wait (short time)
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    
    // SortableJS recreation function
    const recreateStb = async () => {
        try {
            stb?.destroy()
        } catch (error) {
            // Ignore destroy failure (may already be removed)
            void error
        }

        // Svelte reactivity trigger - force re-render {#key} block by changing sorted value
        sorted += 1

        // Wait for DOM stabilization (dynamic measurement)
        try {
            await waitForDOMReady();
        } catch (error) {
            console.warn('DOM stabilization failed:', error);
            // Fallback to short fixed wait
            await sleep(100);
        }
        
        // Reactivate drag function only when lorebook detail is not open
        // (drag should be disabled when detail is open)
        if (openedDetails === 0) {
            try {
                createStb(); // Create new SortableJS instance
            } catch (error) {
                console.error('Failed to recreate sortable:', error);
                // Retry
                await sleep(50);
                try {
                    createStb();
                } catch (retryError) {
                    console.error('Retry failed:', retryError);
                }
            }
        }
    }
    
    const getActiveLoreArray = (): loreBook[] => {
        if (externalLoreBooks) return externalLoreBooks;
        if (submenu === 1) return localLore;
        if (globalMode) return globalBookLore;
        return globalLore;
    };

    const applyLoreArray = (next: loreBook[]): void => {
        if (externalLoreBooks) {
            externalLoreBooks.splice(0, externalLoreBooks.length, ...next);
        } else if (submenu === 1) {
            localLore = next;
        } else if (globalMode) {
            globalBookLore = next;
        } else {
            globalLore = next;
        }
    };

    const finalizeDrag = async (evt: Sortable.SortableEvent): Promise<void> => {
        const oldIndex = evt.oldIndex;
        const newIndex = evt.newIndex;
        if (oldIndex === undefined || newIndex === undefined) {
            void alertError('Error: oldIndex or newIndex is undefined');
            await recreateStb();
            return;
        }
        if (oldIndex === newIndex && evt.from === evt.to) {
            await recreateStb();
            return;
        }
        revertSortableDomMove(evt, oldIndex);
        const next = reorderLoreBooks({
            currentArray: getActiveLoreArray(),
            oldIndex,
            newIndex,
            sourceFolder: evt.from.getAttribute('data-show-folder') || '',
            targetFolder: evt.to.getAttribute('data-show-folder') || '',
        });
        if (next === null) return;
        applyLoreArray(next);
        await recreateStb();
    };

    const createStb = () => {
        if (!ele) return;
        stb = Sortable.create(ele, {
            ...sortableOptions,
            group: 'lorebook',        // Enable cross-container drag
            swapThreshold: 0.9,      // More sensitive drag response
            preventOnFilter: false, // Allow click events on filtered elements
            animation: 150, // Animation
            chosenClass: "risu-chosen-item", // Class for the item being dragged
            ghostClass: "risu-ghost-item",  // Class for the drop placeholder

            onEnd: (evt) => {
                void finalizeDrag(evt);
            }
        })
    }


    onMount(createStb)

    let openedDetails = 0  // Count only lorebook details (for drag deactivation)
    const openedRefs = new SvelteSet<loreBook>() // Track both folders + lorebooks (for UI state)
    
    // Derived state to calculate number of open folders
    let openFolders = $derived.by(() => {
        let count = 0
        for (const ref of openedRefs) {
            if (ref.mode === 'folder') {
                count++
            }
        }
        return count
    })
    
    const onOpen = (isDetail: boolean = true, bookRef?: loreBook) => {
        if (isDetail) {
            // Disable drag only when lorebook detail opens
            openedDetails += 1
            if(stb){
                try {
                    stb.destroy()
                } catch (error) { void error }
            }
    }
        if (bookRef) {
            openedRefs.add(bookRef)
        }
    }
    const onClose = (isDetail: boolean = true, bookRef?: loreBook) => {
        if (isDetail) {
            // Consider reactivating drag only when lorebook detail closes
            openedDetails -= 1
            if(openedDetails === 0){
                createStb()
            }
        }
        if (bookRef) {
            openedRefs.delete(bookRef)
        }
    }

    onDestroy(() => {
        globalLoreSaver.flush();
        localLoreSaver.flush();
        globalBookLoreSaver.flush();
        if(stb){
            try {
                stb.destroy()
            } catch (error) { void error }
        }
    })
</script>

{#key sorted}
    <div class="rs-lorebook-list border-solid border-selected p-2 flex flex-col border-1 rounded-md"
         bind:this={ele} 
         data-show-folder={showFolder || ''}>
        {#if globalMode}
            <!--
                This was a place for global lorebooks, but it was removed :)
            -->
        {:else if externalLoreBooks}
            {@const visibleItems = externalLoreBooks.filter(book => (!showFolder && !book.folder) || (showFolder === book.folder))}
            {@const lastVisibleItem = visibleItems[visibleItems.length - 1]}
            {#if externalLoreBooks.length === 0}
                <span class="text-textcolor2">No Lorebook</span>
            {:else}
                {#each externalLoreBooks as book, i (i)}
                    {#if (!showFolder && !book.folder) || (showFolder === book.folder)}
                        <LoreBookData idgroup={idgroup} bind:value={externalLoreBooks[i]} idx={i} 
                        isOpen={openedRefs.has(book)}
                        openFolders={openFolders}
                        isLastInContainer={book === lastVisibleItem}
                        onRemove={() => {
                            if (openedRefs.has(book) && !book.folder) {
                                onClose(true, book)
                            }
                            else if(openedRefs.has(book) && book.folder){
                                onClose(false, book)
                            }
                            
                            let lore = externalLoreBooks ?? []
                            
                            // When deleting a folder, also delete all items that belong to that folder
                            if (book.mode === 'folder') {
                                // Close items belonging to the folder if they are open
                                lore.forEach(item => {
                                    if (item.folder === book.key && openedRefs.has(item)) {
                                        onClose(true, item)
                                    }
                                })
                                
                                // Filter out the folder and all items belonging to it
                                lore = lore.filter(item => 
                                    item !== book && item.folder !== book.key
                                )
                            } else {
                                // Delete regular item
                                lore.splice(i, 1)
                            }
                            
                            externalLoreBooks = lore
                        }} 
                        onOpen={(isDetail = true) => onOpen(isDetail, book)}
                        onClose={(isDetail = true) => onClose(isDetail, book)}
                        bind:externalLoreBooks={externalLoreBooks} />
                    {:else}
                        <!-- Hidden marker for filtered items (for SortableJS) -->
                        <div data-risu-idx={i} data-risu-idgroup={idgroup} style="display: none;"></div>
                    {/if}
                {/each}
            {/if}
        {:else if submenu === 0}
            {@const visibleItems = globalLore.filter(book => (!showFolder && !book.folder) || (showFolder === book.folder))}
            {@const lastVisibleItem = visibleItems[visibleItems.length - 1]}
            {#if globalLore.length === 0}
                <span class="text-textcolor2">No Lorebook</span>
            {:else}
                {#each globalLore as book, i (i)}
                    {#if (!showFolder && !book.folder) || (showFolder === book.folder)}
                        <LoreBookData idgroup={idgroup} bind:value={globalLore[i]} idx={i} 
                        isOpen={openedRefs.has(book)}
                        openFolders={openFolders}
                        isLastInContainer={book === lastVisibleItem}
                        onRemove={() => {
                            if (openedRefs.has(book) && !book.folder) {
                                onClose(true, book)
                            }
                            else if(openedRefs.has(book) && book.folder){
                                onClose(false, book)
                            }
                            
                            let lore = [...globalLore]
                            
                            // When deleting a folder, also delete all items that belong to that folder
                            if (book.mode === 'folder') {
                                // Close items belonging to the folder if they are open
                                lore.forEach(item => {
                                    if (item.folder === book.key && openedRefs.has(item)) {
                                        onClose(true, item)
                                    }
                                })
                                
                                // Filter out the folder and all items belonging to it
                                lore = lore.filter(item => 
                                    item !== book && item.folder !== book.key
                                )
                            } else {
                                // Delete regular item
                                lore.splice(i, 1)
                            }
                            
                            globalLore = lore
                        }} 
                        onOpen={(isDetail = true) => onOpen(isDetail, book)}
                        onClose={(isDetail = true) => onClose(isDetail, book)}
                        lorePlus={lorePlus} bind:externalLoreBooks={globalLore}/>
                    {:else}
                        <!-- Hidden marker for filtered items (for SortableJS) -->
                        <div data-risu-idx={i} data-risu-idgroup={idgroup} style="display: none;"></div>
                    {/if}
                {/each}
            {/if}
        {:else if submenu === 1}
            {@const visibleItems = localLore.filter(book => (!showFolder && !book.folder) || (showFolder === book.folder))}
            {@const lastVisibleItem = visibleItems[visibleItems.length - 1]}
            {#if localLore.length === 0}
                <span class="text-textcolor2">No Lorebook</span>
            {:else}
                {#each localLore as book, i (i)}
                    {#if (!showFolder && !book.folder) || (showFolder === book.folder)}
                        <LoreBookData idgroup={idgroup} bind:value={localLore[i]} idx={i} 
                        isOpen={openedRefs.has(book)}
                        openFolders={openFolders}
                        isLastInContainer={book === lastVisibleItem}
                        onRemove={() => {
                            if (openedRefs.has(book) && !book.folder) {
                                onClose(true, book)
                            }
                            else if(openedRefs.has(book) && book.folder){
                                onClose(false, book)
                            }
                            
                            let lore = [...localLore]
                            
                            // When deleting a folder, also delete all items that belong to that folder
                            if (book.mode === 'folder') {
                                // Close items belonging to the folder if they are open
                                lore.forEach(item => {
                                    if (item.folder === book.key && openedRefs.has(item)) {
                                        onClose(true, item)
                                    }
                                })
                                
                                // Filter out the folder and all items belonging to it
                                lore = lore.filter(item => 
                                    item !== book && item.folder !== book.key
                                )
                            } else {
                                // Delete regular item
                                lore.splice(i, 1)
                            }
                            
                            localLore = lore
                        }} 
                        onOpen={(isDetail = true) => onOpen(isDetail, book)}
                        onClose={(isDetail = true) => onClose(isDetail, book)}
                        lorePlus={lorePlus} bind:externalLoreBooks={localLore}/>
                    {:else}
                        <!-- Hidden marker for filtered items (for SortableJS) -->
                        <div data-risu-idx={i} data-risu-idgroup={idgroup} style="display: none;"></div>
                    {/if}
                {/each}
            {/if}
        {/if}
    </div>
{/key}
