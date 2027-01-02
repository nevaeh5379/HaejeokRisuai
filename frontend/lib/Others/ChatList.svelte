<script lang="ts">
    import { alertConfirm, alertError } from "../../ts/gui/alert";
    import * as m from "src/paraglide/messages";
    
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { persistNewChatMessages } from 'src/ts/storage/sql/messagePersistence';
    import { DownloadIcon, SquarePenIcon, HardDriveUploadIcon, PlusIcon, TrashIcon, XIcon } from "@lucide/svelte";
    import { importChat } from "../../ts/process/chat/io";
    import { findCharacterbyId } from "../../ts/character/lookup";
    import TextInput from "../UI/GUI/TextInput.svelte";
    import { changeChatTo } from "src/ts/core/globalApi.svelte";
    import { v4 } from "uuid";
    import type { Message } from "@risuai/protocol/domain/database.ts";

    let editMode = $state(false)
    interface Props {
        close?: () => void;
    }
    let { close = () => {} }: Props = $props();

    const chatsQuery = createSqlQuery({
        domains: ["chat", "character"],
        query: async () => {
            const chaId = activeSelection.chaId;
            if (!chaId) return [];
            const sql = await getSqlStorage();
            return sql.chat.list(chaId);
        },
    });
    const charInfoQuery = createSqlQuery({
        domains: ["character"],
        query: async () => {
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
                return items.find((item) => item.chaId === chaId) ?? null;
            }
        },
    });
    let chats = $derived(chatsQuery.data ?? []);
    let activeChatIndex = $derived(chats.findIndex((chat) => chat.id === activeSelection.chatId));

    // Chat name edits bind to the loaded summaries; persist changed names
    // with a debounce so typing coalesces into one SQL write per chat.
    let lastNames: [string, string][] = []
    let lastNamesCharId: string | null = null
    $effect(() => {
        const charId = activeSelection.chaId
        const entries: [string, string][] = chats.map((c) => [c.id, c.name])
        if (charId !== lastNamesCharId) {
            lastNamesCharId = charId
            lastNames = entries
            return
        }
        const prev = lastNames
        lastNames = entries
        if (prev.length === 0) return
        const timer = setTimeout(() => {
            void (async () => {
                try {
                    const sql = await getSqlStorage()
                    for (const [id, name] of entries) {
                        const oldEntry = prev.find((p) => p[0] === id)
                        if (!oldEntry || oldEntry[1] === name) continue
                        await sql.chat.update(id, { name })
                    }
                } catch (error) {
                    console.error("Failed to update chat names", error)
                }
            })()
        }, 500)
        return () => clearTimeout(timer)
    })
</script>

<div class="fixed top-0 left-0 w-full h-full z-40 bg-black/50 flex justify-center items-center">
    <div class="bg-darkbg p-4 break-any rounded-md flex flex-col max-w-3xl w-72 max-h-full overflow-y-auto">
        <div class="flex items-center text-textcolor mb-4">
            <h2 class="mt-0 mb-0">{m.chatList()}</h2>
            <div class="grow flex justify-end">
                <button class="text-textcolor2 hover:text-green-500 mr-2 cursor-pointer items-center" onclick={close}>
                    <XIcon size={24}/>
                </button>
            </div>
        </div>
        {#each chats as chat, i (chat.id)}
            <button onclick={() => {
                if(!editMode){
                    void changeChatTo(i)
                    close()
                }
            }} class="flex items-center text-textcolor border-t-1 border-solid border-0 border-darkborderc p-2 cursor-pointer" class:bg-selected={i === activeChatIndex}>
                {#if editMode}
                    <TextInput bind:value={chat.name} padding={false}/>
                {:else}
                    <span>{chat.name}</span>
                {/if}
                <div class="grow flex justify-end">
                    <div class="text-textcolor2 hover:text-green-500 mr-2 cursor-pointer" role="button" tabindex="0" onclick={async (e) => {
                        e.stopPropagation()
                        if (!chat.id) return
                        const { exportChatInteractive } = await import("src/ts/haejeok/utils/chat/export")
                        await exportChatInteractive(chat.id)
                    }} onkeydown={() => {

                    }}>
                        <DownloadIcon size={18}/>
                    </div>
                    <div class="text-textcolor2 hover:text-green-500 cursor-pointer" role="button" tabindex="0" onclick={async (e) => {
                        e.stopPropagation()
                        if(chats.length === 1){
                            void alertError(m.errors_onlyOneChat())
                            return
                        }
                        const d = await alertConfirm(`${m.removeConfirm()}${chat.name}`)
                        if(d){
                            void changeChatTo(0)
                            try {
                                const sql = await getSqlStorage()
                                await sql.chat.delete(chat.id)
                            } catch (error) {
                                console.error("Failed to delete chat", error)
                            }
                        }
                    }} onkeydown={() => {
                        
                    }}>
                        <TrashIcon size={18}/>
                    </div>
                </div>
            </button>
        {/each}
        <div class="flex mt-2 items-center">
            <button class="text-textcolor2 hover:text-green-500 cursor-pointer mr-1" onclick={async () => {
                const chaId = activeSelection.chaId
                if (!chaId) return
                const len = chats.length
                const sql = await getSqlStorage()
                const newChat = await sql.chat.create(chaId, `New Chat ${len + 1}`, 0)
                const newChatId = newChat.id

                const initialMessages: Message[] = []
                if (charInfoQuery.data?.type === 'group') {
                    const members: string[] = []
                    for (const c of members) {
                        const member = await findCharacterbyId(c)
                        initialMessages.push({
                            chatId: v4(),
                            illustrations: [],
                            saying: c,
                            role: 'char',
                            data: member.firstMessage,
                            time: Date.now(),
                            generationInfo: {},
                            promptInfo: {},
                            name: '',
                            otherUser: false,
                            disabled: false,
                            isComment: false,
                        })
                    }
                }
                if (initialMessages.length > 0) {
                    await persistNewChatMessages(chaId, newChatId, initialMessages)
                }
                void changeChatTo(0)
                close()
            }}>
                <PlusIcon/>
            </button>
            <button class="text-textcolor2 hover:text-green-500 mr-2 cursor-pointer" onclick={() => {
                void importChat()
            }}>
                <HardDriveUploadIcon size={18}/>
            </button>
            <button class="text-textcolor2 hover:text-green-500 cursor-pointer" onclick={() => {
                editMode = !editMode
            }}>
                <SquarePenIcon size={18}/>
            </button>
        </div>
    </div>
</div>

<style>
    .break-any{
        word-break: normal;
        overflow-wrap: anywhere;
    }
</style>