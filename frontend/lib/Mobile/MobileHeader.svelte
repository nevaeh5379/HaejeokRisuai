<script lang="ts">
    import {
        ArrowLeft,
        MenuIcon,
        SearchIcon,
        XIcon,
        GlobeIcon,
        SparklesIcon,
        UserIcon,
        SplitIcon,
        BookmarkCheckIcon,
        PlusIcon,
        DownloadIcon,
        RotateCcwIcon,
        SlidersHorizontalIcon,
        PackageIcon
    } from "@lucide/svelte";
    import * as m from "src/paraglide/messages";
    
import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { loadChatMessages } from "src/ts/storage/sql/messagePersistence";
import { deleteChatMessages } from "src/ts/storage/sql/messagePersistence";
    import {
        MobileGUIStack,
        MobileSearch,
        selectedCharID,
        SettingsMenuIndex,
        MobileSideBar,
        messageSearchOpen,
        openPersonaList,
        openPresetList,
        bookmarkListOpen,
        alertStore,
        openMobileSettingsPage,
        mobileBotTargetStore
    } from "src/ts/core/stores.svelte";
    import { displayController } from "src/ts/chatRender";
    import { mobileSettingsReturnChar } from "src/ts/character/stores.svelte";
    import { isTauriMacOS } from "src/ts/core/platform";
    import { windowDragRegion } from "src/ts/desktop/nativeWindowChrome";
    import { preloadChatSidebarPanel } from '../SideBars/sidebarPanelLoaders';
    import { getCharImage } from "src/ts/character/image";
    import { changeChatTo } from "src/ts/core/globalApi.svelte";
    import { alertConfirm, alertNormal, alertInput } from "src/ts/gui/alert";
    import { downloadRisuHub } from "src/ts/character/cards/hub";
    import ModuleChatMenu from '../Setting/Pages/Module/ModuleChatMenu.svelte';

    let chatQuickMenuOpen = $state(false);
    let openModuleMenu = $state(false);

    const activeCharQuery = createSqlQuery({
        domains: ["character"],
        query: async () => {
            const chaId = activeSelection.chaId;
            if (!chaId) return null;
            const sql = await getSqlStorage();
            const total = await sql.character.count();
            if (total === 0) return null;
            const items = await sql.character.list({ offset: 0, limit: total });
            return items.find((item) => item.chaId === chaId) ?? null;
        },
    });
    const currentChar = $derived(activeCharQuery.data);
    const personaQuery = createSqlQuery({
        domains: ["persona"],
        query: async () => {
            const sql = await getSqlStorage();
            const active = await sql.persona.active.get();
            return active
                ? await active.get()
                : (await sql.persona.list({ offset: 0, limit: 1 }, "name", "icon", "personaPrompt", "note", "largePortrait"))[0] ?? null;
        },
    });
    const presetQuery = createSqlQuery({
        domains: ["preset"],
        query: async () => {
            const sql = await getSqlStorage();
            const active = await sql.preset.active.get();
            if (active) {
                return {
                    ...(await sql.preset.read(active.id, "name", "aiModel")),
                    id: active.id,
                };
            }
            const first = await sql.preset.list({ offset: 0, limit: 1 });
            if (first.length === 0) return null;
            const firstId = first[0].id;
            return {
                ...(await sql.preset.read(firstId, "name", "aiModel")),
                id: firstId,
            };
        },
    });

    let activePersonaIcon = $derived(personaQuery.data?.icon ?? '');
    let activePersonaName = $derived(personaQuery.data?.name ?? 'User');

    let currentPresetName = $derived(
        presetQuery.data?.name ||
        presetQuery.data?.aiModel ||
        ''
    );

    /**
     * Resolves titles for primary mobile settings menu entries.
     * 기본 모바일 설정 메뉴 항목의 제목을 반환함.
     *
     * @param index - Settings menu index. 설정 메뉴 인덱스.
     * @returns Matching title or null. 일치하는 제목 또는 null.
     */
    function getPrimarySettingsTitle(index: number): string | null {
        switch (index) {
            case 0: return `${m.data()} & ${m.backup()}`;
            case 1: return m.modelSettings();
            case 2: return m.mediaSettings();
            case 3: return m.display();
            case 4: return m.plugin();
            default: return null;
        }
    }

    /**
     * Resolves titles for secondary mobile settings menu entries.
     * 보조 모바일 설정 메뉴 항목의 제목을 반환함.
     *
     * @param index - Settings menu index. 설정 메뉴 인덱스.
     * @returns Matching title or null. 일치하는 제목 또는 null.
     */
    function getSecondarySettingsTitle(index: number): string | null {
        switch (index) {
            case 6: return m.advancedSettings();
            case 7: return m.community();
            case 8: return m.globalLoreBook();
            case 9: return m.globalRegexScript();
            case 10: return m.language();
            case 11: return m.accessibility();
            default: return null;
        }
    }

    /**
     * Resolves titles for tertiary mobile settings menu entries.
     * 세부 모바일 설정 메뉴 항목의 제목을 반환함.
     *
     * @param index - Settings menu index. 설정 메뉴 인덱스.
     * @returns Matching title or null. 일치하는 제목 또는 null.
     */
    function getTertiarySettingsTitle(index: number): string | null {
        switch (index) {
            case 12: return m.persona();
            case 13: return m.promptTemplate();
            case 14: return m.modules();
            case 15: return m.hotkey();
            case 18: return m.prompt();
            case 19: return m.longTermMemory();
            case 20: return m.mcp();
            case 77: return m.supporterThanks();
            default: return null;
        }
    }

    let settingsMenuTitle = $derived.by(() => {
        if (($SettingsMenuIndex === 1 || $SettingsMenuIndex === 2 || $SettingsMenuIndex === 18) && $mobileBotTargetStore?.title) {
            return $mobileBotTargetStore.title;
        }
        return getPrimarySettingsTitle($SettingsMenuIndex)
            ?? getSecondarySettingsTitle($SettingsMenuIndex)
            ?? getTertiarySettingsTitle($SettingsMenuIndex)
            ?? m.settings();
    });

    let sidebarTitle = $derived.by(() => {
        switch ($MobileSideBar) {
            case 1: return m.Chat() || "Chat Sessions";
            case 2: return m.character() || "Character";
            case 3: return "Dev Tools";
            case 4: return "BTW";
            case 6: return m.promptTemplate() || "Toggles";
            default: return m.menu();
        }
    });

    async function handleNewChat() {
        chatQuickMenuOpen = false;
        const chaId = activeSelection.chaId;
        if (!chaId) return;
        try {
            const sql = await getSqlStorage();
            const count = await sql.chat.count(chaId);
            const created = await sql.chat.create(
                chaId,
                `Chat ${count + 1}`,
            );
            await sql.chat.move(created.id, 0);
            await changeChatTo(created.id);
            alertNormal("New chat started");
        } catch (error) {
            console.error("[MobileHeader] Failed to create chat:", error);
        }
    }

    function handleBranchGraph() {
        chatQuickMenuOpen = false;
        const chatId = activeSelection.chatId;
        if (!chatId) return;
        alertStore.set({
            type: "branches",
            msg: chatId
        });
    }

    async function handleResetChat() {
        chatQuickMenuOpen = false;
        const chatId = activeSelection.chatId;
        if (!chatId) return;
        if (await alertConfirm("Clear all messages in current chat?")) {
            const sql = await getSqlStorage();
            const messages = await loadChatMessages(sql, chatId);
            await deleteChatMessages(
                chatId,
                messages.flatMap((message) =>
                    message.chatId ? [message.chatId] : [],
                ),
            );
            displayController.reload();
        }
    }

    async function handleExportChat() {
        chatQuickMenuOpen = false;
        const chatId = activeSelection.chatId;
        if (!chatId) return;
        const { exportChatInteractive } = await import('src/ts/haejeok/utils/chat/export');
        await exportChatInteractive(chatId);
    }

    async function handleImportRealmByUrl() {
        const input = await alertInput('Input Realm URL or ID');
        if (!input) return;
        let id = input;
        if (input.startsWith('http')) {
            try {
                const url = new URL(input);
                id = url.searchParams.get("realm") ?? url.searchParams.get("code") ?? input.split("/").at(-1) ?? input;
            } catch {
                id = input;
            }
        }
        await downloadRisuHub(id);
    }

    function handleGoGlobalModules() {
        chatQuickMenuOpen = false;
        openMobileSettingsPage(14, $selectedCharID, $MobileSideBar);
    }
