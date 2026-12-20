<script lang="ts">

import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { CHARACTER_KEYS, type CharacterFields } from "@risuai/protocol/domain/character.ts";
import { requestChatData } from "src/ts/process/request/chatRequestOrchestrator";
    import type { OpenAIChat } from "@risuai/chat-core/types.ts";
    import { activeGenerationChatIds } from "../../ts/process/chat/runtimeState";
import type { Message, groupChat } from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
    import { selectedCharID } from "../../ts/core/stores.svelte";
    import { isTauri } from 'src/ts/core/platform';
    import { translate } from "src/ts/translator/translator";
    import { CopyIcon, LanguagesIcon, RefreshCcwIcon } from "@lucide/svelte";
    import { alertConfirm } from "src/ts/gui/alert";
    import { language } from "src/lang";
    import { getUserName, replacePlaceholders } from "../../ts/util/util";
    import { onDestroy } from 'svelte';
    import { ParseMarkdown } from "src/ts/parser/parser.svelte";
    import {defaultAutoSuggestPrompt} from "@risuai/protocol/domain/defaultPrompts.ts";

    interface Props {
        send: () => any;
        messageInput: (string:string) => any;
    }

    let { send, messageInput }: Props = $props();
    const settingsKeys = ["autoTranslate", "translator"] as const;
    const settingsDefaults = { autoTranslate: false, translator: "" };
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(settingsKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(settingsKeys);
        },
    });
    const appSettings = $derived({ ...settingsDefaults, ...(settingsQuery.data ?? {}) });
    const suggestionsQuery = createSqlQuery({
        domains: ["chat", "message"],
        query: async () => {
            const chatId = activeSelection.chatId;
            if (!chatId) {
                return {
                    chatId: null as string | null,
                    suggestMessages: [] as string[],
                };
            }
            const sql = await getSqlStorage();
            const chat = await sql.chat.read(chatId, "suggestMessages");
            return {
                chatId,
                suggestMessages: chat.suggestMessages ?? [],
            };
        },
    });
    let suggestMessages:string[] = $state([])
    let suggestMessagesTranslated:string[] = $state<string[]>([])
    let toggleTranslate:boolean = $state(appSettings.autoTranslate)
    let progress:boolean = $state(false);
    let progressChatId: string | null = null;
    let abortController:AbortController|undefined;
    let suggestionRequestId = 0;

    $effect(() => {
        const data = suggestionsQuery.data;
        if (data && data.chatId === activeSelection.chatId) {
            suggestMessages = [...data.suggestMessages];
        }
    });

    const cancelSuggestionRequest = () => {
        suggestionRequestId += 1
        progress = false
        abortController?.abort()
        abortController = undefined
    }

    const isCurrentChatGenerating = () => {
        const currentChatId = activeSelection.chatId
        return Boolean(currentChatId && $activeGenerationChatIds.has(currentChatId))
    }

    const requestSuggestions = async () => {
        if(isCurrentChatGenerating() || $selectedCharID <= -1 || (suggestMessages && suggestMessages.length > 0) || progress){
            return
        }

        const requestCharId = $selectedCharID
        const chaId = activeSelection.chaId
        const chatId = activeSelection.chatId
        if(!chaId || !chatId){
            return
        }
        const sql = await getSqlStorage();
        const [charFields, allMessages, preset] = await Promise.all([
            sql.character.read(
                chaId,
                ...(CHARACTER_KEYS as [keyof CharacterFields, ...(keyof CharacterFields)[]]),
            ),
            sql.message.list(chatId),
            (async () => {
                const active = await sql.preset.active.get();
                if (active) {
                    return {
                        ...(await active.get("autoSuggestPrompt", "subModel")),
                        id: active.id,
                    };
                }
                const first = await sql.preset.list({ offset: 0, limit: 1 });
                if (first.length === 0) return null;
                return {
                    ...(await sql.preset.read(first[0].id, "autoSuggestPrompt", "subModel")),
                    id: first[0].id,
                };
            })(),
        ]);
        const currentChar = charFields as unknown as character | groupChat | undefined
        if(!currentChar){
            return
        }
        const requestTarget = {
            characterId: chaId,
            chatId,
        }
        let messages:Message[] = [...allMessages];
        let lastMessages:Message[] = messages.slice(Math.max(messages.length - 10, 0));
        if(lastMessages.length === 0)
            return
        const autoSuggestPrompt = preset?.autoSuggestPrompt && preset.autoSuggestPrompt.length > 0
            ? preset.autoSuggestPrompt
            : defaultAutoSuggestPrompt
        const userName = await getUserName(requestTarget)
        let promptbody:OpenAIChat[] = [
            {
                role:'system',
                content: await replacePlaceholders(autoSuggestPrompt, currentChar.name, requestTarget)
            },
            {
                role: 'user',
                content: lastMessages.map(b=>(b.role==='char'? currentChar.name : userName)+":"+b.data).reduce((a,b)=>a+','+b)
            }
        ]

        const subModel = preset?.subModel ?? ""
        if(subModel === "textgen_webui" || subModel === 'mancer' || subModel.startsWith('local_')){
            promptbody = [
                {
                    role: 'system',
                    content: await replacePlaceholders(autoSuggestPrompt, currentChar.name, requestTarget)
                },
                ...lastMessages.map(({ role, data }) => ({
                    role: role === "user" ? "user" as const : "assistant" as const,
                    content: data,
                })),
            ]
        }

        const requestId = suggestionRequestId + 1
        const requestController = isTauri ? undefined : new AbortController()
        suggestionRequestId = requestId
        abortController = requestController
        progress = true
        progressChatId = chatId

        requestChatData({
            formated: promptbody,
            bias: {},
            currentChar : currentChar as character,
            triggerTarget: requestTarget,
        }, 'submodel', requestController?.signal).then(async rq2=>{
            const stillCurrentRequest = suggestionRequestId === requestId && $selectedCharID === requestCharId && activeSelection.chatId === chatId
            if(rq2.type !== 'fail' && rq2.type !== 'streaming' && rq2.type !== 'multiline' && progress && stillCurrentRequest){
                var suggestMessagesNew = rq2.result.split('\n').filter(msg => msg.startsWith('-')).map(msg => msg.replace('-','').trim())
                await sql.chat.update(chatId, { suggestMessages: suggestMessagesNew });
                suggestMessages = suggestMessagesNew
            }
        }).catch(error => {
            if(!requestController?.signal.aborted && suggestionRequestId === requestId){
                console.error(error)
            }
        }).finally(() => {
            if(suggestionRequestId === requestId){
                progress = false
                abortController = undefined
            }
        })
    }

    const unsub = activeGenerationChatIds.subscribe(async (activeChatIds) => {
        const currentChatId = activeSelection.chatId
        if(currentChatId && activeChatIds.has(currentChatId)) {
            cancelSuggestionRequest()
            suggestMessages = []
            return
        }
        await requestSuggestions()
    })

    const translateSuggest = async (toggle: boolean, messages: string[]) => {
        if(toggle && messages && messages.length > 0) {
            suggestMessagesTranslated = []
            for(let i = 0; i < suggestMessages.length; i++){
                let msg = suggestMessages[i]
                let translated = await translate(msg, false)
                suggestMessagesTranslated[i] = translated
            }
        }
    }

    onDestroy(() => {
        cancelSuggestionRequest()
        unsub()
    })

    $effect.pre(() => {translateSuggest(toggleTranslate, suggestMessages)});
    void progressChatId;
