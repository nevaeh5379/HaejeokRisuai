<script lang="ts">
    import { onBoundaryError } from "@risuai/protocol/boundaries/error.ts";
    import { OpenRealmStore } from "src/ts/core/stores.svelte";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { getCharacterListItemByIndex } from "src/ts/character/lookup";
    import { ArrowLeft, FolderIcon, StarIcon, SortAscIcon, SearchIcon } from "@lucide/svelte";
    import { getVersionString } from "src/ts/core/globalApi.svelte";
    import * as m from "src/paraglide/messages";
    import {
        getCharImagesBatch,
        getCharImageBatchCacheKey,
        fullImageBlobCache,
        pinCharacterImageCache,
        unpinCharacterImageCache
    } from "src/ts/character/image";
    import { changeChar } from "src/ts/character/operations";
    import { matchCharacterKorean } from "src/ts/util/koreanSearch";
    import Title from "./Title.svelte";
    import LazyComponent from '../Others/LazyComponent.svelte'
    import { onDestroy, untrack } from "svelte";
    import { SvelteMap, SvelteSet } from "svelte/reactivity";
    import { isCapacitor, isTauriMacOS, isTauriWindows } from "src/ts/core/platform";
    import { windowDragRegion } from "src/ts/desktop/nativeWindowChrome";
    import {
        buildSidebarOrderedMainMenuItems,
        flattenSidebarOrderedCharacters,
        type MainMenuCharacterEntry,
        type MainMenuDisplayItem,
    } from "./mainMenuCharacters";
    import type { folder } from "@risuai/protocol/domain/database.ts";
    import type { SqlCharacterListItem } from "@risuai/storage-core/sqlStorage";

    const realmLoader = () => import('./Realm/RealmMain.svelte')
    // Keep original-quality character art. Android uses a direct app-owned
    // WebView asset route instead of runtime downsampling or JS blob copies.
    const cardImageOptions = { size: 'full' as const }

    type SortMode = 'default' | 'name' | 'recent' | 'favorite'

    let isMounted = true
    let pinnedImageKeys = new SvelteSet<string>()
    onDestroy(() => {
        isMounted = false
        cardImageObserver?.disconnect()
        cardImageObserver = null
        for (const key of pinnedImageKeys) {
            unpinCharacterImageCache(key)
        }
        pinnedImageKeys.clear()
    })
    let sortMode = $state<SortMode>('default')
    let showFavoritesOnly = $state(false)
    let showHidden = $state(false)
    let openFolderId = $state<string | null>(null)
    let searchInput = $state('')
    let searchQuery = $state('')
    let innerWidth = $state(typeof window !== 'undefined' ? window.innerWidth : 1024)

    // Debounce search query to prevent unnecessary intermediate network fetches
    $effect(() => {
        const query = searchInput
        const timer = setTimeout(() => {
            searchQuery = query
        }, 200)
        return () => clearTimeout(timer)
    })

    let contextMenu = $state<{ x: number; y: number; index: number } | null>(null)

    const settingsKeys = ["characterFavorites", "characterHidden", "characterOrder", "hideAllImages", "blurHiddenCharacters"] as const;
    interface SettingsDefaults {
        characterFavorites: string[]
        characterHidden: string[]
        characterOrder: (string | folder)[]
        hideAllImages: boolean
        blurHiddenCharacters: boolean
    }
    const settingsDefaults: SettingsDefaults = {
        characterFavorites: [],
        characterHidden: [],
        characterOrder: [],
        hideAllImages: false,
        blurHiddenCharacters: false,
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

    const characterListQuery = createSqlQuery({
        domains: ["character"],
        query: async () => {
            const sql = await getSqlStorage()
            const total = await sql.character.count()
            if (total === 0) return []
            return sql.character.list({ offset: 0, limit: total })
        },
    })

    let allCharacters = $derived(characterListQuery.data ?? [])
    let favorites = $derived(settings.characterFavorites)
    let hidden = $derived(settings.characterHidden)
    let characterOrder = $derived(settings.characterOrder)

    // Image URL cache — keyed by chaId, survives re-sort/filter without re-fetch
    let imageUrlCache = new SvelteMap<string, string | null>()
    // Non-reactive set to track which chaIds currently have a fetch in-flight
    let inFlightIds = new SvelteSet<string>()
    // Capacitor only: rendering a card must not itself start native decode work.
    // Gate image requests to cards that are in/near the viewport.
    let nearViewportIds = new SvelteSet<string>()
    let cardImageObserver: IntersectionObserver | null = null
    function updateNearViewport(chaId: string, isNear: boolean) {
        // Untrack reads/writes so `use:observeCardImage` never subscribes to `nearViewportIds`
        // and enters a destroy/remount infinite loop in Svelte 5.
        // `use:observeCardImage`가 `nearViewportIds`를 구독해 Svelte 5 파괴/재실행 무한 루프에
        // 빠지지 않도록 읽기/쓰기를 `untrack`으로 감쌈.
        untrack(() => {
            const changed = isNear ? !nearViewportIds.has(chaId) : nearViewportIds.has(chaId)
            if (!changed) return
            if (isNear) nearViewportIds.add(chaId)
            else nearViewportIds.delete(chaId)
        })
    }

    function observeCardImage(node: HTMLElement, chaId: string) {
        if (!isCapacitor || typeof IntersectionObserver === 'undefined') {
            return
        }
        node.dataset.lazyCharacterId = chaId
        if (!cardImageObserver) {
            cardImageObserver = new IntersectionObserver((entries) => {
                for (const entry of entries) {
                    if (!(entry.target instanceof HTMLElement)) continue
                    const id = entry.target.dataset.lazyCharacterId
                    if (id) updateNearViewport(id, entry.isIntersecting)
                }
            }, { rootMargin: '256px 0px' })
        }
        cardImageObserver.observe(node)
        return {
            destroy() {
                cardImageObserver?.unobserve(node)
                updateNearViewport(chaId, false)
            }
        }
    }

    let columnCount = $derived.by(() => {
        if (innerWidth >= 1280) return 6
        if (innerWidth >= 1024) return 5
        if (innerWidth >= 768) return 4
        if (innerWidth >= 640) return 3
        return 2
    })

    // Fold-aware progressive loading: only render items visible in viewport
    let pageSize = $derived(Math.max(12, columnCount * 3))
    let visibleCount = $state(18)

    function isFavorite(char: SqlCharacterListItem): boolean {
        return favorites.includes(char.chaId)
    }
    function isHidden(char: SqlCharacterListItem): boolean {
        return hidden.includes(char.chaId)
    }

    let sidebarOrderedItems = $derived(
        buildSidebarOrderedMainMenuItems(allCharacters, characterOrder, {
            includePredicate: (char) =>
                showHidden ? isHidden(char) : !isHidden(char),
        }),
    )

    let activeFolder = $derived.by(() => {
        if (!openFolderId) return null
        for (const item of sidebarOrderedItems) {
            if (item.type === 'folder' && item.id === openFolderId) {
                return item
            }
        }
        return null
    })

    let useFolderView = $derived(
        sortMode === 'default' &&
        !searchQuery.trim() &&
        !showFavoritesOnly &&
        !showHidden &&
        !activeFolder,
    )

    let sortedDisplayItems = $derived.by((): MainMenuDisplayItem<SqlCharacterListItem>[] => {
        if (useFolderView) {
            return sidebarOrderedItems
        }

        let list: MainMenuCharacterEntry<SqlCharacterListItem>[] = activeFolder
            ? [...activeFolder.items]
            : flattenSidebarOrderedCharacters(allCharacters, characterOrder, {
                  includePredicate: (char) =>
                      showHidden ? isHidden(char) : !isHidden(char),
              })

        if (showFavoritesOnly) {
            list = list.filter(({ char }) => isFavorite(char))
        }

        const q = searchQuery.trim()
        if (q) {
            const filtered: typeof list = []
            for (const item of list) {
                const res = matchCharacterKorean(item.char, q)
                if (res.matched) {
                    filtered.push({ ...item, matchScore: res.score })
                }
            }
            list = filtered
        }

        switch (sortMode) {
            case 'name':
                list = [...list].sort((a, b) =>
                    a.char.name.localeCompare(b.char.name)
                )
                break
            case 'recent':
                list = [...list].sort((a, b) =>
                    (b.char.lastInteraction ?? 0) - (a.char.lastInteraction ?? 0)
                )
                break
            case 'favorite':
                list = [...list].sort((a, b) => {
                    const af = isFavorite(a.char) ? 1 : 0
                    const bf = isFavorite(b.char) ? 1 : 0
                    return bf - af
                })
                break
            default:
                if (q) {
                    list = [...list].sort((a, b) => b.matchScore - a.matchScore)
                }
                break
        }

        return list.map((entry) => ({ type: 'character' as const, ...entry }))
    })

    let visibleDisplayItems = $derived(sortedDisplayItems.slice(0, visibleCount))

    let visibleCharacters = $derived.by((): MainMenuCharacterEntry<SqlCharacterListItem>[] => {
        const chars: MainMenuCharacterEntry<SqlCharacterListItem>[] = []
        for (const item of visibleDisplayItems) {
            if (item.type === 'character') {
                chars.push(item)
            } else {
                for (const child of item.items.slice(0, 4)) {
                    chars.push(child)
                }
            }
        }
        return chars
    })

    let columns = $derived.by(() => {
        const cols: typeof visibleDisplayItems[] = Array.from({ length: columnCount }, () => [])
        for (let i = 0; i < visibleDisplayItems.length; i++) {
            cols[i % columnCount].push(visibleDisplayItems[i])
        }
        return cols
    })

    // Reset paging when filter/sort/search changes
    $effect(() => {
        // Touch reactive deps to track changes
        void showHidden; void showFavoritesOnly; void searchQuery; void sortMode; void openFolderId
        visibleCount = pageSize
    })

    // IntersectionObserver sentinel — loads next page when sentinel enters view
    let sentinelEl = $state<HTMLDivElement | null>(null)
    let observer: IntersectionObserver | null = null

    $effect(() => {
        if (!sentinelEl) return
        observer?.disconnect()
        observer = new IntersectionObserver((entries) => {
            for (const entry of entries) {
                if (entry.isIntersecting && visibleCount < sortedDisplayItems.length) {
                    visibleCount = Math.min(visibleCount + pageSize, sortedDisplayItems.length)
                }
            }
        }, { rootMargin: isCapacitor ? '320px' : '600px' })
        observer.observe(sentinelEl)
        return () => observer?.disconnect()
    })

    // Android keeps original-quality assets but only resolves/decodes near-viewport cards.
    // Pin their cache entries so LRU cleanup cannot revoke a blob URL still used by the DOM.
    type CharacterListEntry = MainMenuCharacterEntry<SqlCharacterListItem>

    /**
     * Collects the cache keys to pin and the visible character IDs for the rendered items.
     * 렌더링된 항목에 대해 고정할 캐시 키와 표시 중인 캐릭터 ID를 수집함.
     *
     * @param items - Rendered character entries. 렌더링된 캐릭터 항목.
     * @param hideImages - Whether all images are hidden. 모든 이미지 숨김 여부.
     * @returns Pinned cache keys and visible character IDs. 고정할 캐시 키와 표시 중인 캐릭터 ID.
     */
    function collectImagePins(
        items: CharacterListEntry[],
        hideImages: boolean,
    ): { pinnedKeys: SvelteSet<string>, visibleIds: SvelteSet<string> } {
        const pinnedKeys = new SvelteSet<string>()
        const visibleIds = new SvelteSet<string>()
        if (hideImages) {
            return { pinnedKeys, visibleIds }
        }
        for (const { char } of items) {
            visibleIds.add(char.chaId)
            if (char.image) pinnedKeys.add(getCharImageBatchCacheKey(char.image, cardImageOptions))
        }
        return { pinnedKeys, visibleIds }
    }

    /**
     * Pins the collected cache keys and unpins keys that are no longer visible.
     * 수집된 캐시 키를 고정하고 더 이상 표시되지 않는 키의 고정을 해제함.
     *
     * @param nextPinnedImageKeys - Cache keys that must stay pinned. 고정 상태로 유지할 캐시 키.
     */
    function syncPinnedImageKeys(nextPinnedImageKeys: SvelteSet<string>): void {
        for (const key of nextPinnedImageKeys) {
            if (!pinnedImageKeys.has(key)) pinCharacterImageCache(key)
        }
        for (const key of pinnedImageKeys) {
            if (!nextPinnedImageKeys.has(key)) unpinCharacterImageCache(key)
        }
        pinnedImageKeys = nextPinnedImageKeys
    }

    /**
     * Removes cached image URLs whose characters are no longer visible.
     * 더 이상 표시되지 않는 캐릭터의 이미지 URL 캐시를 제거함.
     *
     * @param visibleCharacterIds - IDs of characters currently rendered. 현재 렌더링 중인 캐릭터 ID.
     * @returns Whether the cache was mutated. 캐시 변경 여부.
     */
    function pruneImageUrlCache(visibleCharacterIds: SvelteSet<string>): boolean {
        let cacheUpdated = false
        // Iterating over the map iterator directly avoids creating a full array copy of keys
        // which reduces memory allocation and garbage collection overhead.
        for (const chaId of imageUrlCache.keys()) {
            if (!visibleCharacterIds.has(chaId)) {
                imageUrlCache.delete(chaId)
                cacheUpdated = true
            }
        }
        return cacheUpdated
    }

    /**
     * Splits the rendered items into already-cached hits and items that need fetching.
     * 렌더링된 항목을 캐시 적중 항목과 조회가 필요한 항목으로 나눔.
     *
     * @param items - Rendered character entries. 렌더링된 캐릭터 항목.
     * @returns Items to fetch and whether the cache was mutated. 조회할 항목과 캐시 변경 여부.
     */
    function collectImageLoadTargets(
        items: CharacterListEntry[],
    ): { toLoad: CharacterListEntry[], cacheUpdated: boolean } {
        const toLoad: CharacterListEntry[] = []
        let cacheUpdated = false
        for (const item of items) {
            const { char } = item
            if (!char.image || imageUrlCache.has(char.chaId)) continue

            const cacheKey = getCharImageBatchCacheKey(char.image, cardImageOptions)
            const cached = fullImageBlobCache.get(cacheKey)
            if (cached) {
                imageUrlCache.set(char.chaId, cached)
                cacheUpdated = true
                continue
            }

            if (!inFlightIds.has(char.chaId)) toLoad.push(item)
        }
        return { toLoad, cacheUpdated }
    }

    /**
     * Resolves the image URLs for the given items as one concurrent batch.
     * 전달된 항목들의 이미지 URL을 하나의 동시 배치로 조회함.
     *
     * @param toLoad - Items whose images must be fetched. 이미지를 조회할 항목.
     */
    function loadCharacterImages(toLoad: CharacterListEntry[]): void {
        for (const { char } of toLoad) inFlightIds.add(char.chaId)

        // URL resolution is cheap on Android now: original assets use the app-owned
        // WebView route and do not cross the Capacitor bridge. Resolve the near-viewport
        // working set as one batch and let WebView schedule fetch/decode concurrently.
        const toLoadWithImages = toLoad.flatMap((item) =>
            item.char.image ? [{ item, image: item.char.image }] : []
        )
        const locs = toLoadWithImages.map(({ image }) => image)
        getCharImagesBatch(locs, cardImageOptions).then((batchMap) => {
            for (const { item: { char }, image } of toLoadWithImages) {
                inFlightIds.delete(char.chaId)
                const cacheKey = getCharImageBatchCacheKey(image, cardImageOptions)
                if (!pinnedImageKeys.has(cacheKey)) continue
                imageUrlCache.set(char.chaId, batchMap.get(image) ?? null)
            }
            if (isMounted) imageUrlCache = new SvelteMap(imageUrlCache)
        }).catch(onBoundaryError((err) => {
            console.error('Failed to batch load character images', err)
            for (const { item: { char }, image } of toLoadWithImages) {
                inFlightIds.delete(char.chaId)
                if (pinnedImageKeys.has(getCharImageBatchCacheKey(image, cardImageOptions))) {
                    imageUrlCache.set(char.chaId, null)
                }
            }
            if (isMounted) imageUrlCache = new SvelteMap(imageUrlCache)
        }))
    }

    $effect(() => {
        const renderedItems = visibleCharacters
        const items = isCapacitor
            ? renderedItems.filter(({ char }) => nearViewportIds.has(char.chaId))
            : renderedItems
        const hideImages = settings.hideAllImages

        untrack(() => {
            const { pinnedKeys, visibleIds } = collectImagePins(items, hideImages)
            syncPinnedImageKeys(pinnedKeys)
            const cacheUpdated = pruneImageUrlCache(visibleIds)

            if (hideImages) {
                if (cacheUpdated) imageUrlCache = new SvelteMap(imageUrlCache)
                return
            }

            const { toLoad, cacheUpdated: loadCacheUpdated } = collectImageLoadTargets(items)
            if (cacheUpdated || loadCacheUpdated) imageUrlCache = new SvelteMap(imageUrlCache)
            if (toLoad.length === 0) return

            loadCharacterImages(toLoad)
        })
    })

    function getImageUrl(char: SqlCharacterListItem): string | null | undefined {
        if (!char.image || settings.hideAllImages) return null
        if (imageUrlCache.has(char.chaId)) return imageUrlCache.get(char.chaId)
        return fullImageBlobCache.get(getCharImageBatchCacheKey(char.image, cardImageOptions)) ?? undefined
    }

    async function toggleFavorite(index: number) {
        const char = await getCharacterListItemByIndex(index)
        if (!char) return
        const chaId = char.chaId
        const sql = await getSqlStorage()
        const favs = (await sql.setting.get("characterFavorites")) ?? []
        const i = favs.indexOf(chaId)
        const next = i >= 0 ? favs.filter(id => id !== chaId) : [...favs, chaId]
        await sql.setting.set("characterFavorites", next)
    }

    async function toggleHidden(index: number) {
        const char = await getCharacterListItemByIndex(index)
        if (!char) return
        const chaId = char.chaId
        const sql = await getSqlStorage()
        const hid = (await sql.setting.get("characterHidden")) ?? []
        const i = hid.indexOf(chaId)
        const next = i >= 0 ? hid.filter(id => id !== chaId) : [...hid, chaId]
        await sql.setting.set("characterHidden", next)
    }

    function openContextMenu(index: number, e: MouseEvent) {
        e.preventDefault()
        e.stopPropagation()
        contextMenu = { x: e.clientX, y: e.clientY, index }
    }

    function openContextMenuTouch(index: number, e: TouchEvent) {
        e.preventDefault()
        e.stopPropagation()
        const touch = e.touches[0]
        contextMenu = { x: touch.clientX, y: touch.clientY, index }
    }

    function closeContextMenu() {
        contextMenu = null
    }

    const sortLabels: Record<SortMode, string> = {
        default: 'Default',
        name: 'Name (A-Z)',
        recent: 'Recently Used',
        favorite: 'Favorites First',
    }
</script>
<svelte:window bind:innerWidth on:click={closeContextMenu} on:contextmenu|preventDefault={closeContextMenu} />
<div class="rs-main-menu relative h-full w-full flex flex-col overflow-y-auto items-center">
    {#if isTauriMacOS || isTauriWindows}
      <div
        class="absolute top-0 left-0 h-8 z-20"
        class:right-1={!isTauriWindows}
        class:right-36={isTauriWindows}
        use:windowDragRegion
        aria-hidden="true"
      ></div>
    {/if}
    {#if !$OpenRealmStore}
      <Title />
      <h3 class="text-textcolor2 mt-1" use:windowDragRegion>Version {getVersionString()}</h3>
    {/if}
    <div class="w-full flex p-4 flex-col text-textcolor max-w-6xl">
      {#if !$OpenRealmStore}
      <div class="mt-4 mb-4 w-full border-t border-t-selected"></div>
      <div class="flex items-center justify-between mb-4">
        <h1 class="text-2xl font-bold">{m.character()}</h1>
        <button class="rs-main-chip text-sm font-medium px-3 py-1.5 bg-darkbg rounded-md hover:bg-selected transition-colors" onclick={() => {
          $OpenRealmStore = true
        }}>Get More</button>
      </div>
      <div class="flex items-center gap-2 mb-4 flex-wrap">
        <div class="rs-main-search flex items-center gap-1.5 text-sm px-3 py-1.5 bg-darkbg rounded-md flex-1 min-w-[180px] max-w-md">
          <SearchIcon class="w-4 h-4 text-textcolor2 shrink-0" />
          <input
            type="text"
            placeholder="Search characters..."
            class="bg-transparent text-textcolor outline-none text-sm w-full placeholder:text-textcolor2/60"
            bind:value={searchInput}
          />
        </div>
        <button
          class="rs-main-chip flex items-center gap-1.5 text-sm px-3 py-1.5 rounded-md transition-colors shrink-0 {showFavoritesOnly ? 'bg-selected text-textcolor' : 'bg-darkbg text-textcolor2 hover:text-textcolor'}"
          onclick={() => (showFavoritesOnly = !showFavoritesOnly)}
        >
          <StarIcon class="w-4 h-4" fill={showFavoritesOnly ? 'currentColor' : 'none'} />
          Favorites
        </button>
        <button
          class="rs-main-chip flex items-center gap-1.5 text-sm px-3 py-1.5 rounded-md transition-colors shrink-0 {showHidden ? 'bg-selected text-textcolor' : 'bg-darkbg text-textcolor2 hover:text-textcolor'}"
          title={showHidden ? 'Showing hidden characters only' : 'Click to view hidden characters'}
          onclick={() => {
            showHidden = !showHidden
            openFolderId = null
          }}
        >
          {showHidden ? 'Hidden Only' : 'Show Hidden'}
        </button>
        <div class="rs-main-sort flex items-center gap-1.5 text-sm px-3 py-1.5 bg-darkbg rounded-md shrink-0">
          <SortAscIcon class="w-4 h-4 text-textcolor2" />
          <select
            class="bg-transparent text-textcolor2 outline-none cursor-pointer text-sm appearance-none"
            bind:value={sortMode}
          >
            {#each Object.entries(sortLabels) as [mode, label] (mode)}
              <option value={mode} class="bg-darkbg">{label}</option>
            {/each}
          </select>
        </div>
      </div>
      {#if activeFolder}
        <div class="flex items-center gap-2 mb-3">
          <button
            type="button"
            class="flex items-center gap-1.5 text-sm px-3 py-1.5 rounded-md bg-darkbg text-textcolor2 hover:text-textcolor transition-colors cursor-pointer"
            onclick={() => (openFolderId = null)}
          >
            <ArrowLeft class="w-4 h-4" />
            <span>{activeFolder.name || 'Folder'}</span>
            <span class="text-xs text-textcolor2">({activeFolder.items.length})</span>
          </button>
        </div>
      {/if}
      {#if visibleDisplayItems.length > 0}
        <div class="flex gap-3 w-full items-start">
          {#each columns as col, colIndex (colIndex)}
            <div class="flex-1 flex flex-col gap-3 min-w-0">
              {#each col as item (item.type === 'folder' ? `folder:${item.id}` : item.char.chaId)}
                {#if item.type === 'folder'}
                  <button
                    type="button"
                    class="group relative w-full break-inside-avoid overflow-hidden rounded-xl bg-darkbg border border-darkborderc/60 block transition-all duration-300 hover:-translate-y-1 hover:ring-2 hover:ring-selected/50 hover:shadow-xl hover:shadow-darkbg/50 cursor-pointer"
                    onclick={() => (openFolderId = item.id)}
                  >
                    <div class="grid grid-cols-2 gap-0.5 w-full aspect-[3/4] bg-darkbutton/50 overflow-hidden">
                      {#each item.items.slice(0, 4) as child (child.char.chaId)}
                        {@const childUrl = child.char.image && !settings.hideAllImages ? getImageUrl(child.char) : null}
                        <div class="relative w-full h-full overflow-hidden bg-darkbutton/60 flex items-center justify-center" use:observeCardImage={child.char.chaId}>
                          {#if childUrl}
                            <img
                              src={childUrl}
                              alt={child.char.name}
                              class="w-full h-full object-cover object-top block"
                              loading={isCapacitor ? "eager" : "lazy"}
                              decoding="async"
                              draggable="false"
                            />
                          {:else}
                            <span class="text-textcolor2 text-lg font-bold">
                              {child.char.name.charAt(0).toUpperCase()}
                            </span>
                          {/if}
                        </div>
                      {/each}
                    </div>
                    <div class="absolute top-2 left-2 z-10 flex items-center gap-1 px-2 py-0.5 rounded-full bg-black/55 backdrop-blur-sm text-white text-xs">
                      <FolderIcon class="w-3 h-3" />
                      <span>{item.items.length}</span>
                    </div>
                    <div class="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/85 via-black/45 to-transparent p-2 pt-8">
                      <span class="text-white text-sm font-medium truncate block text-left">{item.name || 'Folder'}</span>
                    </div>
                  </button>
                {:else}
                  {@const char = item.char}
                  {@const index = item.index}
                  <button
                    class="group relative w-full break-inside-avoid overflow-hidden rounded-xl bg-darkbg block transition-all duration-300 hover:-translate-y-1 hover:ring-2 hover:ring-selected/50 hover:shadow-xl hover:shadow-darkbg/50 [content-visibility:auto] [contain-intrinsic-size:240px_320px]"
                    use:observeCardImage={char.chaId}
                    onclick={() => changeChar(index)}
                    oncontextmenu={(e) => openContextMenu(index, e)}
                    ontouchstart={(e) => {
                      const target = e.target
                      if (!target) return
                      let timer: ReturnType<typeof setTimeout>
                      let moved = false
                      const start = { x: e.touches[0].clientX, y: e.touches[0].clientY }
                      const onStart = (ev: Event) => {
                          if (!(ev instanceof TouchEvent)) return
                          const touch = ev.touches[0]
                          if (Math.abs(touch.clientX - start.x) > 10 || Math.abs(touch.clientY - start.y) > 10) {
                              moved = true
                              clearTimeout(timer)
                          }
                      }
                      const onEnd = () => {
                          clearTimeout(timer)
                          target.removeEventListener('touchmove', onStart)
                          target.removeEventListener('touchend', onEnd)
                      }
                      timer = setTimeout(() => {
                          if (!moved) openContextMenuTouch(index, e)
                          target.removeEventListener('touchmove', onStart)
                          target.removeEventListener('touchend', onEnd)
                      }, 500)
                      target.addEventListener('touchmove', onStart, { passive: true })
                      target.addEventListener('touchend', onEnd, { passive: true })
                    }}
                  >
                    {#if char.image && !settings.hideAllImages}
                      {@const url = getImageUrl(char)}
                      <div class="relative w-full overflow-hidden bg-darkbutton/50 rounded-xl min-h-[140px] flex items-center justify-center">
                        {#if url === undefined}
                          <div class="w-full aspect-[3/4] bg-darkbutton animate-pulse"></div>
                        {:else if url}
                          <img
                            src={url}
                            alt={char.name}
                            class="w-full aspect-[3/4] object-cover object-top block transition-all duration-300 group-hover:scale-105 {isHidden(char) && settings.blurHiddenCharacters ? 'blur-xl' : ''}"
                            loading={isCapacitor ? "eager" : "lazy"}
                            decoding="async"
                            fetchpriority="auto"
                            draggable="false"
                          />
                        {:else}
                          <div class="w-full aspect-[3/4] flex items-center justify-center bg-darkbutton text-textcolor2 text-4xl font-bold">
                            {char.name.charAt(0).toUpperCase()}
                          </div>
                        {/if}
                      </div>
                    {:else}
                      <div class="w-full aspect-square flex items-center justify-center bg-darkbutton text-textcolor2 text-4xl font-bold">
                        {char.name.charAt(0).toUpperCase()}
                      </div>
                    {/if}
                    {#if isFavorite(char)}
                      <div class="absolute top-2 right-2 z-10 flex gap-1">
                        <div class="p-1 rounded-full bg-black/40 backdrop-blur-sm text-yellow-400 pointer-events-none">
                          <StarIcon class="w-3 h-3" fill="currentColor" />
                        </div>
                      </div>
                    {/if}
                    <div class="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/80 via-black/40 to-transparent p-2 pt-8 opacity-0 group-hover:opacity-100 transition-opacity duration-300">
                      <span class="text-white text-sm font-medium truncate block">{char.name}</span>
                    </div>
                  </button>
                {/if}
              {/each}
            </div>
          {/each}
        </div>
        {#if visibleCount < sortedDisplayItems.length}
          <div bind:this={sentinelEl} class="w-full h-10 flex items-center justify-center py-4">
            <div class="w-6 h-6 border-2 border-textcolor2/30 border-t-textcolor2 rounded-full animate-spin"></div>
          </div>
        {/if}
      {:else}
        <div class="text-textcolor2 text-center py-12">
          {#if searchQuery.trim()}
            No characters found matching "{searchQuery}".
          {:else if showFavoritesOnly}
            No favorite characters yet. Long-press or right-click a character to add it.
          {:else}
            No characters yet. Click "Get More" to browse the {m.hub()}.
          {/if}
        </div>
      {/if}

      {:else}
        <div class="flex items-center mt-4">
          <button class="mr-2 text-textcolor2 hover:text-green-500" onclick={() => ($OpenRealmStore = false)}>
            <ArrowLeft/>
          </button>
        </div>
        <LazyComponent loader={realmLoader} />
      {/if}
  </div>
</div>

{#if contextMenu}
  {@const menu = contextMenu}
  {#if allCharacters[menu.index]}
    {@const char = allCharacters[menu.index]}
    <div
      class="fixed z-50 min-w-[180px] rounded-lg border border-borderc/20 bg-darkbg shadow-xl py-1 text-sm select-none"
      style="left: {Math.min(contextMenu.x, window.innerWidth - 200)}px; top: {Math.min(contextMenu.y, window.innerHeight - 160)}px;"
      role="menu"
      tabindex="-1"
    >
      <button
        class="w-full px-4 py-2 text-left flex items-center gap-2 hover:bg-selected/50 transition-colors text-textcolor"
        role="menuitem"
        onclick={(e) => { e.stopPropagation(); void toggleFavorite(menu.index); closeContextMenu() }}
      >
        <StarIcon class="w-4 h-4" fill={isFavorite(char) ? 'currentColor' : 'none'} />
        {isFavorite(char) ? 'Remove from Favorites' : 'Add to Favorites'}
      </button>
      <button
        class="w-full px-4 py-2 text-left flex items-center gap-2 hover:bg-selected/50 transition-colors text-textcolor"
        role="menuitem"
        onclick={(e) => { e.stopPropagation(); void toggleHidden(menu.index); closeContextMenu() }}
      >
        {isHidden(char) ? 'Unhide' : 'Hide'}
      </button>
    </div>
  {/if}
{/if}