</script>

<header
    class="w-full px-3 pb-2 border-b border-darkborderc bg-darkbg/95 backdrop-blur-md flex items-center justify-between gap-2 shrink-0 z-30 select-none shadow-xs"
    class:pt-[max(env(safe-area-inset-top),0.5rem)]={!isTauriMacOS}
    class:pt-9={isTauriMacOS}
    data-tauri-drag-region={isTauriMacOS ? 'true' : undefined}
    use:windowDragRegion={{ windowsOnly: true, selfOnly: true }}
>
    <!-- ================= 1. IN CHAT SIDEBAR OPEN ================= -->
    {#if $selectedCharID !== -1 && $MobileSideBar > 0}
        <div class="flex items-center gap-2 min-w-0 flex-1">
            <button
                onclick={() => { MobileSideBar.set(0); }}
                class="p-2 -ml-1 rounded-xl text-textcolor2 hover:text-textcolor hover:bg-darkbutton transition-colors cursor-pointer shrink-0"
                aria-label="Back to chat"
            >
                <ArrowLeft size={20} />
            </button>
            <div class="flex flex-col min-w-0">
                <span class="font-bold text-base text-textcolor truncate">{sidebarTitle}</span>
                {#if currentChar}
                    <span class="text-[11px] text-textcolor2 truncate">{currentChar.name}</span>
                {/if}
            </div>
        </div>

        <div class="flex items-center gap-1 shrink-0">
            {#if $MobileSideBar === 1}
                <button
                    onclick={handleNewChat}
                    class="p-2 rounded-xl text-textcolor2 hover:text-textcolor hover:bg-darkbutton transition-colors"
                    title="New Chat"
                >
                    <PlusIcon size={18} />
                </button>
                <button
                    onclick={() => { bookmarkListOpen.set(true); }}
                    class="p-2 rounded-xl text-textcolor2 hover:text-textcolor hover:bg-darkbutton transition-colors"
                    title="Bookmarks"
                >
                    <BookmarkCheckIcon size={18} />
                </button>
            {/if}
        </div>

    <!-- ================= 2. IN ACTIVE CHAT ================= -->
    {:else if $selectedCharID !== -1}
        <!-- Left: Back Button & Character Avatar -->
        <div class="flex items-center gap-2 min-w-0 flex-1">
            <button
                onclick={() => { selectedCharID.set(-1); }}
                class="p-2 -ml-1 rounded-xl text-textcolor2 hover:text-textcolor hover:bg-darkbutton transition-colors cursor-pointer shrink-0"
                aria-label="Back to character list"
            >
                <ArrowLeft size={20} />
            </button>

            <!-- Character Avatar Thumbnail -->
            <div class="relative w-8 h-8 rounded-full overflow-hidden bg-bgcolor border border-darkborderc shrink-0 flex items-center justify-center">
                {#if currentChar?.image}
                    {#await getCharImage(currentChar.image, 'css', { thumbnail: true })}
                        <div class="w-full h-full bg-darkbg animate-pulse"></div>
                    {:then im}
                        <div class="w-full h-full bg-cover bg-center" style={im}></div>
                    {/await}
                {:else}
                    <UserIcon size={16} class="text-textcolor2" />
                {/if}
            </div>

            <!-- Character Name & Active Subtitle -->
            <div class="flex flex-col min-w-0 flex-1">
                <span class="font-bold text-sm text-textcolor truncate leading-tight">{currentChar?.name || "RisuAI"}</span>
                <span class="text-[10px] text-textcolor2 truncate mt-0.5">{currentPresetName || "Chat"}</span>
            </div>
        </div>

        <!-- Right: Actions (Persona Switcher, Quick Menu, Sidebar Toggle) -->
        <div class="flex items-center gap-1 shrink-0">
            <!-- Quick Persona Switcher Icon -->
            <button
                onclick={() => { openPersonaList.set(true); }}
                class="relative p-1 rounded-full border border-darkborderc hover:border-selected transition-colors shrink-0"
                title={`${m.persona() || 'Persona'}: ${activePersonaName}`}
                aria-label="Switch persona"
            >
                <div class="w-6 h-6 rounded-full overflow-hidden bg-darkbg flex items-center justify-center">
                    {#if activePersonaIcon}
                        {#await getCharImage(activePersonaIcon, 'css', { thumbnail: true })}
                            <div class="w-full h-full bg-darkbg animate-pulse"></div>
                        {:then im}
                            <div class="w-full h-full bg-cover bg-center" style={im}></div>
                        {/await}
                    {:else}
                        <UserIcon size={14} class="text-textcolor2" />
                    {/if}
                </div>
            </button>

            <!-- Quick Actions Dropdown Button -->
            <div class="relative">
                <button
                    onclick={() => { chatQuickMenuOpen = !chatQuickMenuOpen; }}
                    class="p-2 rounded-xl text-textcolor2 hover:text-textcolor hover:bg-darkbutton transition-colors"
                    aria-label="Chat quick menu"
                >
                    <SparklesIcon size={18} />
                </button>

                {#if chatQuickMenuOpen}
                    <button
                        type="button"
                        tabindex="-1"
                        class="fixed inset-0 z-40 bg-transparent cursor-default"
                        onclick={() => { chatQuickMenuOpen = false; }}
                        aria-label="Close menu"
                    ></button>

                    <div class="absolute right-0 top-10 z-50 bg-darkbg border border-darkborderc rounded-2xl p-1.5 shadow-2xl min-w-[190px] flex flex-col gap-0.5 backdrop-blur-md">
                        <button
                            onclick={handleNewChat}
                            class="flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium text-textcolor hover:bg-darkbutton transition-colors"
                        >
                            <PlusIcon size={15} class="text-selected" />
                            <span>New Chat</span>
                        </button>
                        <button
                            onclick={handleBranchGraph}
                            class="flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium text-textcolor hover:bg-darkbutton transition-colors"
                        >
                            <SplitIcon size={15} class="text-blue-400" />
                            <span>Chat Branches</span>
                        </button>
                        <button
                            onclick={() => { chatQuickMenuOpen = false; bookmarkListOpen.set(true); }}
                            class="flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium text-textcolor hover:bg-darkbutton transition-colors"
                        >
                            <BookmarkCheckIcon size={15} class="text-emerald-400" />
                            <span>Bookmarks</span>
                        </button>
                        <button
                            onclick={() => { chatQuickMenuOpen = false; messageSearchOpen.set(true); }}
                            class="flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium text-textcolor hover:bg-darkbutton transition-colors"
                        >
                            <SearchIcon size={15} class="text-purple-400" />
                            <span>{m.search() || "Search Messages"}</span>
                        </button>
                        <button
                            onclick={() => { chatQuickMenuOpen = false; openPresetList.set(true); }}
                            class="flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium text-textcolor hover:bg-darkbutton transition-colors"
                        >
                            <SlidersHorizontalIcon size={15} class="text-amber-400" />
                            <span>Bot Presets</span>
                        </button>
                        <button
                            onclick={() => { chatQuickMenuOpen = false; openPersonaList.set(true); }}
                            class="flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium text-textcolor hover:bg-darkbutton transition-colors"
                        >
                            <UserIcon size={15} class="text-teal-400" />
                            <span>{m.persona() || "Switch Persona"}</span>
                        </button>
                        <button
                            onclick={() => { chatQuickMenuOpen = false; openModuleMenu = true; }}
                            class="flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium text-textcolor hover:bg-darkbutton transition-colors"
                        >
                            <PackageIcon size={15} class="text-orange-400" />
                            <span>대화 모듈</span>
                        </button>
                        <button
                            onclick={handleGoGlobalModules}
                            class="flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium text-textcolor hover:bg-darkbutton transition-colors"
                        >
                            <GlobeIcon size={15} class="text-blue-400" />
                            <span>전역 모듈 (설정)</span>
                        </button>
                        <div class="my-1 border-t border-darkborderc/50"></div>
                        <button
                            onclick={handleExportChat}
                            class="flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium text-textcolor hover:bg-darkbutton transition-colors"
                        >
                            <DownloadIcon size={15} class="text-textcolor2" />
                            <span>{m.export() || "Export Chat"}</span>
                        </button>
                        <button
                            onclick={handleResetChat}
                            class="flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium text-draculared hover:bg-draculared/10 transition-colors"
                        >
                            <RotateCcwIcon size={15} />
                            <span>{m.reset() || "Clear Chat"}</span>
                        </button>
                    </div>
                {/if}
            </div>

            <!-- Sidebar Hamburger Menu Button -->
            <button
                onpointerdown={() => void preloadChatSidebarPanel()}
                onclick={() => { MobileSideBar.set(1); }}
                class="p-2 rounded-xl text-textcolor2 hover:text-textcolor hover:bg-darkbutton transition-colors"
                aria-label="Open sidebar"
            >
                <MenuIcon size={20} />
            </button>
        </div>

    <!-- ================= 3. SETTINGS STACK (STACK === 2) ================= -->
    {:else if $MobileGUIStack === 2}
        <div class="flex items-center gap-2 min-w-0 flex-1">
            {#if $SettingsMenuIndex > -1 || mobileSettingsReturnChar.value}
                <button
                    onclick={() => {
                        mobileBotTargetStore.set(null);
                        if (mobileSettingsReturnChar.value) {
                            const ret = mobileSettingsReturnChar.value;
                            mobileSettingsReturnChar.value = null;
                            SettingsMenuIndex.set(-1);
                            selectedCharID.set(ret.charId);
                            MobileSideBar.set(ret.sideBar ?? 0);
                            return;
                        }
                        SettingsMenuIndex.set(-1);
                    }}
                    class="p-2 -ml-1 rounded-xl text-textcolor2 hover:text-textcolor hover:bg-darkbutton transition-colors cursor-pointer shrink-0"
                    aria-label="Back"
                >
                    <ArrowLeft size={20} />
                </button>
            {/if}
            <h1 class="font-bold text-base text-textcolor truncate m-0">
                {$SettingsMenuIndex === -1 ? (m.settings() || "Settings") : settingsMenuTitle}
            </h1>
        </div>

    <!-- ================= 4. CHARACTERS LIST STACK (STACK === 1) ================= -->
    {:else if $MobileGUIStack === 1}
        <!-- Search Input with Clear Button -->
        <div class="relative flex-1 flex items-center min-w-0">
            <div class="absolute inset-y-0 left-3 flex items-center pointer-events-none text-textcolor2">
                <SearchIcon size={16} />
            </div>
            <input
                placeholder={`${m.search() || 'Search'}...`}
                bind:value={$MobileSearch}
                class="w-full h-10 pl-9 pr-9 rounded-2xl bg-darkbutton/60 border border-darkborderc text-textcolor placeholder-textcolor2/70 text-xs focus:outline-none focus:border-selected focus:ring-1 focus:ring-selected/40 transition-colors"
            />
            {#if $MobileSearch}
                <button
                    onclick={() => { $MobileSearch = ''; }}
                    class="absolute inset-y-0 right-2.5 flex items-center text-textcolor2 hover:text-textcolor p-1"
                    aria-label="Clear search"
                >
                    <XIcon size={14} />
                </button>
            {/if}
        </div>

        <!-- Quick Persona Switcher & Message Search -->
        <div class="flex items-center gap-1 shrink-0">
            <button
                onclick={() => { messageSearchOpen.set(true); }}
                class="p-2 rounded-xl text-textcolor2 hover:text-textcolor hover:bg-darkbutton transition-colors"
                title={m.search() || "Search"}
                aria-label="Search all messages"
            >
                <SearchIcon size={18} />
            </button>

            <!-- Persona Avatar shortcut -->
            <button
                onclick={() => { openPersonaList.set(true); }}
                class="relative p-1 rounded-full border border-darkborderc hover:border-selected transition-colors"
                title={`${m.persona() || 'Persona'}: ${activePersonaName}`}
                aria-label="Switch persona"
            >
                <div class="w-7 h-7 rounded-full overflow-hidden bg-darkbg flex items-center justify-center">
                    {#if activePersonaIcon}
                        {#await getCharImage(activePersonaIcon, 'css', { thumbnail: true })}
                            <div class="w-full h-full bg-darkbg animate-pulse"></div>
                        {:then im}
                            <div class="w-full h-full bg-cover bg-center" style={im}></div>
                        {/await}
                    {:else}
                        <UserIcon size={16} class="text-textcolor2" />
                    {/if}
                </div>
            </button>
        </div>

    <!-- ================= 5. RISUREALM STACK (STACK === 0) ================= -->
    {:else}
        <div class="flex items-center gap-2 min-w-0">
            <div class="w-7 h-7 rounded-xl bg-purple-500/20 text-purple-400 flex items-center justify-center">
                <GlobeIcon size={16} />
            </div>
            <span class="font-bold text-base text-textcolor">RisuRealm</span>
        </div>

        <div class="flex items-center gap-1.5">
            <button
                onclick={handleImportRealmByUrl}
                class="px-2.5 py-1 rounded-xl bg-darkbutton border border-darkborderc text-xs font-semibold text-textcolor hover:bg-selected transition-colors"
            >
                Import URL
            </button>
        </div>
    {/if}
</header>

{#if openModuleMenu}
    <div class="fixed inset-0 z-50">
        <ModuleChatMenu close={() => { openModuleMenu = false; }} />
    </div>
{/if}