</script>

<div class="ml-4 flex flex-wrap">
    {#if progress}
        <div class="flex bg-textcolor2 p-2 rounded-lg items-center">
            <div class="loadmove mx-2"></div>
            <div>{language.creatingSuggestions}</div>
        </div>
    {:else if !isCurrentChatGenerating()}
        {#if appSettings.translator !== ''}
            <div class="flex mr-2 mb-2">
                <button class={"bg-textcolor2 hover:bg-darkbutton font-bold py-2 px-4 rounded-sm " + (toggleTranslate ? 'text-green-500' : 'text-textcolor')}
                    onclick={() => {
                        toggleTranslate = !toggleTranslate
                    }}
                >
                    <LanguagesIcon/>
                </button>
            </div>
        {/if}


        <div class="flex mr-2 mb-2">
            <button class="bg-textcolor2 hover:bg-darkbutton font-bold py-2 px-4 rounded-sm text-textcolor"
                onclick={() => {
                    alertConfirm(language.askReRollAutoSuggestions).then((result) => {
                        if(result) {
                            suggestMessages = []
                            cancelSuggestionRequest()
                            void requestSuggestions()
                        }
                    })
                }}
            >
                <RefreshCcwIcon/>
            </button>
        </div>
        {#each suggestMessages??[] as suggest, i}
            <div class="flex mr-2 mb-2">
                <button class="bg-textcolor2 hover:bg-darkbutton text-textcolor font-bold py-2 px-4 rounded-sm" onclick={() => {
                    suggestMessages = []
                    messageInput(suggest)
                    send()
                }}>
                {#await ParseMarkdown((appSettings.translator !== '' && toggleTranslate && suggestMessagesTranslated && suggestMessagesTranslated.length > 0) ? suggestMessagesTranslated[i]??suggest : suggest) then md}
                    {@html md}
                {/await}
                </button>
                <button class="bg-textcolor2 hover:bg-darkbutton text-textcolor font-bold py-2 px-4 rounded-sm ml-1" onclick={() => {
                    messageInput(suggest)
                }}>
                    <CopyIcon/>
                </button>
            </div>
        {/each}

    {/if}
</div>

<style>

    .loadmove {
        animation: spin 1s linear infinite;
        border-radius: 50%;
        border: 0.4rem solid rgba(0,0,0,0);
        width: 1rem;
        height: 1rem;
        border-top: 0.4rem solid var(--risu-theme-textcolor);
        border-left: 0.4rem solid var(--risu-theme-textcolor);
    }

    @keyframes spin {
        0% { transform: rotate(0deg); }
        100% { transform: rotate(360deg); }
    }
</style>
