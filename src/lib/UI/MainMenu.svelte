<script lang="ts">
    import { OpenRealmStore } from "src/ts/stores.svelte";
    import { characterStore, settingsStore } from "src/ts/stores/domain";
    import {
        ArrowLeft,
        StarIcon,
        SortAscIcon,
        SearchIcon,
        EyeIcon,
        EyeOffIcon,
        FolderIcon,
        FolderOpenIcon,
    } from "@lucide/svelte";
    import { getVersionString } from "src/ts/globalApi.svelte";
    import { language } from "src/lang";
    import {
        getCharImagesBatch,
        getCharImageBatchCacheKey,
        fullImageBlobCache,
        pinCharacterImageCache,
        unpinCharacterImageCache
    } from "src/ts/characterImage";
    import { changeChar } from "src/ts/characters";
    import { matchCharacterKorean } from "src/ts/util/koreanSearch";
    import Title from "./Title.svelte";
    import LazyComponent from '../Others/LazyComponent.svelte'
    import { onDestroy } from "svelte";
    import { isCapacitor, isTauriMacOS, isTauriWindows } from "src/ts/platform";
    import { windowDragRegion } from "src/ts/nativeWindowChrome";
    import {
        buildSidebarOrderedMainMenuItems,
        flattenSidebarOrderedCharacters,
        type MainMenuDisplayItem,
    } from "./mainMenuCharacters";

    const realmLoader = () => import('./Realm/RealmMain.svelte')
    // Keep original-quality character art. Android uses a direct app-owned
    // WebView asset route instead of runtime downsampling or JS blob copies.
    const cardImageOptions = { size: 'full' as const }

    type SortMode = 'default' | 'name' | 'recent' | 'favorite'

    let isMounted = true
    let pinnedImageKeys = new Set<string>()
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
    let showHiddenOnly = $state(false)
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

    let allCharacters = $derived(characterStore.characters ?? [])
    let characterOrder = $derived(settingsStore.state.characterOrder ?? [])
    let favorites = $derived(settingsStore.state.characterFavorites ?? [])
    let hidden = $derived(settingsStore.state.characterHidden ?? [])
    let favoriteSet = $derived(new Set(favorites))
    let hiddenSet = $derived(new Set(hidden))

    let hiddenCount = $derived.by(() => {
        let count = 0
        for (const char of allCharacters) {
            if (!char.trashTime && hiddenSet.has(char.chaId)) {
                count++
            }
        }
        return count
    })

    // Image URL cache — keyed by itemKey, survives re-sort/filter without re-fetch
    let imageUrlCache = $state(new Map<string, string | null>())
    // Non-reactive set to track which itemKeys currently have a fetch in-flight
    let inFlightIds = new Set<string>()
    // Capacitor only: rendering a card must not itself start native decode work.
    // Gate image requests to cards that are in/near the viewport.
    let nearViewportIds = $state(new Set<string>())
    let cardImageObserver: IntersectionObserver | null = null
    function updateNearViewport(itemKey: string, isNear: boolean) {
        const next = new Set(nearViewportIds)
        const changed = isNear ? !next.has(itemKey) : next.has(itemKey)
        if (!changed) return
        if (isNear) next.add(itemKey)
        else next.delete(itemKey)
        nearViewportIds = next
    }

    function observeCardImage(node: HTMLElement, itemKey: string) {
        if (!isCapacitor || typeof IntersectionObserver === 'undefined') {
            updateNearViewport(itemKey, true)
            return { destroy: () => updateNearViewport(itemKey, false) }
        }
        node.dataset.lazyCharacterId = itemKey
        if (!cardImageObserver) {
            cardImageObserver = new IntersectionObserver((entries) => {
                for (const entry of entries) {
                    const id = (entry.target as HTMLElement).dataset.lazyCharacterId
                    if (id) updateNearViewport(id, entry.isIntersecting)
                }
            }, { rootMargin: '256px 0px' })
        }
        cardImageObserver.observe(node)
        return {
            destroy() {
                cardImageObserver?.unobserve(node)
                updateNearViewport(itemKey, false)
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

    function isFavorite(char: any): boolean {
        return favoriteSet.has(char.chaId)
    }
    function isHidden(char: any): boolean {
        return hiddenSet.has(char.chaId)
    }

    let useFolderHierarchy = $derived(
        sortMode === 'default' && !showHiddenOnly && !showFavoritesOnly && !searchQuery.trim()
    )

    let sidebarOrderedItems = $derived.by(() =>
        buildSidebarOrderedMainMenuItems(allCharacters, characterOrder, {
            includePredicate: (char) => !isHidden(char),
        })
    )

    let activeFolder = $derived.by(() => {
        if (!useFolderHierarchy || !openFolderId) return null
        for (const item of sidebarOrderedItems) {
            if (item.type === 'folder' && item.id === openFolderId) {
                return item
            }
        }
        return null
    })

    $effect(() => {
        if (openFolderId && useFolderHierarchy && !activeFolder) {
            openFolderId = null
        }
    })

    let displayItems = $derived.by<MainMenuDisplayItem<any>[]>(() => {
        if (useFolderHierarchy) {
            if (activeFolder) {
                return activeFolder.items.map((entry) => ({
                    type: 'character' as const,
                    ...entry,
                }))
            }
            return sidebarOrderedItems
        }

        let list = flattenSidebarOrderedCharacters(allCharacters, characterOrder, {
            includePredicate: (char) => (showHiddenOnly ? isHidden(char) : !isHidden(char)),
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
                    (a.char.name ?? '').localeCompare(b.char.name ?? '')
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

        return list.map((entry) => ({
            type: 'character' as const,
            ...entry,
        }))
    })

    let visibleItems = $derived(displayItems.slice(0, visibleCount))

    let columns = $derived.by(() => {
        const cols: MainMenuDisplayItem<any>[][] = Array.from({ length: columnCount }, () => [])
        for (let i = 0; i < visibleItems.length; i++) {
            cols[i % columnCount].push(visibleItems[i])
        }
        return cols
    })

    // Reset paging when filter/sort/search/folder changes
    $effect(() => {
        // Touch reactive deps to track changes
        void showHiddenOnly; void showFavoritesOnly; void searchQuery; void sortMode; void openFolderId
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
                if (entry.isIntersecting && visibleCount < displayItems.length) {
                    visibleCount = Math.min(visibleCount + pageSize, displayItems.length)
                }
            }
        }, { rootMargin: isCapacitor ? '320px' : '600px' })
        observer.observe(sentinelEl)
        return () => observer?.disconnect()
    })

    function getDisplayItemKey(item: MainMenuDisplayItem<any>): string {
        return item.type === 'folder' ? `folder:${item.id}` : `char:${item.char.chaId}`
    }

    function getDisplayItemImage(item: MainMenuDisplayItem<any>): string | undefined {
        if (item.type === 'character') {
            return item.char.image || undefined
        }
        if (item.imgFile) {
            return item.imgFile
        }
        for (const child of item.items) {
            if (child.char.image) {
                return child.char.image
            }
        }
        return undefined
    }

    function getFolderColorClass(color: string): string {
        switch (color) {
            case 'red':
                return 'bg-red-700/20 border-red-500/40'
            case 'yellow':
                return 'bg-yellow-700/20 border-yellow-500/40'
            case 'green':
                return 'bg-green-700/20 border-green-500/40'
            case 'blue':
                return 'bg-blue-700/20 border-blue-500/40'
            case 'indigo':
                return 'bg-indigo-700/20 border-indigo-500/40'
            case 'purple':
                return 'bg-purple-700/20 border-purple-500/40'
            case 'pink':
                return 'bg-pink-700/20 border-pink-500/40'
            default:
                return 'bg-darkbutton/70 border-borderc/30'
        }
    }

    // Android keeps original-quality assets but only resolves/decodes near-viewport cards.
    // Pin their cache entries so LRU cleanup cannot revoke a blob URL still used by the DOM.
    $effect(() => {
        const renderedItems = visibleItems
        const items = isCapacitor
            ? renderedItems.filter((item) => nearViewportIds.has(getDisplayItemKey(item)))
            : renderedItems
        const hideImages = settingsStore.state.hideAllImages
        const nextPinnedImageKeys = new Set<string>()
        const visibleItemKeys = new Set<string>()
        let cacheUpdated = false

        if (!hideImages) {
            for (const item of items) {
                const itemKey = getDisplayItemKey(item)
                const imageLoc = getDisplayItemImage(item)
                visibleItemKeys.add(itemKey)
                if (imageLoc) nextPinnedImageKeys.add(getCharImageBatchCacheKey(imageLoc, cardImageOptions))
            }
        }

        for (const key of nextPinnedImageKeys) {
            if (!pinnedImageKeys.has(key)) pinCharacterImageCache(key)
        }
        for (const key of pinnedImageKeys) {
            if (!nextPinnedImageKeys.has(key)) unpinCharacterImageCache(key)
        }
        pinnedImageKeys = nextPinnedImageKeys

        // Iterating over the map iterator directly avoids creating a full array copy of keys
        // which reduces memory allocation and garbage collection overhead.
        for (const itemKey of imageUrlCache.keys()) {
            if (!visibleItemKeys.has(itemKey)) {
                imageUrlCache.delete(itemKey)
                cacheUpdated = true
            }
        }

        if (hideImages) {
            if (cacheUpdated) imageUrlCache = new Map(imageUrlCache)
            return
        }

        const toLoad: Array<{ itemKey: string; imageLoc: string }> = []
        for (const item of items) {
            const itemKey = getDisplayItemKey(item)
            const imageLoc = getDisplayItemImage(item)
            if (!imageLoc || imageUrlCache.has(itemKey)) continue

            const cacheKey = getCharImageBatchCacheKey(imageLoc, cardImageOptions)
            const cached = fullImageBlobCache.get(cacheKey)
            if (cached) {
                imageUrlCache.set(itemKey, cached)
                cacheUpdated = true
                continue
            }

            if (!inFlightIds.has(itemKey)) toLoad.push({ itemKey, imageLoc })
        }

        if (cacheUpdated) imageUrlCache = new Map(imageUrlCache)
        if (toLoad.length === 0) return

        for (const { itemKey } of toLoad) inFlightIds.add(itemKey)

        // URL resolution is cheap on Android now: original assets use the app-owned
        // WebView route and do not cross the Capacitor bridge. Resolve the near-viewport
        // working set as one batch and let WebView schedule fetch/decode concurrently.
        const locs = toLoad.map(({ imageLoc }) => imageLoc)
        getCharImagesBatch(locs, cardImageOptions).then((batchMap) => {
            for (const { itemKey, imageLoc } of toLoad) {
                inFlightIds.delete(itemKey)
                const cacheKey = getCharImageBatchCacheKey(imageLoc, cardImageOptions)
                if (!pinnedImageKeys.has(cacheKey)) continue
                imageUrlCache.set(itemKey, batchMap.get(imageLoc) ?? null)
            }
            if (isMounted) imageUrlCache = new Map(imageUrlCache)
        }).catch((err) => {
            console.error('Failed to batch load character images', err)
            for (const { itemKey, imageLoc } of toLoad) {
                inFlightIds.delete(itemKey)
                if (pinnedImageKeys.has(getCharImageBatchCacheKey(imageLoc, cardImageOptions))) {
                    imageUrlCache.set(itemKey, null)
                }
            }
            if (isMounted) imageUrlCache = new Map(imageUrlCache)
        })
    })

    function getItemImageUrl(item: MainMenuDisplayItem<any>): string | null | undefined {
        const imageLoc = getDisplayItemImage(item)
        if (!imageLoc || settingsStore.state.hideAllImages) return null
        const itemKey = getDisplayItemKey(item)
        if (imageUrlCache.has(itemKey)) return imageUrlCache.get(itemKey)
        return fullImageBlobCache.get(getCharImageBatchCacheKey(imageLoc, cardImageOptions)) ?? undefined
    }

    function toggleFavorite(index: number) {
        const char = characterStore.characters?.[index]
        if (!char) return
        const chaId = char.chaId
        const favs = settingsStore.state.characterFavorites ?? []
        const i = favs.indexOf(chaId)
        if (i >= 0) {
            settingsStore.state.characterFavorites = favs.filter(id => id !== chaId)
        } else {
            settingsStore.state.characterFavorites = [...favs, chaId]
        }
    }

    function toggleHidden(index: number) {
        const char = characterStore.characters?.[index]
        if (!char) return
        const chaId = char.chaId
        const hid = settingsStore.state.characterHidden ?? []
        const i = hid.indexOf(chaId)
        if (i >= 0) {
            settingsStore.state.characterHidden = hid.filter(id => id !== chaId)
        } else {
            settingsStore.state.characterHidden = [...hid, chaId]
        }
    }

    function openContextMenu(index: number, e: MouseEvent) {
        e.preventDefault()
        e.stopPropagation()
        contextMenu = { x: e.clientX, y: e.clientY, index }
    }

    function openContextMenuTouch(index: number, e: TouchEvent) {
        e.preventDefault()
        e.stopPropagation()
        const touch = e.touches[0] ?? e.changedTouches[0]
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
        <h1 class="text-2xl font-bold">{language.character}</h1>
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
          class="rs-main-chip flex items-center gap-1.5 text-sm px-3 py-1.5 rounded-md transition-colors shrink-0 {showHiddenOnly ? 'bg-selected text-textcolor' : 'bg-darkbg text-textcolor2 hover:text-textcolor'}"
          title={showHiddenOnly ? 'Back to visible characters' : 'View hidden characters separately'}
          onclick={() => {
            showHiddenOnly = !showHiddenOnly
            openFolderId = null
          }}
        >
          <EyeOffIcon class="w-4 h-4" />
          <span>Hidden</span>
          {#if hiddenCount > 0}
            <span class="px-1.5 py-0.2 rounded-full text-xs bg-darkbutton/80 text-textcolor">{hiddenCount}</span>
          {/if}
        </button>
        <div class="rs-main-sort flex items-center gap-1.5 text-sm px-3 py-1.5 bg-darkbg rounded-md shrink-0">
          <SortAscIcon class="w-4 h-4 text-textcolor2" />
          <select
            class="bg-transparent text-textcolor2 outline-none cursor-pointer text-sm appearance-none"
            bind:value={sortMode}
          >
            {#each Object.entries(sortLabels) as [mode, label]}
              <option value={mode} class="bg-darkbg">{label}</option>
            {/each}
          </select>
        </div>
      </div>

      {#if showHiddenOnly}
        <div class="flex items-center justify-between gap-2 mb-4 px-3 py-2 rounded-lg bg-darkbg border border-borderc/20">
          <div class="flex items-center gap-2 min-w-0">
            <EyeOffIcon class="w-4 h-4 text-textcolor2 shrink-0" />
            <span class="text-sm font-semibold truncate">Hidden Characters</span>
            <span class="text-xs text-textcolor2">({displayItems.length})</span>
          </div>
          <button
            type="button"
            class="flex items-center gap-1 text-xs px-2.5 py-1 rounded-md bg-darkbutton hover:bg-selected text-textcolor transition-colors shrink-0"
            onclick={() => (showHiddenOnly = false)}
          >
            <ArrowLeft class="w-3.5 h-3.5" />
            Back
          </button>
        </div>
      {:else if activeFolder}
        <div class="flex items-center justify-between gap-2 mb-4 px-3 py-2 rounded-lg bg-darkbg border border-borderc/20">
          <div class="flex items-center gap-2 min-w-0">
            <button
              type="button"
              class="p-1 rounded-md hover:bg-selected text-textcolor2 hover:text-textcolor transition-colors shrink-0"
              title="Back to all characters"
              onclick={() => (openFolderId = null)}
            >
              <ArrowLeft class="w-4 h-4" />
            </button>
            <FolderOpenIcon class="w-4 h-4 text-textcolor2 shrink-0" />
            <span class="text-sm font-semibold truncate">{activeFolder.name || 'Folder'}</span>
            <span class="text-xs text-textcolor2">({activeFolder.items.length})</span>
          </div>
        </div>
      {/if}

      {#if visibleItems.length > 0}
        <div class="flex gap-3 w-full items-start">
          {#each columns as col}
            <div class="flex-1 flex flex-col gap-3 min-w-0">
              {#each col as item (getDisplayItemKey(item))}
                {@const itemKey = getDisplayItemKey(item)}
                {#if item.type === 'folder'}
                  {@const folderImgLoc = getDisplayItemImage(item)}
                  <button
                    type="button"
                    class="group relative w-full break-inside-avoid overflow-hidden rounded-xl border block text-left transition-all duration-300 hover:-translate-y-1 hover:ring-2 hover:ring-selected/50 hover:shadow-xl hover:shadow-darkbg/50 [content-visibility:auto] [contain-intrinsic-size:240px_320px] {getFolderColorClass(item.color)}"
                    use:observeCardImage={itemKey}
                    onclick={() => {
                      openFolderId = item.id
                    }}
                  >
                    <div class="relative w-full aspect-[3/4] overflow-hidden flex items-center justify-center">
                      {#if folderImgLoc && !settingsStore.state.hideAllImages}
                        {@const url = getItemImageUrl(item)}
                        {#if url === undefined}
                          <div class="w-full h-full bg-darkbutton animate-pulse"></div>
                        {:else if url}
                          <img
                            src={url}
                            alt={item.name}
                            class="w-full h-full object-cover object-top block opacity-65 transition-all duration-300 group-hover:scale-105 group-hover:opacity-80"
                            loading={isCapacitor ? "eager" : "lazy"}
                            decoding="async"
                            fetchpriority="auto"
                            draggable="false"
                          />
                        {:else}
                          <FolderIcon class="w-14 h-14 text-textcolor2/80" />
                        {/if}
                      {:else}
                        <FolderIcon class="w-14 h-14 text-textcolor2/80" />
                      {/if}
                    </div>
                    <div class="absolute top-2 right-2 z-10 flex items-center gap-1 px-2 py-0.5 rounded-full bg-black/55 backdrop-blur-sm text-white text-xs font-medium pointer-events-none">
                      <FolderIcon class="w-3 h-3" />
                      <span>{item.items.length}</span>
                    </div>
                    <div class="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/85 via-black/50 to-transparent p-2.5 pt-10">
                      <span class="text-white text-sm font-semibold truncate block">{item.name || 'Folder'}</span>
                    </div>
                  </button>
                {:else}
                  {@const char = item.char}
                  {@const index = item.index}
                  <div
                    class="group relative w-full break-inside-avoid overflow-hidden rounded-xl bg-darkbg transition-all duration-300 hover:-translate-y-1 hover:ring-2 hover:ring-selected/50 hover:shadow-xl hover:shadow-darkbg/50 [content-visibility:auto] [contain-intrinsic-size:240px_320px]"
                    use:observeCardImage={itemKey}
                  >
                    <button
                      type="button"
                      class="w-full block text-left"
                      onclick={() => changeChar(index)}
                      oncontextmenu={(e) => openContextMenu(index, e)}
                      ontouchstart={(e) => {
                        let timer: ReturnType<typeof setTimeout>
                        let moved = false
                        const start = { x: e.touches[0].clientX, y: e.touches[0].clientY }
                        const target = e.currentTarget
                        const onStart = (ev: TouchEvent) => {
                            if (Math.abs(ev.touches[0].clientX - start.x) > 10 || Math.abs(ev.touches[0].clientY - start.y) > 10) {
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
                      {#if char.image && !settingsStore.state.hideAllImages}
                        {@const url = getItemImageUrl(item)}
                        <div class="relative w-full overflow-hidden bg-darkbutton/50 rounded-xl min-h-[140px] flex items-center justify-center">
                          {#if url === undefined}
                            <div class="w-full aspect-[3/4] bg-darkbutton animate-pulse"></div>
                          {:else if url}
                            <img
                              src={url}
                              alt={char.name}
                              class="w-full aspect-[3/4] object-cover object-top block transition-all duration-300 group-hover:scale-105 {isHidden(char) && settingsStore.state.blurHiddenCharacters ? 'blur-xl' : ''}"
                              loading={isCapacitor ? "eager" : "lazy"}
                              decoding="async"
                              fetchpriority="auto"
                              draggable="false"
                            />
                          {:else}
                            <div class="w-full aspect-[3/4] flex items-center justify-center bg-darkbutton text-textcolor2 text-4xl font-bold">
                              {char.name?.charAt(0)?.toUpperCase() ?? '?'}
                            </div>
                          {/if}
                        </div>
                      {:else}
                        <div class="w-full aspect-square flex items-center justify-center bg-darkbutton text-textcolor2 text-4xl font-bold">
                          {char.name?.charAt(0)?.toUpperCase() ?? '?'}
                        </div>
                      {/if}
                      <div class="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/80 via-black/40 to-transparent p-2 pt-8 transition-opacity duration-300 {showHiddenOnly ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}">
                        <span class="text-white text-sm font-medium truncate block">{char.name}</span>
                      </div>
                    </button>

                    {#if showHiddenOnly}
                      <button
                        type="button"
                        class="absolute top-2 left-2 z-10 flex items-center gap-1 px-2 py-1 rounded-full bg-black/65 hover:bg-black/85 backdrop-blur-sm text-white text-xs font-medium transition-colors"
                        title="Unhide character"
                        onclick={(e) => {
                          e.stopPropagation()
                          toggleHidden(index)
                        }}
                      >
                        <EyeIcon class="w-3.5 h-3.5" />
                        <span>Unhide</span>
                      </button>
                    {:else}
                      <button
                        type="button"
                        class="absolute top-2 left-2 z-10 p-1.5 rounded-full bg-black/50 hover:bg-black/80 backdrop-blur-sm text-white/90 hover:text-white opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
                        title="Hide from main screen"
                        aria-label="Hide character"
                        onclick={(e) => {
                          e.stopPropagation()
                          toggleHidden(index)
                        }}
                      >
                        <EyeOffIcon class="w-3.5 h-3.5" />
                      </button>
                    {/if}

                    {#if isFavorite(char)}
                      <div class="absolute top-2 right-2 z-10 flex gap-1 pointer-events-none">
                        <div class="p-1 rounded-full bg-black/40 backdrop-blur-sm text-yellow-400">
                          <StarIcon class="w-3 h-3" fill="currentColor" />
                        </div>
                      </div>
                    {/if}
                  </div>
                {/if}
              {/each}
            </div>
          {/each}
        </div>
        {#if visibleCount < displayItems.length}
          <div bind:this={sentinelEl} class="w-full h-10 flex items-center justify-center py-4">
            <div class="w-6 h-6 border-2 border-textcolor2/30 border-t-textcolor2 rounded-full animate-spin"></div>
          </div>
        {/if}
      {:else}
        <div class="text-textcolor2 text-center py-12">
          {#if searchQuery.trim()}
            No characters found matching "{searchQuery}".
          {:else if showHiddenOnly && showFavoritesOnly}
            No hidden favorite characters.
          {:else if showHiddenOnly}
            No hidden characters. Hide a character from the main screen to see it here.
          {:else if showFavoritesOnly}
            No favorite characters yet. Long-press or right-click a character to add it.
          {:else}
            No characters yet. Click "Get More" to browse the {language.hub}.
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
  {#if characterStore.characters?.[contextMenu.index]}
    {@const char = characterStore.characters[contextMenu.index]}
    <div
      class="fixed z-50 min-w-[180px] rounded-lg border border-borderc/20 bg-darkbg shadow-xl py-1 text-sm select-none"
      style="left: {Math.min(contextMenu.x, window.innerWidth - 200)}px; top: {Math.min(contextMenu.y, window.innerHeight - 160)}px;"
      role="menu"
      tabindex="-1"
    >
      <button
        class="w-full px-4 py-2 text-left flex items-center gap-2 hover:bg-selected/50 transition-colors text-textcolor"
        role="menuitem"
        onclick={(e) => { e.stopPropagation(); toggleFavorite(contextMenu!.index); closeContextMenu() }}
      >
        <StarIcon class="w-4 h-4" fill={isFavorite(char) ? 'currentColor' : 'none'} />
        {isFavorite(char) ? 'Remove from Favorites' : 'Add to Favorites'}
      </button>
      <button
        class="w-full px-4 py-2 text-left flex items-center gap-2 hover:bg-selected/50 transition-colors text-textcolor"
        role="menuitem"
        onclick={(e) => { e.stopPropagation(); toggleHidden(contextMenu!.index); closeContextMenu() }}
      >
        {#if isHidden(char)}
          <EyeIcon class="w-4 h-4" />
          Unhide
        {:else}
          <EyeOffIcon class="w-4 h-4" />
          Hide
        {/if}
      </button>
    </div>
  {/if}
{/if}
