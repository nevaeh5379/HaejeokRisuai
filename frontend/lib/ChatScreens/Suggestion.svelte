<script lang="ts">

import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { CHARACTER_READ_KEYS } from "./characterReadKeys";
import { safeHtml } from "../Playground/PlaygroundSafeHtml";
import { requestChatData } from "src/ts/process/request/chatRequestOrchestrator";
import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
    import type { OpenAIChat } from "@risuai/chat-core/types.ts";
    import { activeGenerationChatIds } from "../../ts/process/chat/runtimeState";
import type { Message } from "@risuai/protocol/domain/database.ts";
import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
    import { selectedCharID } from "../../ts/core/stores.svelte";
    import { isTauri } from 'src/ts/core/platform';
    import { translate } from "src/ts/translator/translator";
    import { CornerDownLeft, LanguagesIcon, RefreshCcwIcon } from "@lucide/svelte";
    import { tooltip } from "src/ts/gui/tooltip";
    import { alertConfirm } from "src/ts/gui/alert";
    import * as m from "src/paraglide/messages";
    import { getUserName, replacePlaceholders } from "../../ts/util/util";
    import { onDestroy, untrack } from 'svelte';
    import { ParseMarkdown } from "src/ts/parser/parser.svelte";
    import {
        defaultAutoSuggestPrompt,
        legacyAutoSuggestPrompt,
    } from "@risuai/protocol/domain/defaultPrompts.ts";

    interface Props {
        send: () => void;
        messageInput: (value: string) => void;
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
        query: async (): Promise<{ chatId: string | null; suggestMessages: string[] }> => {
            const chatId = activeSelection.chatId;
            if (!chatId) {
                return {
                    chatId: null,
                    suggestMessages: [],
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
    let toggleTranslate:boolean = $state(untrack(() => appSettings.autoTranslate))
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

    /**
     * Resolves the auto-suggest prompt fields from the active preset, falling
     * back to the first stored preset when none is active.
     *
     * 활성 프리셋에서 자동 제안 프롬프트 필드를 조회하며, 활성 프리셋이 없으면
     * 최초 저장 프리셋으로 대체함.
     *
     * @param sql - SQL storage handle to query. 조회에 사용할 SQL 저장소 핸들.
     * @returns Prompt fields plus the preset id, or `null` when storage is empty. 프롬프트 필드와 프리셋 id. 저장소가 비어 있으면 `null`.
     */
    async function loadSuggestPreset(sql: ISqlStorage) {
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
    }

    /**
     * Resolves the auto-suggest prompt and submodel from the preset fields,
     * falling back to the built-in defaults when the preset is empty.
     *
     * 프리셋 필드에서 자동 제안 프롬프트와 서브모델을 조회하며, 프리셋이 비어
     * 있으면 기본값으로 대체함.
     *
     * @param preset - Resolved preset fields, if any. 조회된 프리셋 필드(있는 경우).
     * @returns Prompt text and submodel to use. 사용할 프롬프트 텍스트와 서브모델.
     */
    function pickSuggestPresetFields(preset: { autoSuggestPrompt: string; subModel: string; id: string } | null): { autoSuggestPrompt: string; subModel: string } {
        const storedPrompt = preset?.autoSuggestPrompt ?? "";
        const resolvedPrompt =
            storedPrompt.length > 0 && storedPrompt !== legacyAutoSuggestPrompt
                ? storedPrompt
                : defaultAutoSuggestPrompt;
        return {
            autoSuggestPrompt: resolvedPrompt,
            subModel: preset?.subModel ?? "",
        }
    }

    /**
     * Builds the OpenAI chat body for the auto-suggestion request: a system
     * prompt plus recent history, switched to per-message turns for local
     * submodels.
     *
     * 자동 제안 요청용 OpenAI 채팅 본문을 만듦. 시스템 프롬프트와 최근
     * 이력이며, 로컬 서브모델에서는 메시지별 턴 방식으로 전환함.
     *
     * @param options - Prompt text, character name, history, submodel and target. 프롬프트 텍스트, 캐릭터 이름, 이력, 서브모델, 대상 옵션.
     * @returns The chat body to send. 전송할 채팅 본문.
     */
    async function buildSuggestionPromptBody(options: {
        autoSuggestPrompt: string;
        charName: string;
        lastMessages: Message[];
        subModel: string;
        requestTarget: ChatExecutionTarget;
    }): Promise<OpenAIChat[]> {
        const { autoSuggestPrompt, charName, lastMessages, subModel, requestTarget } = options
        const userName = await getUserName(requestTarget)
        const systemMessage: OpenAIChat = {
            role:'system',
            content: await replacePlaceholders(autoSuggestPrompt, charName, requestTarget)
        }
        if(subModel === "textgen_webui" || subModel === 'mancer' || subModel.startsWith('local_')){
            return [
                systemMessage,
                ...lastMessages.map(({ role, data }) => ({
                    role: role === "user" ? "user" as const : "assistant" as const,
                    content: data,
                })),
            ]
        }
        return [
            systemMessage,
            { role: 'user', content: lastMessages.map(b=>(b.role==='char'? charName : userName)+":"+b.data).reduce((a,b)=>a+','+b) }
        ]
    }

    /**
     * Logs a suggestion failure when it belongs to the latest request and was
     * not aborted by the user.
     *
     * 최신 요청에 속하고 사용자가 중단하지 않은 제안 실패를 기록함.
     *
     * @param error - The rejection value to log. 기록할 거부 값.
     * @param signal - Abort signal of the request, if any. 요청의 중단 신호(있는 경우).
     * @param requestId - Id of the request that failed. 실패한 요청의 id.
     */
    function logStaleSuggestionError(error: unknown, signal: AbortSignal | undefined, requestId: number): void {
        if(!signal?.aborted && suggestionRequestId === requestId){
            console.error(error)
        }
    }

    /**
     * Sends the suggestion request and applies its result only while it is
     * still the latest request for the current character and chat.
     *
     * 제안 요청을 전송하고, 현재 캐릭터·채팅에 대해 여전히 최신 요청인 경우에만
     * 결과를 적용함.
     *
     * @param options - Storage handle, target, request id, character fields and body. 저장소 핸들, 대상, 요청 id, 캐릭터 필드, 본문 옵션.
     */
    function runSuggestionChain(options: {
        sql: ISqlStorage;
        chatId: string;
        requestCharId: number;
        charFields: CharacterFields;
        promptbody: OpenAIChat[];
        requestId: number;
        signal: AbortSignal | undefined;
        requestTarget: ChatExecutionTarget;
    }): void {
        const { sql, chatId, requestCharId, charFields, promptbody, requestId, signal, requestTarget } = options
        void requestChatData({
            formated: promptbody,
            bias: {},
            currentChar : charFields,
            triggerTarget: requestTarget,
        }, 'submodel', signal).then(async rq2=>{
            const stillCurrentRequest = suggestionRequestId === requestId && $selectedCharID === requestCharId && activeSelection.chatId === chatId
            if(rq2.type !== 'fail' && rq2.type !== 'streaming' && rq2.type !== 'multiline' && progress && stillCurrentRequest){
                const suggestMessagesNew = rq2.result.split('\n').filter(msg => msg.startsWith('-')).map(msg => msg.replace('-','').trim())
                await sql.chat.update(chatId, { suggestMessages: suggestMessagesNew });
                suggestMessages = suggestMessagesNew
            }
        }).catch(error => {
            logStaleSuggestionError(error, signal, requestId)
        }).finally(() => {
            if(suggestionRequestId === requestId){
                progress = false
                abortController = undefined
            }
        })
    }

    /**
     * Registers the request state (id, abort controller, progress) and hands
     * it to the suggestion chain.
     *
     * 요청 상태(id, 중단 컨트롤러, 진행 중)를 등록하고 제안 체인에 넘김.
     *
     * @param options - Storage handle, target, character id, fields and body. 저장소 핸들, 대상, 캐릭터 id, 필드, 본문 옵션.
     */
    function submitSuggestionRequest(options: {
        sql: ISqlStorage;
        chatId: string;
        requestCharId: number;
        charFields: CharacterFields;
        promptbody: OpenAIChat[];
        requestTarget: ChatExecutionTarget;
    }): void {
        const requestId = suggestionRequestId + 1
        const requestController = isTauri ? undefined : new AbortController()
        suggestionRequestId = requestId
        abortController = requestController
        progress = true
        progressChatId = options.requestTarget.chatId
        runSuggestionChain({ ...options, requestId, signal: requestController?.signal })
    }

    const requestSuggestions = async () => {
        if(isCurrentChatGenerating() || $selectedCharID <= -1 || suggestMessages.length > 0 || progress){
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
            sql.character.read(chaId, ...CHARACTER_READ_KEYS),
            sql.message.list(chatId),
            loadSuggestPreset(sql),
        ]);
        const requestTarget = {
            characterId: chaId,
            chatId,
        }
        const lastMessages:Message[] = allMessages.slice(Math.max(allMessages.length - 10, 0));
        if(lastMessages.length === 0) return
        const { autoSuggestPrompt, subModel } = pickSuggestPresetFields(preset)
        const promptbody = await buildSuggestionPromptBody({
            autoSuggestPrompt,
            charName: charFields.name,
            lastMessages,
            subModel,
            requestTarget,
        })
        submitSuggestionRequest({
            sql,
            chatId,
            requestCharId,
            charFields,
            promptbody,
            requestTarget,
        })
    }

    const unsub = activeGenerationChatIds.subscribe((activeChatIds) => {
        const currentChatId = activeSelection.chatId
        if(currentChatId && activeChatIds.has(currentChatId)) {
            cancelSuggestionRequest()
            suggestMessages = []
            return
        }
        void requestSuggestions()
    })

    const translateSuggest = async (toggle: boolean, messages: string[]) => {
        if(toggle && messages.length > 0) {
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

    $effect.pre(() => {void translateSuggest(toggleTranslate, suggestMessages)});
    void progressChatId;
</script>

<div class="mx-4 mb-2 flex min-w-0 flex-col gap-2">
    {#if progress}
        <div class="flex self-start bg-textcolor2 p-2 rounded-lg items-center">
            <div class="loadmove mx-2"></div>
            <div>{m.creatingSuggestions()}</div>
        </div>
    {:else if !isCurrentChatGenerating()}
        <div class="flex gap-2">
            {#if appSettings.translator !== ''}
                <button class={"bg-textcolor2 hover:bg-darkbutton font-bold py-2 px-4 rounded-sm " + (toggleTranslate ? 'text-green-500' : 'text-textcolor')}
                    onclick={() => {
                        toggleTranslate = !toggleTranslate
                    }}
                >
                    <LanguagesIcon/>
                </button>
            {/if}
            <button class="bg-textcolor2 hover:bg-darkbutton font-bold py-2 px-4 rounded-sm text-textcolor"
                onclick={() => {
                    void alertConfirm(m.askReRollAutoSuggestions()).then((result) => {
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
        {#each suggestMessages as suggest, i (i)}
            <div class="flex w-full min-w-0 gap-1">
                <button class="suggestion-text min-w-0 flex-1 bg-textcolor2 hover:bg-darkbutton text-textcolor text-left font-normal wrap-anywhere py-2 px-4 rounded-sm" onclick={() => {
                    suggestMessages = []
                    messageInput(suggest)
                    send()
                }}>
                {#await ParseMarkdown((appSettings.translator !== '' && toggleTranslate && suggestMessagesTranslated.length > 0) ? suggestMessagesTranslated[i]??suggest : suggest) then md}
                    <span class="contents" use:safeHtml={md}></span>
                {/await}
                </button>
                <button class="shrink-0 bg-textcolor2 hover:bg-darkbutton text-textcolor py-2 px-4 rounded-sm" use:tooltip={m.insertSuggestionToInput()} aria-label={m.insertSuggestionToInput()} onclick={() => {
                    messageInput(suggest)
                }}>
                    <CornerDownLeft aria-hidden="true"/>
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