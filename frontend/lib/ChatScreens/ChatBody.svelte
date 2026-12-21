<script lang="ts">
    import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { getChatScreenContext } from "./chatScreenContext.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import isEqual from "lodash/isEqual"
    import { z } from "zod";
    import { sleep } from "src/ts/util/util"
    import { alertError } from "../../ts/gui/alert"
    import { addMetadataToElement, getDistance, ParseMarkdown, postTranslationParse, trimMarkdown, type CbsConditions, type simpleCharacterArgument } from "../../ts/parser/parser.svelte"
    import { getLLMCache, translateHTML } from "../../ts/translator/translator"
    import { resolveCurrentChatAsset } from "src/ts/chat/chatAssetResolver";
    import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
    import { getFileSrc, isLiveObjectUrl, onBlobUrlsRevoked, untrackObjectUrl } from "src/ts/core/globalApi.svelte";
    import { isTauriAssetUrl } from "src/ts/media/mediaSrc";
    import { mount, unmount, tick, onDestroy } from "svelte";
    import { SvelteMap } from "svelte/reactivity";
    import IllustrationSlot from "./IllustrationSlot.svelte";
    import { safeHtml } from "../Playground/PlaygroundSafeHtml";
import type { Message } from "@risuai/protocol/domain/database.ts";
    import { resolveIllustrationSettings } from "@risuai/protocol/src/illustration.ts";
    import { illustrationDisplayLayout } from "src/ts/process/illustration/illustrationDisplay";

    interface Props {
        character?: simpleCharacterArgument|string|null
        firstMessage?: boolean
        idx?: number
        msgDisplay?: string
        name?: string
        role: string|null
        translated: boolean
        translating: boolean
        retranslate: boolean
        renderRevision?: number
        bodyRoot?: HTMLElement|null
        modelShortName: string
        renderRawStreaming?: boolean
        rawStreamingText?: string
        chatTarget?: ChatExecutionTarget
        sourceMessage?: Message
    }

    let {
        character = null,
        idx = 0,
        firstMessage = false,
        msgDisplay,
        name,
        role,
        translated = $bindable(false),
        translating = $bindable(false),
        retranslate = $bindable(false),
        renderRevision = 0,
        bodyRoot,
        modelShortName = '',
        renderRawStreaming = false,
        rawStreamingText = '',
        chatTarget,
        sourceMessage,
    }: Props =  $props()

    /**
     * Exposes the received message name for parent tooling and debugging;
     * the message body itself never renders it.
     *
     * 메시지 본문은 이를 렌더링하지 않지만, 상위 도구 및 디버깅을 위해
     * 수신한 메시지 이름을 노출합니다.
     */
    export const messageName = $derived(name)

    const chatExecutionTargetSchema = z.object({
        characterId: z.string(),
        chatId: z.string(),
        authorNoteContent: z.string().optional(),
        globalVariables: z.record(z.string(), z.string()).optional(),
    });
    const illustrationBindingSchema = z.object({ id: z.string(), index: z.number() });
    const illustrationBindingsSchema = z.array(illustrationBindingSchema);
    const illustrationTargetKeySchema = z.tuple([z.string(), z.string(), z.string()]);
    type IllustrationBinding = z.infer<typeof illustrationBindingSchema>;
    type IllustrationHost = { id: string; host: Element };

    let translationLoadingHtml = $state('')
    const settingsKeys = [
        "autoTranslate",
        "autoTranslateCachedOnly",
        "translatorType",
        "translateBeforeHTMLFormatting",
        "legacyTranslation",
        "showTranslationLoading",
        "newImageHandlingBeta",
        "illustration",
        "hideAllImages",
    ] as const;
    const settingsDefaults = {
        autoTranslate: false,
        autoTranslateCachedOnly: false,
        translatorType: "none",
        translateBeforeHTMLFormatting: false,
        legacyTranslation: false,
        showTranslationLoading: false,
        newImageHandlingBeta: false,
    };
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(settingsKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(settingsKeys);
        },
    });
    const appSettings = $derived({
        ...settingsDefaults,
        ...(settingsQuery.data ?? {}),
    });
    const BODY_CHARACTER_KEYS = [
        "type",
        "illustration",
        "prebuiltAssetStyle",
        "additionalAssets",
    ] as const satisfies readonly (keyof CharacterFields)[];
    type BodyCharacterFields = Pick<CharacterFields, (typeof BODY_CHARACTER_KEYS)[number]>;
    type BodyCharacterSource = {
        type?: string;
        illustration?: BodyCharacterFields["illustration"];
        prebuiltAssetStyle?: string;
        additionalAssets?: BodyCharacterFields["additionalAssets"];
    };

    const sharedChatScreen = getChatScreenContext();

    /**
     * Reads the minimal character fields ChatBody needs from SQL storage,
     * reusing the parent `DefaultChatScreen` context when available.
     * ChatBody에 필요한 최소 캐릭터 필드를 SQL 저장소에서 읽으며,
     * 상위 `DefaultChatScreen` 컨텍스트가 있으면 이를 재사용합니다.
     *
     * @returns Minimal character fields, or null when no character is selected. 최소 캐릭터 필드이며, 선택된 캐릭터가 없으면 null입니다.
     */
    async function readBodyCharacter(): Promise<BodyCharacterFields | null> {
        if (sharedChatScreen?.character) {
            return sharedChatScreen.character;
        }
        const chaId = activeSelection.chaId;
        if (!chaId) return null;
        const sql = await getSqlStorage();
        return sql.character.read(chaId, ...BODY_CHARACTER_KEYS);
    }

    /**
     * Returns an object character prop as a render source, ignoring strings and null.
     * 객체 타입의 `character` prop을 렌더링 소스로 반환하며, 문자열과 null은 무시합니다.
     *
     * @param value - Character prop value. 캐릭터 prop 값입니다.
     * @returns Renderable character source, or null when unavailable. 렌더링 가능한 캐릭터 소스이며, 사용할 수 없으면 null입니다.
     */
    function getProvidedCharacter(
        value: simpleCharacterArgument | string | null,
    ): BodyCharacterSource | null {
        if (!value || typeof value === "string") return null;
        return value;
    }

    let lazyCharacter: BodyCharacterSource | null = null
    let lazyCharacterLoaded = false
    let lastCharArg:string|simpleCharacterArgument|null = null
    let lastChatId = -10
    // Bumped when a blob URL embedded in parsed HTML was revoked by asset
    // cache eviction, so the memoized HTML must be rebuilt. Without this,
    // low-spec eviction makes images vanish until a manual reload.
    let assetRev = $state(0)
    let lastRenderedRevision: number | null = null

    function getCbsCondition(): CbsConditions {
        return {
            firstmsg: firstMessage,
            chatRole: role ?? undefined,
        }
    }

    let shouldRenderRawStreaming = $derived(renderRawStreaming && !translated && !retranslate)

    // SQL hydration may replace the target object without changing the chat.
    let parsingTargetKey = $derived(JSON.stringify(chatTarget ?? null))
    let parsingTarget: ChatExecutionTarget | undefined = $derived.by(() => {
        const parsed: unknown = JSON.parse(parsingTargetKey)
        if (parsed === null) return undefined
        return chatExecutionTargetSchema.parse(parsed)
    })

    interface MarkParsingOptions {
        data: string
        charArg: string | simpleCharacterArgument
        chatID: number
        requestedRevision: number
        tries: number
    }

    /**
     * Looks up the LLM translation cache for the message, parsing it first
     * when translation happens after HTML formatting.
     *
     * 번역이 HTML 서식화 뒤에 발생하는 경우 먼저 파싱한 뒤 메시지의
     * LLM 번역 캐시를 조회합니다.
     *
     * @param data - Message source text. 메시지 원문 텍스트입니다.
     * @param charArg - Character argument for parsing. 파싱용 캐릭터 인자입니다.
     * @param chatID - Chat id owning the message. 메시지를 소유한 채팅 id입니다.
     * @returns Cached translation, or null on a cache miss. 캐시된 번역이며, 캐시 미스면 null입니다.
     */
    async function lookupLLMCache(data: string, charArg: string | simpleCharacterArgument, chatID: number): Promise<string | null> {
        if (appSettings.translateBeforeHTMLFormatting) {
            return getLLMCache(data)
        }
        const marked = await ParseMarkdown(data, charArg, appSettings.legacyTranslation ? "notrim" : "pretranslate", chatID, getCbsCondition(), parsingTarget)
        return getLLMCache(marked)
    }

    /**
     * Decides whether the message should be translated: cached-only LLM mode
     * consults the cache, any other auto-translate mode accepts unconditionally.
     *
     * 메시지를 번역할지 판단합니다: 캐시 전용 LLM 모드는 캐시를 참조하고,
     * 그 외 자동 번역 모드는 조건 없이 허용합니다.
     *
     * @param data - Message source text. 메시지 원문 텍스트입니다.
     * @param charArg - Character argument for parsing. 파싱용 캐릭터 인자입니다.
     * @param chatID - Chat id owning the message. 메시지를 소유한 채팅 id입니다.
     * @returns Whether to translate the message. 메시지 번역 여부입니다.
     */
    async function resolveTranslateFlag(data: string, charArg: string | simpleCharacterArgument, chatID: number): Promise<boolean> {
        if(appSettings.autoTranslateCachedOnly && appSettings.translatorType === 'llm'){
            const cache = await lookupLLMCache(data, charArg, chatID)
            return cache !== null
        }
        return true
    }

    /**
     * Translates the message body according to the translator type and
     * legacy translation settings, toggling the `translating` indicator
     * around remote calls and remembering the character argument.
     *
     * 번역기 종류와 레거시 번역 설정에 따라 메시지 본문을 번역하며, 원거리
     * 호출 주변에서 `translating` 표시를 토글하고 캐릭터 인자를 기억합니다.
     *
     * @param data - Message source text. 메시지 원문 텍스트입니다.
     * @param charArg - Character argument for parsing. 파싱용 캐릭터 인자입니다.
     * @param chatID - Chat id owning the message. 메시지를 소유한 채팅 id입니다.
     * @returns Translated and marked-up message body. 번역 및 마크업된 메시지 본문입니다.
     */
    async function translateMessageBody(data: string, charArg: string | simpleCharacterArgument, chatID: number): Promise<string> {
        if(appSettings.translatorType === 'llm' && appSettings.translateBeforeHTMLFormatting){
            await sleep(100)
            translating = true
            const translatedText = await translateHTML(data, false, charArg, chatID, retranslate, parsingTarget)
            translating = false
            const marked = await ParseMarkdown(translatedText, charArg, "notrim", chatID, getCbsCondition(), parsingTarget)
            lastCharArg = charArg
            return marked
        }
        if(!appSettings.legacyTranslation){
            const marked = await ParseMarkdown(data, charArg, "pretranslate", chatID, getCbsCondition(), parsingTarget)
            translating = true
            const translated = await postTranslationParse(await translateHTML(marked, false, charArg, chatID, retranslate, parsingTarget))
            translating = false
            lastCharArg = charArg
            return translated
        }
        const marked = await ParseMarkdown(data, charArg, "notrim", chatID, getCbsCondition(), parsingTarget)
        translating = true
        const translated = await translateHTML(marked, false, charArg, chatID, retranslate, parsingTarget)
        translating = false
        lastCharArg = charArg
        return translated
    }

    /**
     * Shows the translation spinner unless pending content is preserved.
     *
     * 대기 중인 본문을 보존하는 경우가 아니면 번역 스피너를 표시합니다.
     *
     * @param preservePendingContent - Whether the pending body is kept. 대기 중 본문을 보존하는지 여부입니다.
     */
    function showTranslationLoadingIndicator(preservePendingContent: boolean) {
        if (appSettings.showTranslationLoading && !preservePendingContent) {
            translationLoadingHtml = `<div style="display:flex;justify-content:center;align-items:center;height:48px;"><div style="animation: spin 1s linear infinite; border-radius: 50%; height: 32px; width: 32px; border: 2px solid #3b82f6; border-top: 2px solid transparent;"></div></div><style>@keyframes spin { to { transform: rotate(360deg); } }</style>`
        }
    }

    /**
     * Handles a parsing failure: after the retry limit it surfaces the error
     * and returns the raw body, otherwise it retries with one more attempt.
     *
     * 파싱 실패를 처리합니다: 재시도 한도를 초과하면 오류를 노출하고 원문
     * 본문을 반환하며, 그 외에는 시도를 하나 늘려 재시도합니다.
     *
     * @param error - Caught failure value. 잡힌 실패 값입니다.
     * @param data - Raw message body. 원문 메시지 본문입니다.
     * @param tries - Attempts made so far. 현재까지의 시도 횟수입니다.
     * @param options - Original parsing options. 원래 파싱 옵션입니다.
     * @returns Retried result, or the raw body when retries are exhausted. 재시도 결과이며, 재시도 소진 시 원문 본문입니다.
     */
    async function handleParseFailure(error: unknown, data: string, tries: number, options: MarkParsingOptions): Promise<string | undefined> {
        if(tries > 2){
            const wrapped = new Error(`Error while parsing chat message: ${error instanceof Error ? error.message : String(error)}`)
            if(error instanceof Error){
                wrapped.stack = error.stack
            }
            void alertError(wrapped)
            return data
        }
        return markParsing({ ...options, tries: tries + 1 })
    }

    /**
     * Remembers a changed character/chat, consults the translation decision
     * and schedules the `translated` update. Returns true when markParsing
     * must stop and wait for the state change to re-trigger it.
     *
     * 바뀐 캐릭터/채팅을 기억하고 번역 판단을 조회한 뒤 `translated` 갱신을
     * 예약합니다. 상태 변경이 markParsing을 다시 트리거하도록 기다려야 하면
     * true를 반환합니다.
     *
     * @param data - Message source text. 메시지 원문 텍스트입니다.
     * @param charArg - Character argument for parsing. 파싱용 캐릭터 인자입니다.
     * @param chatID - Chat id owning the message. 메시지를 소유한 채팅 id입니다.
     * @returns Whether parsing must stop and wait. 파싱을 멈추고 대기해야 하면 true입니다.
     */
    async function syncTranslateDecision(data: string, charArg: string | simpleCharacterArgument, chatID: number): Promise<boolean> {
        lastCharArg = charArg
        lastChatId = chatID
        let translateText = false
        try {
            if(appSettings.autoTranslate){
                translateText = await resolveTranslateFlag(data, charArg, chatID)
            }

            const lastTranslated = translated

            setTimeout(() => {
                translated = translateText
            }, 10)

            // State change of `translated` triggers markParsing again,
            // causing redundant translation attempts
            return lastTranslated !== translateText
        } catch (error) {
            console.error(error)
        }
        return false
    }

    const markParsing = async (options: MarkParsingOptions): Promise<string | undefined> => {
        const { data, charArg, chatID, requestedRevision, tries } = options
        // track 'translated' and 'retranslate' state
        void translated;
        void retranslate;
        const preservePendingContent = lastRenderedRevision !== null && requestedRevision !== lastRenderedRevision
        try {
            if((!isEqual(lastCharArg, charArg)) || (chatID !== lastChatId)){
                if (await syncTranslateDecision(data, charArg, chatID)) {
                    return;
                }
            }
            if(retranslate || translated){
                showTranslationLoadingIndicator(preservePendingContent)

                const transResult = await translateMessageBody(data, charArg, chatID)

                setTimeout(() => {
                    retranslate = false
                }, 10);

                return transResult
            }
            const marked = await ParseMarkdown(data, charArg, "notrim", chatID, getCbsCondition(), parsingTarget)
            lastCharArg = charArg
            return marked
        } catch (error) {
            //retry
            return handleParseFailure(error, data, tries, options)
        }
        finally{
            translationLoadingHtml = ''
            lastRenderedRevision = requestedRevision
        }
    }

    /**
     * Returns true when an asset name is too long, contains a scheme
     * separator or is too short to match a stored chat asset.
     *
     * 자산 이름이 너무 길거나 스킴 구분자를 포함하거나 저장된 채팅 자산과
     * 매칭하기에 너무 짧으면 true입니다.
     *
     * @param name - Lowercased asset name. 소문자화된 자산 이름입니다.
     */
    function isUnmatchableAssetName(name: string): boolean {
        return name.length > 200 || name.includes(':') || name.length < 3;
    }

    /**
     * Resolves a single message image against the chat asset catalog and
     * updates its attributes in place.
     *
     * 메시지의 개별 이미지를 채팅 자산 카탈로그와 대조하고 속성을 제자리에서
     * 갱신합니다.
     *
     * @param img - Image element to update. 갱신할 이미지 요소입니다.
     * @param currentCharacter - Character asset source. 캐릭터 자산 소스입니다.
     */
    const processChatImage = async (img: HTMLImageElement, currentCharacter: BodyCharacterSource) => {
        const name = img.getAttribute('src')?.toLocaleLowerCase() || ''

        if(isTauriAssetUrl(name)){
            return
        }

        if(isUnmatchableAssetName(name)){
            img.setAttribute('noimage', 'true')
            return
        }
        const currentFound = resolveCurrentChatAsset(currentCharacter, name, getDistance)
        if(currentFound){
            const got = await getFileSrc(currentFound)
            const name2 = img.getAttribute('src')?.toLocaleLowerCase() || ''
            if(name === name2){
                img.setAttribute('src', got)
            }

            if(img.classList.length === 0){
                img.classList.add('root-loaded-image')
                img.classList.add('root-loaded-image-' + currentCharacter.prebuiltAssetStyle)
            }
            img.removeAttribute('noimage')
        }
        else{
            img.setAttribute('noimage', 'true')
        }
    }

    const checkImg = async () => {
        if(!appSettings.newImageHandlingBeta || !bodyRoot){
            return
        }
        const imgs = bodyRoot.querySelectorAll<HTMLImageElement>('img:not([src^="data:"]):not([src^="http:"]):not([src^="https:"]):not([src^="blob:"]):not([src^="file:"]):not([src^="tauri:"]):not([noimage])')
        
        if (imgs.length > 0) {
            let currentCharacter = getProvidedCharacter(character)
            if (!currentCharacter) {
                if (!lazyCharacterLoaded) {
                    lazyCharacter = await readBodyCharacter()
                    lazyCharacterLoaded = true
                }
                currentCharacter = lazyCharacter
            }
            if (!currentCharacter) return
            const resolvedCharacter = currentCharacter
            imgs.forEach((img) => { void processChatImage(img, resolvedCharacter); });
        }
    }

    const ASSET_RETRY_LIMIT = 3
    let assetRetries = 0
    let lastRetryKey = ''

    const bumpAssetRev = () => {
        if(assetRetries >= ASSET_RETRY_LIMIT){
            return
        }
        assetRetries++
        assetRev++
    }

    // Metadata is replaced on every illustration progress update. Keep the
    // parser dependent on the displayed text so tagging/status changes do not
    // create a new parsing promise or replace the message DOM.
    let illustrationLayout = $derived(illustrationDisplayLayout(msgDisplay, sourceMessage?.illustrations))
    let illustrationDisplay = $derived(illustrationLayout.display)
    // Chat normalizes the display before CBS; slot identity comes from the stored narrative.
    let illustrationBindings = $derived(illustrationDisplayLayout(sourceMessage?.data, sourceMessage?.illustrations).bindings)
    let illustrationTargetKey = $derived(chatTarget && sourceMessage?.chatId
        ? JSON.stringify([chatTarget.characterId, chatTarget.chatId, sourceMessage.chatId]) : '')
    // Generated inlay tokens vary in length while the rendered slot stays the same.
    // Only visible text changes may invalidate the parsing promise and its DOM.
    let parsingRetryKey = $derived(`${idx}|${illustrationDisplay.length}`)

    let markParsingResult = $derived.by(() => {
        void assetRev;
        const retryKey = parsingRetryKey
        if(retryKey !== lastRetryKey){
            lastRetryKey = retryKey
            assetRetries = 0
        }
        return markParsing({
            data: illustrationDisplay,
            charArg: character ?? '',
            chatID: idx,
            requestedRevision: renderRevision,
            tries: 0,
        })
    })
    // Keep one HTML block alive. An await block can switch through its pending
    // branch when upstream props are refreshed, replacing otherwise identical DOM.
    let parsedHtml = $state('')
    $effect(() => {
        const parsed = markParsingResult;
        let cancelled = false;
        void parsed.then((html) => {
            if (!cancelled && html !== undefined) parsedHtml = html;
        });
        return () => { cancelled = true; };
    })

    const hasStaleBlobImages = () => {
        if(!bodyRoot){
            return false
        }
        for(const img of bodyRoot.querySelectorAll(`img[src^="blob:"]`)){
            // IllustrationSlot owns and releases its URLs independently of the parser cache.
            if(img.closest('[data-risu-illustration-image]')) continue;
            if(!isLiveObjectUrl(img.getAttribute('src') || '')){
                return true
            }
        }
        return false
    }

    $effect(() => {
        const unsubscribe = onBlobUrlsRevoked(() => {
            if(hasStaleBlobImages()){
                bumpAssetRev()
            }
        })
        return unsubscribe
    })

    $effect(() => {
        if(shouldRenderRawStreaming){
            return
        }
        void markParsingResult;
        void checkImg()
        void markParsingResult.then(() => checkImg())

        const onError = (e: Event) => {
            if (!(e.target instanceof HTMLImageElement)) return;
            const img = e.target;
            // A slot owns its image lifecycle; its failures must never replace the chat body.
            if(img.closest('[data-risu-illustration-image]')) return;
            const src = img.getAttribute('src') || ''
            if(src.startsWith('blob:')){
                // Image failed to load after its blob was evicted; re-parse
                // the message so a fresh URL is embedded.
                untrackObjectUrl(src)
                bumpAssetRev()
            }
        }
        bodyRoot?.addEventListener('error', onError, true)
        return () => {
            bodyRoot?.removeEventListener('error', onError, true)
        }
    })

    let illustrationWidth = $derived.by(() => {
        const targetCharacter = chatTarget?.characterId === activeSelection.chaId
            ? getProvidedCharacter(character)
            : null;
        const targetIsGroup = targetCharacter?.type === "group";
        return resolveIllustrationSettings(
            appSettings.illustration,
            targetIsGroup ? undefined : targetCharacter?.illustration,
        ).displayWidth;
    })

    const illustrationMounts = new SvelteMap<string, { host: Element; component: ReturnType<typeof mount> }>();
    onDestroy(() => {
        for (const { component } of illustrationMounts.values()) void unmount(component);
        illustrationMounts.clear();
    });

    /**
     * Unmounts illustration slots whose host element no longer matches the
     * current binding.
     *
     * 현재 바인딩과 호스트 요소가 더 이상 일치하지 않는 삽화 슬롯을 마운트
     * 해제합니다.
     *
     * @param hosts - Current binding hosts keyed by slot key. 슬롯 키로 매핑된 현재 바인딩 호스트입니다.
     */
    function unmountStaleIllustrations(hosts: SvelteMap<string, IllustrationHost>) {
        for (const [key, mounted] of illustrationMounts) {
            if (hosts.get(key)?.host === mounted.host) continue;
            void unmount(mounted.component);
            illustrationMounts.delete(key);
        }
    }

    /**
     * Mounts IllustrationSlot components for bindings without a live mount,
     * parsing the target key with a concrete schema.
     *
     * 활성 마운트가 없는 바인딩에 대해 구체적인 스키마로 대상 키를 파싱하여
     * IllustrationSlot 컴포넌트를 마운트합니다.
     *
     * @param hosts - Current binding hosts keyed by slot key. 슬롯 키로 매핑된 현재 바인딩 호스트입니다.
     * @param targetKey - Serialized execution target key. 직렬화된 실행 대상 키입니다.
     */
    function mountMissingIllustrations(hosts: SvelteMap<string, IllustrationHost>, targetKey: string) {
        for (const [key, { id, host }] of hosts) {
            if (illustrationMounts.has(key)) continue;
            const parsedTargetKey: unknown = JSON.parse(targetKey);
            const [characterId, chatId, messageId] = illustrationTargetKeySchema.parse(parsedTargetKey);
            const component = mount(IllustrationSlot, { target: host, props: {
                target: { characterId, chatId, messageId, illustrationId: id },
                get width() { return illustrationWidth; },
                get hideImages() { return appSettings.hideAllImages; },
            } });
            illustrationMounts.set(key, { host, component });
        }
    }

    /**
     * Synchronizes mounted IllustrationSlot components with the current
     * binding list: stale slots are unmounted and missing slots are mounted.
     *
     * 현재 바인딩 목록과 마운트된 IllustrationSlot 컴포넌트를 동기화합니다:
     * 오래된 슬롯은 해제하고 없는 슬롯은 마운트합니다.
     *
     * @param root - Parsed message root element. 파싱된 메시지 루트 요소입니다.
     * @param targetKey - Serialized execution target key. 직렬화된 실행 대상 키입니다.
     * @param bindings - Illustration bindings from the parser. 파서가 만든 삽화 바인딩입니다.
     * @param rawStreaming - Whether raw streaming is rendered. 원본 스트리밍이 렌더링되는지 여부입니다.
     */
    function syncIllustrationMounts(root: HTMLElement | null | undefined, targetKey: string, bindings: IllustrationBinding[], rawStreaming: boolean) {
        const hosts = new SvelteMap<string, IllustrationHost>();
        if (root && targetKey && !rawStreaming) {
            for (const { id, index } of bindings) {
                const host = root.querySelector(`[data-risu-illustration="${index}"]`);
                if (host) hosts.set(`${targetKey}:${id}`, { id, host });
            }
        }
        unmountStaleIllustrations(hosts);
        mountMissingIllustrations(hosts, targetKey);
    }

    $effect(() => {
        const parsed = markParsingResult;
        const targetKey = illustrationTargetKey;
        const parsedBindings: unknown = JSON.parse(illustrationBindings);
        const bindings = illustrationBindingsSchema.parse(parsedBindings);
        const root = bodyRoot;
        const rawStreaming = shouldRenderRawStreaming;
        let cancelled = false;
        void parsed.then(async () => {
            await tick();
            if (cancelled) return;
            syncIllustrationMounts(root, targetKey, bindings, rawStreaming);
        }).catch(() => {});
        return () => { cancelled = true; };
    })
 </script>

{#if shouldRenderRawStreaming}
    <span class="whitespace-pre-wrap">{rawStreamingText}</span>
{:else}
    <span class="contents" use:safeHtml={translationLoadingHtml}></span>
    <span class="contents" use:safeHtml={addMetadataToElement(trimMarkdown(parsedHtml), modelShortName)}></span>
{/if}