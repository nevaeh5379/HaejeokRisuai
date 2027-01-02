<script lang="ts">
    import { v4 } from "uuid";
    import { selectedCharID, MobileSideBar, alertStore, openPersonaList, openPresetList } from 'src/ts/core/stores.svelte';

    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import type { ChatFolder } from "@risuai/protocol/domain/database.ts";
    import type { SqlChatListItem } from "@risuai/storage-core/sqlStorage";
    import { persistNewChatMessages } from 'src/ts/storage/sql/messagePersistence';
    import {
        PlusIcon,
        SearchIcon,
        XIcon,
        MessageSquareIcon,
        MoreVerticalIcon,
        PencilIcon,
        CopyIcon,
        SplitIcon,
        DownloadIcon,
        TrashIcon,
        FolderIcon,
        FolderPlusIcon,
        ChevronDownIcon,
        ChevronRightIcon,
        HardDriveUploadIcon,
        SlidersHorizontalIcon,
        UserIcon,
    } from "@lucide/svelte";
    import { alertConfirm, alertInput, alertNormal, alertSelect } from "src/ts/gui/alert";
    import * as m from "src/paraglide/messages";
    import { changeChatTo } from "src/ts/core/globalApi.svelte";
    import { pruneChatTargets } from "src/ts/chat/chatTabs.svelte";
    import { importChat, exportAllChats, duplicateChat } from "src/ts/process/chat/io";
    import { getCharImage } from "src/ts/character/image";

    /** Group metadata is read in addition to the standard character fields. */
    type ActiveCharacterInfo = { type?: string; characters?: string[] };
    const activeCharacterQuery = createSqlQuery({
        domains: ["character"],
        query: async (): Promise<ActiveCharacterInfo | null> => {
            const chaId = activeSelection.chaId;
            if (!chaId) return null;
            const sql = await getSqlStorage();
            try {
                const fields = await sql.character.read(chaId, "type");
                return { type: fields.type };
            } catch {
                const total = await sql.character.count();
                if (total === 0) return null;
                const items = await sql.character.list({ offset: 0, limit: total });
                const item = items.find((row) => row.chaId === chaId);
                return item ? { type: item.type } : null;
            }
        },
    });
    let groupChar = $derived(activeCharacterQuery.data ?? null);

    const personaQuery = createSqlQuery({
        domains: ["persona"],
        query: async () => {
            const sql = await getSqlStorage();
            const active = await sql.persona.active.get();
            return active
                ? await active.get()
                : (await sql.persona.list(
                    { offset: 0, limit: 1 },
                    "name",
                    "icon",
                    "personaPrompt",
                    "note",
                    "largePortrait",
                ))[0] ?? null;
        },
    });
    const presetQuery = createSqlQuery({
        domains: ["preset"],
        query: async () => {
            const sql = await getSqlStorage();
            const active = await sql.preset.active.get();
            if (active) {
                const fields = await active.get("name", "aiModel");
                return { ...fields, id: active.id };
            }
            const first = await sql.preset.list({ offset: 0, limit: 1 });
            if (first.length === 0) return null;
            const fields = await sql.preset.read(first[0].id, "name", "aiModel");
            return { ...fields, id: first[0].id };
        },
    });
    const chatsQuery = createSqlQuery({
        domains: ["chat", "character"],
        query: async (): Promise<SqlChatListItem[]> => {
            const chaId = activeSelection.chaId;
            if (!chaId) return [];
            const sql = await getSqlStorage();
            return sql.chat.list(chaId);
        },
    });
    const chatFoldersQuery = createSqlQuery({
        domains: ["chat", "character"],
        query: async (): Promise<ChatFolder[]> => {
            const chaId = activeSelection.chaId;
            if (!chaId) return [];
            const sql = await getSqlStorage();
            return sql.chat.folder.list(chaId);
        },
    });

    const FOLDER_COLOR_HEX: Record<string, string> = {
        red: "#ef4444",
        green: "#22c55e",
        blue: "#3b82f6",
        yellow: "#eab308",
        indigo: "#6366f1",
        purple: "#a855f7",
        pink: "#ec4899",
        default: "#3b82f6",
    };

    /**
     * Resolves a folder color token or CSS color string to a display dot color.
     * 폴더 색상 토큰이나 CSS 색상 문자열을 표시용 점 색상으로 변환함.
     *
     * @param color - Stored folder color token or hex color. 저장된 폴더 색상 토큰 또는 hex 색상.
     * @returns CSS color value. CSS 색상 문자열.
     */
    function resolveFolderDotColor(color?: string): string {
        if (!color) return "#3b82f6";
        return FOLDER_COLOR_HEX[color] ?? color;
    }

    let searchQuery = $state("");
    let selectedFolderFilter = $state<string>("all"); // 'all', 'none', or folder.id
    let collapsedFolders = $state<Record<string, boolean>>({});
    let activeActionChat = $state<{ chat: SqlChatListItem; index: number } | null>(null);
    let activeFolderAction = $state<{ folder: ChatFolder; index: number } | null>(null);

    let activePersonaIcon = $derived(personaQuery.data?.icon ?? '');
    let activePersonaName = $derived(personaQuery.data?.name ?? 'User');
    let currentPresetName = $derived(
        presetQuery.data?.name ||
        presetQuery.data?.aiModel ||
        'Default Model'
    );

    let folders = $derived<ChatFolder[]>(chatFoldersQuery.data ?? []);
    let validFolderIds = $derived(new Set(folders.map((folder) => folder.id)));
    let chats = $derived<SqlChatListItem[]>(chatsQuery.data ?? []);
    let currentChatIndex = $derived(
        activeSelection.chatId
            ? chats.findIndex((chat) => chat.id === activeSelection.chatId)
            : -1
    );

    let normalizedSearch = $derived(searchQuery.trim().toLowerCase());

    // Filtered chats list
    let filteredChats = $derived.by(() => {
        if (!activeSelection.chaId) return [];
        return chats.map((chat, index) => ({ chat, index })).filter(({ chat }) => {
            if (normalizedSearch) {
                if (!(chat.name || "").toLowerCase().includes(normalizedSearch)) {
                    return false;
                }
            }
            if (selectedFolderFilter !== "all") {
                if (selectedFolderFilter === "none") {
                    if (chat.folderId && validFolderIds.has(chat.folderId)) return false;
                } else if (chat.folderId !== selectedFolderFilter) {
                    return false;
                }
            }
            return true;
        });
    });

    // Group chats into folders for accordion view
    let unassignedChats = $derived(
        filteredChats.filter(
            ({ chat }) => !chat.folderId || !validFolderIds.has(chat.folderId),
        ),
    );

    function getChatsInFolder(folderId: string) {
        return filteredChats.filter(({ chat }) => chat.folderId === folderId);
    }

    function isFolderCollapsed(folder: ChatFolder): boolean {
        return collapsedFolders[folder.id] ?? folder.folded;
    }

    async function toggleFolderCollapse(folder: ChatFolder) {
        const nextFolded = !isFolderCollapsed(folder);
        collapsedFolders[folder.id] = nextFolded;
        const chaId = activeSelection.chaId;
        if (!chaId) return;
        const sql = await getSqlStorage();
        await sql.chat.folder.update(chaId, folder.id, { folded: nextFolded });
    }

    async function handleStartNewChat() {
        const chaId = activeSelection.chaId;
        if (!chaId) return;
        const sql = await getSqlStorage();
        const len = chats.length;
        const chat = await sql.chat.create(chaId, `New Chat ${len + 1}`, 0);
        const targetFolderId =
            selectedFolderFilter !== "all" && selectedFolderFilter !== "none"
                ? selectedFolderFilter
                : undefined;
        if (chat.id && targetFolderId) {
            await sql.chat.update(chat.id, { folderId: targetFolderId });
        }

        if (groupChar?.type === "group" && groupChar.characters) {
            const memberIds = groupChar.characters;
            const docs = await sql.character.readMany(memberIds, ["firstMessage"]);
            const firstMessages = new Map(
                docs.map((d) => [d.chaId, d.firstMessage]),
            );
            const initialMessages = memberIds.map((c) => ({
                chatId: v4(),
                illustrations: [],
                saying: c,
                role: "char" as const,
                data: firstMessages.get(c) ?? "",
                time: Date.now(),
                generationInfo: {},
                promptInfo: {},
                name: "",
                otherUser: false,
                disabled: false,
                isComment: false,
            }));
            if (chat.id) {
                await persistNewChatMessages(chaId, chat.id, initialMessages);
            }
        }

        await changeChatTo(0);
        $MobileSideBar = 0; // Return to chat immediately!
    }

    function handleSelectChat(chatIndex: number) {
        void changeChatTo(chatIndex);
        $MobileSideBar = 0; // Return to chat!
    }

    async function handleRenameChat(chat: SqlChatListItem) {
        activeActionChat = null;
        if (!chat.id) return;
        const newName = await alertInput(m.name() || "Rename Chat", undefined, chat.name || "Chat");
        if (!newName || !newName.trim()) return;
        const sql = await getSqlStorage();
        await sql.chat.update(chat.id, { name: newName.trim() });
    }

    async function handleDuplicateChat(chatIndex: number) {
        activeActionChat = null;
        if (!activeSelection.chaId) return;
        const duplicated = await duplicateChat($selectedCharID, chatIndex);
        if (duplicated) {
            alertNormal("Chat duplicated");
        }
    }

    function handleBranchGraph(chat: SqlChatListItem) {
        activeActionChat = null;
        if (!chat.id) return;
        alertStore.set({
            type: "branches",
            msg: chat.id
        });
    }

    async function handleExportSingleChat(chatIndex: number) {
        activeActionChat = null;
        const chatId = chats[chatIndex]?.id;
        if (!chatId) return;
        const { exportChatInteractive } = await import("src/ts/haejeok/utils/chat/export");
        await exportChatInteractive(chatId);
    }

    async function handleDeleteChat(chat: SqlChatListItem) {
        activeActionChat = null;
        if (!chat.id) return;
        if (chats.length <= 1) {
            alertNormal("There must be at least one chat");
            return;
        }
        const chatName = chat.name || "Chat";
        if (!await alertConfirm(`Delete this chat? (${chatName})`)) return;
        const currentIndex = chats.findIndex((item) => item.id === chat.id);
        if (currentIndex === -1) return;
        if (chats.length <= 1) {
            alertNormal("There must be at least one chat");
            return;
        }
        const isDeletingCurrent = chat.id === activeSelection.chatId;
        const sql = await getSqlStorage();
        await sql.chat.delete(chat.id);
        // Keep chat tabs consistent with the store: a tab that still
        // referenced the deleted chat would deadlock the chat screen on
        // its loading gate once activated.
        pruneChatTargets(chat.id);
        if (isDeletingCurrent) {
            await changeChatTo(Math.max(0, currentIndex - 1));
        }
    }

    /**
     * Prompts the user to move a chat into a folder or back to root.
     * 채팅을 특정 폴더나 루트로 이동하도록 사용자에게 선택을 요청함.
     *
     * @param chatIndex - Zero-based index of the chat in `chats`. `chats` 내 채팅의 0-기반 인덱스.
     */
    async function handleMoveToFolder(chatIndex: number) {
        activeActionChat = null;
        const chat = chats.at(chatIndex);
        if (!chat?.id) return;

        const options: string[] = [
            "(None / Root)",
            ...folders.map((f) => f.name || "Folder"),
        ];
        const res = await alertSelect(options, "Select Folder");
        const sel = parseInt(res, 10);
        if (isNaN(sel) || sel < 0) return;

        const sql = await getSqlStorage();
        if (sel === 0) {
            await sql.chat.update(chat.id, { folderId: null });
        } else {
            const folder = folders.at(sel - 1);
            if (folder) {
                await sql.chat.update(chat.id, { folderId: folder.id });
            }
        }
        chatsQuery.refresh();
    }

    /**
     * Prompts for a folder name and creates a new chat folder for the active character.
     * 폴더 이름을 입력받아 현재 캐릭터에 새 채팅 폴더를 생성함.
     */
    async function handleCreateNewFolder() {
        const chaId = activeSelection.chaId;
        if (!chaId) return;
        const name = await alertInput("Create New Folder", undefined, "New Folder");
        if (!name || !name.trim()) return;

        const sql = await getSqlStorage();
        await sql.chat.folder.create(chaId, name.trim());
        chatFoldersQuery.refresh();
    }

    /**
     * Prompts for a new name and updates the target chat folder.
     * 새 이름을 입력받아 대상 채팅 폴더의 이름을 변경함.
     *
     * @param folderId - Target folder ID. 대상 폴더 ID.
     * @param currentName - Current display name of the folder. 폴더의 현재 표시 이름.
     */
    async function handleRenameFolder(folderId: string, currentName: string) {
        activeFolderAction = null;
        const chaId = activeSelection.chaId;
        if (!chaId) return;
        const newName = await alertInput("Rename Folder", undefined, currentName);
        if (newName && newName.trim()) {
            const sql = await getSqlStorage();
            await sql.chat.folder.update(chaId, folderId, { name: newName.trim() });
            chatFoldersQuery.refresh();
        }
    }

    /**
     * Confirms and deletes a chat folder, moving its chats back to root.
     * 확인 후 채팅 폴더를 삭제하고 내부 채팅을 루트로 되돌림.
     *
     * @param folderId - Target folder ID. 대상 폴더 ID.
     * @param folderName - Display name shown in the confirmation prompt. 확인 창에 표시할 폴더 이름.
     */
    async function handleDeleteFolder(folderId: string, folderName: string) {
        activeFolderAction = null;
        const chaId = activeSelection.chaId;
        if (!chaId) return;
        if (await alertConfirm(`Delete folder "${folderName}"? (Chats inside will move to root)`)) {
            const sql = await getSqlStorage();
            await sql.chat.folder.delete(chaId, folderId);
            if (selectedFolderFilter === folderId) {
                selectedFolderFilter = "all";
            }
            chatFoldersQuery.refresh();
            chatsQuery.refresh();
        }
    }
