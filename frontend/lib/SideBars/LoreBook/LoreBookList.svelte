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
            if (!chaId) return [];
            const sql = await getSqlStorage();
            const fields = await sql.character.read(chaId, "globalLore");
            return fields.globalLore;
        },
    });
    const localLoreQuery = createSqlQuery({
        domains: ["chat"],
        query: async () => {
            const chatId = activeSelection.chatId;
            if (!chatId) return [];
            const sql = await getSqlStorage();
            const fields = await sql.chat.read(chatId, "localLore");
            return fields.localLore;
        },
    });

    // Local editable lorebook arrays for the active character / active chat.
    let globalLore = $state<loreBook[]>([]);
    let localLore = $state<loreBook[]>([]);
    let globalBookLore = $state<loreBook[]>([]);

    let lastGlobalLoreJson = "[]";
    let lastGlobalLoreData: loreBook[] | null = null;
    let globalLoreHydrated = false;
    $effect(() => {
        const chaId = activeSelection.chaId;
        const data = globalLoreQuery.data;
        if (!chaId || !data) {
            globalLore = [];
            lastGlobalLoreJson = "[]";
            lastGlobalLoreData = null;
            globalLoreHydrated = false;
            return;
        }
        if (data === lastGlobalLoreData) return;
        lastGlobalLoreData = data;
        globalLore = structuredClone($state.snapshot(data));
        lastGlobalLoreJson = JSON.stringify(globalLore);
        globalLoreHydrated = true;
    });
    $effect(() => {
        const chaId = activeSelection.chaId;
        if (!chaId || !globalLoreHydrated) return;
        const json = JSON.stringify(globalLore);
        if (json === lastGlobalLoreJson) return;
        lastGlobalLoreJson = json;
        const timer = setTimeout(() => {
            const current = structuredClone($state.snapshot(globalLore));
            lastGlobalLoreJson = JSON.stringify(current);
            void (async () => {
                const chaIdAtSave = activeSelection.chaId;
                if (!chaIdAtSave) return;
                const sql = await getSqlStorage();
                await sql.character.update(chaIdAtSave, { globalLore: current });
            })();
        }, 400);
        return () => clearTimeout(timer);
    });

    let lastLocalLoreJson = "[]";
    let lastLocalLoreData: loreBook[] | null = null;
    let localLoreHydrated = false;
    $effect(() => {
        const chatId = activeSelection.chatId;
        const data = localLoreQuery.data;
        if (!chatId || !data) {
            localLore = [];
            lastLocalLoreJson = "[]";
            lastLocalLoreData = null;
            localLoreHydrated = false;
            return;
        }
        if (data === lastLocalLoreData) return;
        lastLocalLoreData = data;
        localLore = structuredClone($state.snapshot(data));
        lastLocalLoreJson = JSON.stringify(localLore);
        localLoreHydrated = true;
    });
    $effect(() => {
        const chatId = activeSelection.chatId;
        if (!chatId || !localLoreHydrated) return;
        const json = JSON.stringify(localLore);
        if (json === lastLocalLoreJson) return;
        lastLocalLoreJson = json;
        const timer = setTimeout(() => {
            const current = structuredClone($state.snapshot(localLore));
            lastLocalLoreJson = JSON.stringify(current);
            void (async () => {
                const chatIdAtSave = activeSelection.chatId;
                if (!chatIdAtSave) return;
                const sql = await getSqlStorage();
                await sql.chat.update(chatIdAtSave, { localLore: current });
            })();
        }, 400);
        return () => clearTimeout(timer);
    });

    let lastSettingBooksRef: unknown = null;
    let lastSettingPage: number | null = null;
    let lastGlobalBookLoreJson = "[]";
    let globalBookLoreHydrated = false;
    $effect(() => {
        const books = settings.loreBook;
        const page = settings.loreBookPage;
        if (books === lastSettingBooksRef && page === lastSettingPage) return;
        lastSettingBooksRef = books;
        lastSettingPage = page;
        const data = books[page]?.data ?? [];
        globalBookLore = structuredClone($state.snapshot(data));
        lastGlobalBookLoreJson = JSON.stringify(globalBookLore);
        globalBookLoreHydrated = true;
    });
    $effect(() => {
        if (!globalBookLoreHydrated) return;
        const json = JSON.stringify(globalBookLore);
        if (json === lastGlobalBookLoreJson) return;
        lastGlobalBookLoreJson = json;
        const timer = setTimeout(() => {
            void (async () => {
                const page = settings.loreBookPage;
                const books = structuredClone($state.snapshot(settings.loreBook));
                if (!books[page]) return;
                books[page].data = structuredClone($state.snapshot(globalBookLore));
                lastGlobalBookLoreJson = JSON.stringify(globalBookLore);
                const sql = await getSqlStorage();
                await sql.setting.set("loreBook", books);
            })();
        }, 400);
        return () => clearTimeout(timer);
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