</script>

<div class="w-full h-full flex flex-col bg-bgcolor text-textcolor overflow-hidden select-none">
    <!-- Top Action Bar & Search -->
    <div class="px-3 py-2.5 border-b border-darkborderc/60 bg-darkbg/50 backdrop-blur-sm flex flex-col gap-2 shrink-0 z-10">
        <!-- Main Primary Button: New Chat -->
        <div class="flex items-center gap-2">
            <button
                onclick={handleStartNewChat}
                class="flex-1 py-2.5 px-4 rounded-2xl bg-selected hover:bg-selected/90 text-white font-bold text-xs flex items-center justify-center gap-2 shadow-sm transition-all active:scale-[0.98]"
            >
                <PlusIcon size={16} />
                <span>{m.newChat() || "New Chat"}</span>
            </button>

            <button
                onclick={() => void handleCreateNewFolder()}
                class="p-2.5 rounded-2xl bg-darkbutton border border-darkborderc hover:border-selected text-textcolor2 hover:text-textcolor transition-colors flex items-center justify-center shrink-0"
                title="Create Folder"
                aria-label="Create Folder"
            >
                <FolderPlusIcon size={16} />
            </button>

            <button
                onclick={importChat}
                class="p-2.5 rounded-2xl bg-darkbutton border border-darkborderc hover:border-selected text-textcolor2 hover:text-textcolor transition-colors flex items-center justify-center shrink-0"
                title="Import Chat"
                aria-label="Import Chat"
            >
                <HardDriveUploadIcon size={16} />
            </button>

            <button
                onclick={exportAllChats}
                class="p-2.5 rounded-2xl bg-darkbutton border border-darkborderc hover:border-selected text-textcolor2 hover:text-textcolor transition-colors flex items-center justify-center shrink-0"
                title="Export All Chats"
                aria-label="Export All Chats"
            >
                <DownloadIcon size={16} />
            </button>
        </div>

        <!-- Search Bar -->
        <div class="relative w-full flex items-center">
            <div class="absolute inset-y-0 left-3 flex items-center pointer-events-none text-textcolor2">
                <SearchIcon size={14} />
            </div>
            <input
                placeholder="Search chats..."
                bind:value={searchQuery}
                class="w-full h-9 pl-8 pr-8 rounded-xl bg-darkbutton/60 border border-darkborderc text-textcolor placeholder-textcolor2/70 text-xs focus:outline-none focus:border-selected transition-colors"
            />
            {#if searchQuery}
                <button
                    onclick={() => { searchQuery = ""; }}
                    class="absolute inset-y-0 right-2 flex items-center text-textcolor2 hover:text-textcolor p-1"
                    aria-label="Clear search"
                >
                    <XIcon size={14} />
                </button>
            {/if}
        </div>

        <!-- Folder Filter Chips (if any folder exists) -->
        {#if folders.length > 0}
            <div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5 -mx-1 px-1">
                <button
                    onclick={() => { selectedFolderFilter = "all"; }}
                    class="px-2.5 py-1 rounded-full text-[11px] font-medium shrink-0 transition-colors border"
                    class:bg-selected={selectedFolderFilter === "all"}
                    class:text-white={selectedFolderFilter === "all"}
                    class:border-selected={selectedFolderFilter === "all"}
                    class:border-darkborderc={selectedFolderFilter !== "all"}
                    class:text-textcolor2={selectedFolderFilter !== "all"}
                >
                    All ({chats.length})
                </button>
                <button
                    onclick={() => { selectedFolderFilter = "none"; }}
                    class="px-2.5 py-1 rounded-full text-[11px] font-medium shrink-0 transition-colors border"
                    class:bg-selected={selectedFolderFilter === "none"}
                    class:text-white={selectedFolderFilter === "none"}
                    class:border-selected={selectedFolderFilter === "none"}
                    class:border-darkborderc={selectedFolderFilter !== "none"}
                    class:text-textcolor2={selectedFolderFilter !== "none"}
                >
                    Uncategorized ({chats.filter((c) => !c.folderId || !validFolderIds.has(c.folderId)).length})
                </button>
                {#each folders as folder (folder.id)}
                    <button
                        onclick={() => { selectedFolderFilter = selectedFolderFilter === folder.id ? "all" : folder.id; }}
                        class="px-2.5 py-1 rounded-full text-[11px] font-medium shrink-0 transition-colors border flex items-center gap-1.5"
                        class:bg-selected={selectedFolderFilter === folder.id}
                        class:text-white={selectedFolderFilter === folder.id}
                        class:border-selected={selectedFolderFilter === folder.id}
                        class:border-darkborderc={selectedFolderFilter !== folder.id}
                        class:text-textcolor2={selectedFolderFilter !== folder.id}
                    >
                        <span class="w-2 h-2 rounded-full" style="background-color: {resolveFolderDotColor(folder.color)};"></span>
                        <span>{folder.name || "Folder"}</span>
                        <span class="text-[10px] opacity-75">({chats.filter((c) => c.folderId === folder.id).length})</span>
                    </button>
                {/each}
            </div>
        {/if}
    </div>

    <!-- Main Chat List Content -->
    <div class="flex-1 min-h-0 overflow-y-auto p-3 flex flex-col gap-2.5 pb-24">
        {#if filteredChats.length === 0}
            <div class="w-full h-48 flex flex-col items-center justify-center text-center gap-2 text-textcolor2">
                <MessageSquareIcon size={32} class="opacity-40" />
                <span class="text-xs font-semibold">{searchQuery ? "No matching chats found" : "No chats available"}</span>
            </div>
        {:else}
            <!-- 1. Folder Groups (if browsing all and folders exist) -->
            {#if selectedFolderFilter === "all" && folders.length > 0}
                {#each folders as folder, folderIdx (folder.id)}
                    {@const folderChats = getChatsInFolder(folder.id)}
                    {#if folderChats.length > 0 || !searchQuery}
                        <div class="flex flex-col rounded-2xl border border-darkborderc/70 bg-darkbg/40 overflow-hidden shadow-xs">
                            <!-- Folder Header -->
                            <div
                                role="button"
                                tabindex="0"
                                onclick={() => void toggleFolderCollapse(folder)}
                                onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') void toggleFolderCollapse(folder); }}
                                class="w-full px-3 py-2.5 flex items-center justify-between bg-darkbg/80 hover:bg-darkbutton/50 transition-colors cursor-pointer"
                            >
                                <div class="flex items-center gap-2 min-w-0">
                                    {#if isFolderCollapsed(folder)}
                                        <ChevronRightIcon size={16} class="text-textcolor2 shrink-0" />
                                    {:else}
                                        <ChevronDownIcon size={16} class="text-textcolor2 shrink-0" />
                                    {/if}
                                    <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background-color: {resolveFolderDotColor(folder.color)};"></span>
                                    <span class="font-bold text-xs text-textcolor truncate">{folder.name || "Folder"}</span>
                                    <span class="px-1.5 py-0.2 rounded-md bg-darkbutton text-textcolor2 text-[10px] font-semibold">{folderChats.length}</span>
                                </div>

                                <!-- svelte-ignore a11y_click_events_have_key_events -->
                                <!-- svelte-ignore a11y_no_static_element_interactions -->
                                <div onclick={(e) => e.stopPropagation()}>
                                    <button
                                        onclick={() => { activeFolderAction = { folder, index: folderIdx }; }}
                                        class="p-1 rounded-lg text-textcolor2 hover:text-textcolor hover:bg-darkbutton transition-colors"
                                        aria-label="Folder options"
                                    >
                                        <MoreVerticalIcon size={15} />
                                    </button>
                                </div>
                            </div>

                            <!-- Folder Items -->
                            {#if !isFolderCollapsed(folder)}
                                <div class="divide-y divide-darkborderc/30 border-t border-darkborderc/40">
                                    {#if folderChats.length === 0}
                                        <div class="px-3.5 py-3 text-[11px] text-textcolor2 text-center">Empty</div>
                                    {:else}
                                        {#each folderChats as { chat, index } (chat.id)}
                                            <div
                                                role="button"
                                                tabindex="0"
                                                onclick={() => handleSelectChat(index)}
                                                onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') handleSelectChat(index); }}
                                                class="w-full px-3.5 py-2.5 transition-all cursor-pointer flex items-center justify-between gap-3 {index === currentChatIndex ? 'bg-selected/10 text-selected' : 'hover:bg-darkbutton/60 text-textcolor'}"
                                            >
                                                <div class="flex items-center gap-3 min-w-0 flex-1">
                                                    <div class="w-7 h-7 rounded-xl flex items-center justify-center shrink-0 {index === currentChatIndex ? 'bg-selected text-white' : 'bg-darkbutton text-textcolor2'}">
                                                        <MessageSquareIcon size={14} />
                                                    </div>
                                                    <div class="flex flex-col min-w-0 flex-1">
                                                        <span class="font-bold text-xs truncate leading-tight">{chat.name || `Chat ${index + 1}`}</span>
                                                        {#if index === currentChatIndex}
                                                            <div class="flex items-center gap-2 mt-0.5 text-[10px] text-textcolor2">
                                                                <span class="px-1.5 py-0.2 rounded-full bg-selected/20 text-selected font-bold text-[9px]">Active</span>
                                                            </div>
                                                        {/if}
                                                    </div>
                                                </div>

                                                <!-- svelte-ignore a11y_click_events_have_key_events -->
                                                <!-- svelte-ignore a11y_no_static_element_interactions -->
                                                <div class="flex items-center gap-1 shrink-0" onclick={(e) => e.stopPropagation()}>
                                                    <button
                                                        onclick={() => { activeActionChat = { chat, index }; }}
                                                        class="p-1.5 rounded-xl text-textcolor2 hover:text-textcolor hover:bg-darkbutton transition-colors"
                                                        aria-label="Chat options"
                                                    >
                                                        <MoreVerticalIcon size={15} />
                                                    </button>
                                                </div>
                                            </div>
                                        {/each}
                                    {/if}
                                </div>
                            {/if}
                        </div>
                    {/if}
                {/each}
            {/if}

            <!-- 2. Unassigned Chats or Filtered Chats -->
            <div class="flex flex-col gap-1.5">
                {#if selectedFolderFilter === "all" && folders.length > 0}
                    <span class="text-[11px] font-semibold text-textcolor2 px-1">Other Chats</span>
                {/if}
                {#each (selectedFolderFilter === "all" && folders.length > 0 ? unassignedChats : filteredChats) as { chat, index } (chat.id)}
                    <div
                        role="button"
                        tabindex="0"
                        onclick={() => handleSelectChat(index)}
                        onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') handleSelectChat(index); }}
                        class="w-full px-3.5 py-3 rounded-2xl border transition-all cursor-pointer flex items-center justify-between gap-3 shadow-xs {index === currentChatIndex ? 'border-selected bg-selected/10 text-selected shadow-sm' : 'border-darkborderc bg-darkbg/40 hover:bg-darkbutton text-textcolor'}"
                    >
                        <div class="flex items-center gap-3 min-w-0 flex-1">
                            <div class="w-8 h-8 rounded-xl flex items-center justify-center shrink-0 {index === currentChatIndex ? 'bg-selected text-white' : 'bg-darkbutton text-textcolor2'}">
                                <MessageSquareIcon size={16} />
                            </div>
                            <div class="flex flex-col min-w-0 flex-1">
                                <span class="font-bold text-xs truncate leading-tight">{chat.name || `Chat ${index + 1}`}</span>
                                <div class="flex items-center gap-2 mt-0.5 text-[10px] text-textcolor2">
                                    {#if index === currentChatIndex}
                                        <span class="px-1.5 py-0.2 rounded-full bg-selected/20 text-selected font-bold text-[9px]">Active</span>
                                    {/if}
                                </div>
                            </div>
                        </div>

                        <!-- Right Actions -->
                        <!-- svelte-ignore a11y_click_events_have_key_events -->
                        <!-- svelte-ignore a11y_no_static_element_interactions -->
                        <div class="flex items-center gap-1 shrink-0" onclick={(e) => e.stopPropagation()}>
                            <button
                                onclick={() => { activeActionChat = { chat, index }; }}
                                class="p-1.5 rounded-xl text-textcolor2 hover:text-textcolor hover:bg-darkbutton transition-colors"
                                aria-label="Chat options"
                            >
                                <MoreVerticalIcon size={16} />
                            </button>
                        </div>
                    </div>
                {/each}
            </div>
        {/if}

        <!-- Quick Persona & Model Cards -->
        <div class="mt-4 pt-3 border-t border-darkborderc/60 flex flex-col gap-2">
            <span class="text-[11px] font-semibold text-textcolor2 px-1 uppercase tracking-wider">Quick Switcher</span>

            <!-- Persona Card -->
            <button
                onclick={() => { openPersonaList.set(true); }}
                class="w-full p-2.5 rounded-2xl border border-darkborderc bg-darkbg/60 hover:border-selected transition-all flex items-center justify-between gap-3 text-left"
            >
                <div class="flex items-center gap-2.5 min-w-0">
                    <div class="w-8 h-8 rounded-full overflow-hidden bg-bgcolor border border-darkborderc shrink-0 flex items-center justify-center">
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
                    <div class="flex flex-col min-w-0">
                        <span class="text-[10px] text-textcolor2">Persona</span>
                        <span class="font-bold text-xs text-textcolor truncate">{activePersonaName}</span>
                    </div>
                </div>
                <ChevronRightIcon size={16} class="text-textcolor2 shrink-0" />
            </button>

            <!-- Model / Preset Card -->
            <button
                onclick={() => { openPresetList.set(true); }}
                class="w-full p-2.5 rounded-2xl border border-darkborderc bg-darkbg/60 hover:border-selected transition-all flex items-center justify-between gap-3 text-left"
            >
                <div class="flex items-center gap-2.5 min-w-0">
                    <div class="w-8 h-8 rounded-xl bg-blue-500/15 text-blue-400 border border-blue-500/20 shrink-0 flex items-center justify-center">
                        <SlidersHorizontalIcon size={16} />
                    </div>
                    <div class="flex flex-col min-w-0">
                        <span class="text-[10px] text-textcolor2">AI Model & Preset</span>
                        <span class="font-bold text-xs text-textcolor truncate">{currentPresetName}</span>
                    </div>
                </div>
                <ChevronRightIcon size={16} class="text-textcolor2 shrink-0" />
            </button>
        </div>
    </div>

    <!-- CHAT ACTIONS BOTTOM SHEET -->
    {#if activeActionChat}
        <div
            role="dialog"
            aria-modal="true"
            class="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-end justify-center p-0 sm:p-4"
        >
            <button
                type="button"
                tabindex="-1"
                class="fixed inset-0 z-0 bg-transparent cursor-default"
                onclick={() => { activeActionChat = null; }}
                aria-label="Close menu"
            ></button>

            <div
                class="relative z-10 w-full max-w-md bg-darkbg border border-darkborderc rounded-t-3xl sm:rounded-3xl p-4 flex flex-col gap-3 shadow-2xl pb-[max(var(--risu-safe-area-inset-bottom),20px)]"
            >
                <div class="flex items-center justify-between border-b border-darkborderc/60 pb-3">
                    <div class="flex items-center gap-2.5 min-w-0">
                        <div class="w-8 h-8 rounded-xl bg-selected/15 text-selected flex items-center justify-center shrink-0">
                            <MessageSquareIcon size={16} />
                        </div>
                        <span class="font-bold text-sm text-textcolor truncate">{activeActionChat.chat.name || "Chat"}</span>
                    </div>
                    <button
                        onclick={() => { activeActionChat = null; }}
                        class="p-1 text-textcolor2 hover:text-textcolor rounded-lg"
                    >
                        <XIcon size={18} />
                    </button>
                </div>

                <div class="flex flex-col gap-1">
                    <!-- 1. Open Chat -->
                    <button
                        onclick={() => {
                            if (activeActionChat) {
                                handleSelectChat(activeActionChat.index);
                                activeActionChat = null;
                            }
                        }}
                        class="flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-darkbutton text-textcolor text-xs font-semibold transition-colors"
                    >
                        <MessageSquareIcon size={16} class="text-selected" />
                        <span>Open Chat</span>
                    </button>

                    <!-- 2. Rename Chat -->
                    <button
                        onclick={() => {
                            if (activeActionChat) {
                                void handleRenameChat(activeActionChat.chat);
                            }
                        }}
                        class="flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-darkbutton text-textcolor text-xs font-semibold transition-colors"
                    >
                        <PencilIcon size={16} class="text-amber-400" />
                        <span>Rename Chat</span>
                    </button>

                    <!-- 3. Duplicate Chat -->
                    <button
                        onclick={() => {
                            if (activeActionChat) {
                                void handleDuplicateChat(activeActionChat.index);
                            }
                        }}
                        class="flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-darkbutton text-textcolor text-xs font-semibold transition-colors"
                    >
                        <CopyIcon size={16} class="text-blue-400" />
                        <span>Duplicate Chat</span>
                    </button>

                    <!-- 4. Branch Graph -->
                    <button
                        onclick={() => {
                            if (activeActionChat) {
                                void handleBranchGraph(activeActionChat.chat);
                            }
                        }}
                        class="flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-darkbutton text-textcolor text-xs font-semibold transition-colors"
                    >
                        <SplitIcon size={16} class="text-teal-400" />
                        <span>Branch Tree</span>
                    </button>

                    <!-- 5. Move to Folder -->
                    {#if folders.length > 0}
                        <button
                            onclick={() => {
                                if (activeActionChat) {
                                    void handleMoveToFolder(activeActionChat.index);
                                }
                            }}
                            class="flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-darkbutton text-textcolor text-xs font-semibold transition-colors"
                        >
                            <FolderIcon size={16} class="text-purple-400" />
                            <span>Move to Folder</span>
                        </button>
                    {/if}

                    <!-- 5. Export Chat -->
                    <button
                        onclick={() => {
                            if (activeActionChat) {
                                void handleExportSingleChat(activeActionChat.index);
                            }
                        }}
                        class="flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-darkbutton text-textcolor text-xs font-semibold transition-colors"
                    >
                        <DownloadIcon size={16} class="text-emerald-400" />
                        <span>Export Chat</span>
                    </button>

                    <!-- 6. Delete Chat -->
                    <button
                        onclick={() => {
                            if (activeActionChat) {
                                void handleDeleteChat(activeActionChat.chat);
                            }
                        }}
                        class="flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-draculared/10 text-draculared text-xs font-semibold transition-colors"
                    >
                        <TrashIcon size={16} />
                        <span>Delete Chat</span>
                    </button>
                </div>
            </div>
        </div>
    {/if}

    <!-- FOLDER ACTIONS BOTTOM SHEET -->
    {#if activeFolderAction}
        <div
            role="dialog"
            aria-modal="true"
            class="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-end justify-center p-0 sm:p-4"
        >
            <button
                type="button"
                tabindex="-1"
                class="fixed inset-0 z-0 bg-transparent cursor-default"
                onclick={() => { activeFolderAction = null; }}
                aria-label="Close menu"
            ></button>

            <div
                class="relative z-10 w-full max-w-md bg-darkbg border border-darkborderc rounded-t-3xl sm:rounded-3xl p-4 flex flex-col gap-3 shadow-2xl pb-[max(var(--risu-safe-area-inset-bottom),20px)]"
            >
                <div class="flex items-center justify-between border-b border-darkborderc/60 pb-3">
                    <div class="flex items-center gap-2.5 min-w-0">
                        <FolderIcon size={18} class="text-blue-400" />
                        <span class="font-bold text-sm text-textcolor truncate">{activeFolderAction.folder.name || "Folder"}</span>
                    </div>
                    <button
                        onclick={() => { activeFolderAction = null; }}
                        class="p-1 text-textcolor2 hover:text-textcolor rounded-lg"
                    >
                        <XIcon size={18} />
                    </button>
                </div>

                <div class="flex flex-col gap-1">
                    <button
                        onclick={() => {
                            if (activeFolderAction) {
                                void handleRenameFolder(activeFolderAction.folder.id, activeFolderAction.folder.name || "Folder");
                            }
                        }}
                        class="flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-darkbutton text-textcolor text-xs font-semibold transition-colors"
                    >
                        <PencilIcon size={16} class="text-amber-400" />
                        <span>Rename Folder</span>
                    </button>

                    <button
                        onclick={() => {
                            if (activeFolderAction) {
                                void handleDeleteFolder(activeFolderAction.folder.id, activeFolderAction.folder.name || "Folder");
                            }
                        }}
                        class="flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-draculared/10 text-draculared text-xs font-semibold transition-colors"
                    >
                        <TrashIcon size={16} />
                        <span>Delete Folder</span>
                    </button>
                </div>
            </div>
        </div>
    {/if}
</div>

<style>
    .no-scrollbar::-webkit-scrollbar {
        display: none;
    }
    .no-scrollbar {
        -ms-overflow-style: none;
        scrollbar-width: none;
    }
</style>