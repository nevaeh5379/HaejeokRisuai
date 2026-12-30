<script lang="ts">
    import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { getChatScreenContext } from "./chatScreenContext.svelte";
    import {
        CHAT_BODY_SETTINGS_KEYS,
        mergeChatBodySettings,
    } from "./chatHelpers";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
import isEqual from "lodash/isEqual"
    import { sleep } from "src/ts/util/util"
    import { alertError } from "../../ts/gui/alert"
    import { addMetadataToElement, getDistance, ParseMarkdown, postTranslationParse, trimMarkdown, type CbsConditions,  } from "../../ts/parser/parser.svelte"
    import { getLLMCache, translateHTML } from "../../ts/translator/translator"
    import type { CharacterRuntimeFields } from "../../ts/character/characterParseFields"
    import { resolveCurrentChatAsset } from "src/ts/chat/chatAssetResolver";
    import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
    import { getFileSrc, isLiveObjectUrl, onBlobUrlsRevoked, untrackObjectUrl } from "src/ts/core/globalApi.svelte";
    import { isTauriAssetUrl } from "src/ts/media/mediaSrc";
    import { mount, unmount, tick, onDestroy, untrack } from "svelte";
    import { SvelteMap } from "svelte/reactivity";
    import IllustrationSlot from "./IllustrationSlot.svelte";
    import { safeHtml } from "../Playground/PlaygroundSafeHtml";
import type { Message } from "@risuai/protocol/domain/database.ts";
    import { resolveIllustrationSettings } from "@risuai/protocol/src/illustration.ts";
    import {
        illustrationDisplayLayoutEntries,
        type IllustrationBinding,
    } from "src/ts/process/illustration/illustrationDisplay";

    interface Props {
        character?: CharacterRuntimeFields|string|null
        firstMessage?: boolean
        idx?: number
        msgDisplay?: string
        name?: string
        role: string|null
        translated: boolean
        translating: boolean
        retranslate: boolean
        renderRevision?: number
        reloadKey?: string
        bodyRoot?: HTMLElement|null
        modelShortName: string
        renderRawStreaming?: boolean
        rawStreamingText?: string
        isStreaming?: boolean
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
        reloadKey = '',
        bodyRoot,
        modelShortName = '',
        renderRawStreaming = false,
        rawStreamingText = '',
        isStreaming = false,
        chatTarget,
        sourceMessage,
    }: Props =  $props()

    /**
     * Exposes the received message name for parent tooling and debugging.
     * 상위 도구 및 디버깅용 수신 메시지 이름을 반환함.
     */
    export function getMessageName(): string | undefined {
        return name
    }

    type IllustrationTarget = {
        characterId: string;
        chatId: string;
        messageId: string;
    };
    type IllustrationHost = { id: string; host: Element };

    let translationLoadingHtml = $state('')
    const sharedChatScreen = getChatScreenContext();
    const settingsQuery = sharedChatScreen
        ? null
        : createSqlQuery({
              query: async () => {
                  trackSettingKeys(CHAT_BODY_SETTINGS_KEYS);
                  const sql = await getSqlStorage();
                  return sql.setting.getMany(CHAT_BODY_SETTINGS_KEYS);
              },
          });
    const appSettings = $derived(
        sharedChatScreen
            ? sharedChatScreen.chatBodySettings
            : mergeChatBodySettings(settingsQuery?.data),
    );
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

    /**
     * Reads the minimal character fields ChatBody needs from SQL storage,
     * reusing the parent `DefaultChatScreen` context when available.
     * ChatBody에 필요한 최소 캐릭터 필드를 SQL 저장소에서 읽으며,
     * 상위 `DefaultChatScreen` 컨텍스트가 있으면 재사용함.
     *
     * @returns Minimal character fields, or null when no character is selected. 최소 캐릭터 필드. 선택된 캐릭터가 없으면 null.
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
     * 객체 타입의 `character` prop을 렌더링 소스로 반환하며, 문자열과 null은 무시함.
     *
     * @param value - Character prop value. 캐릭터 prop 값.
     * @returns Renderable character source, or null when unavailable. 렌더링 가능한 캐릭터 소스. 사용 불가 시 null.
     */
    function getProvidedCharacter(
        value: CharacterRuntimeFields | string | null,
    ): BodyCharacterSource | null {
        if (!value || typeof value === "string") return null;
        return value;
    }

    let lazyCharacter: BodyCharacterSource | null = null
    let lazyCharacterLoaded = false
    let lastCharArg:string|CharacterRuntimeFields|null = null
    let lastChatId = -10
    let lastAutoTranslate: boolean | null = null
    let lastIsStreaming: boolean | null = null
    let previousStableCharArg: CharacterRuntimeFields | string = ""
    let pendingPreParsed: {
        data: string
        chatID: number
        mode: "notrim" | "pretranslate"
        html: string
    } | null = null
    // Bumped when a blob URL embedded in parsed HTML was revoked by asset
    // cache eviction, so the memoized HTML must be rebuilt. Without this,
    // low-spec eviction makes images vanish until a manual reload.
    let assetRev = $state(0)
    let lastRenderedRevision: string | null = null

    let autoTranslate = $derived(appSettings.autoTranslate)
    let autoTranslateCachedOnly = $derived(appSettings.autoTranslateCachedOnly)
    let translatorType = $derived(appSettings.translatorType)
    let translateBeforeHTMLFormatting = $derived(appSettings.translateBeforeHTMLFormatting)
    let legacyTranslation = $derived(appSettings.legacyTranslation)
    let showTranslationLoading = $derived(appSettings.showTranslationLoading)

    let stableCharArg = $derived.by(() => {
        const next = character ?? ""
        if (isEqual(previousStableCharArg, next)) return previousStableCharArg
        previousStableCharArg = next
        return next
    })

    function getCbsCondition(): CbsConditions {
        return {
            firstmsg: firstMessage,
            chatRole: role ?? undefined,
        }
    }

    let shouldRenderRawStreaming = $derived(renderRawStreaming && !translated && !retranslate)

    // SQL hydration may replace the target object without changing the chat.
    let previousParsingTarget: ChatExecutionTarget | undefined = undefined

    /**
     * Checks whether two execution targets carry identical fields so reactive
     * derivations avoid JSON round-trips and redundant re-parses.
     * 두 실행 대상이 동일한 필드를 가지는지 비교해 반응형 파생에서 JSON
     * 왕복 직렬화와 불필요한 재파싱을 방지함.
     *
     * @param prev - Previous execution target. 이전 실행 대상.
     * @param next - Candidate execution target. 후보 실행 대상.
     * @returns `true` when both targets are equivalent. 두 대상이 동일하면 `true`.
     */
    function sameChatExecutionTarget(
        prev: ChatExecutionTarget | undefined,
        next: ChatExecutionTarget | undefined,
    ): boolean {
        if (prev === next) return true
        if (!prev || !next) return false
        return (
            prev.characterId === next.characterId &&
            prev.chatId === next.chatId &&
            prev.authorNoteContent === next.authorNoteContent &&
            isEqual(prev.globalVariables, next.globalVariables)
        )
    }

    let parsingTarget: ChatExecutionTarget | undefined = $derived.by(() => {
        if (sameChatExecutionTarget(previousParsingTarget, chatTarget)) {
            return previousParsingTarget
        }
        previousParsingTarget = chatTarget
        return chatTarget
    })

    interface MarkParsingOptions {
        data: string
        charArg: string | CharacterRuntimeFields
        chatID: number
        requestedRevision: string
        tries: number
    }

    interface CachedLookupResult {
        cache: string | null
        preParsed?: {
            mode: "notrim" | "pretranslate"
            html: string
        }
    }

    /**
     * Looks up the LLM translation cache for the message, parsing it first
     * when translation happens after HTML formatting and returning the parsed
     * HTML so callers can reuse it without running `ParseMarkdown` twice.
     *
     * 번역이 HTML 서식화 뒤에 발생하는 경우 먼저 파싱한 뒤 메시지의
     * LLM 번역 캐시를 조회하며, 호출자가 `ParseMarkdown`을 두 번 실행하지
     * 않도록 파싱된 HTML을 함께 반환함.
     *
     * @param data - Message source text. 메시지 원문 텍스트.
     * @param charArg - Character argument for parsing. 파싱용 캐릭터 인자.
     * @param chatID - Chat id owning the message. 메시지를 소유한 채팅 id.
     * @returns Cached translation and optional pre-parsed HTML. 캐시된 번역과 선택적 사전 파싱 HTML.
     */
    async function lookupLLMCache(
        data: string,
        charArg: string | CharacterRuntimeFields,
        chatID: number,
    ): Promise<CachedLookupResult> {
        if (translateBeforeHTMLFormatting) {
            return { cache: await getLLMCache(data) }
        }
        const mode = legacyTranslation ? "notrim" : "pretranslate"
        const marked = await ParseMarkdown(data, charArg, mode, chatID, getCbsCondition(), parsingTarget)
        return {
            cache: await getLLMCache(marked),
            preParsed: { mode, html: marked },
        }
    }

    /**
     * Decides whether the message should be translated: cached-only LLM mode
     * consults the cache, any other auto-translate mode accepts unconditionally.
     *
     * 메시지 번역 여부를 판단함. 캐시 전용 LLM 모드는 캐시를 참조하고,
     * 그 외 자동 번역 모드는 조건 없이 허용함.
     *
     * @param data - Message source text. 메시지 원문 텍스트.
     * @param charArg - Character argument for parsing. 파싱용 캐릭터 인자.
     * @param chatID - Chat id owning the message. 메시지를 소유한 채팅 id.
     * @returns Translation decision and any reusable pre-parsed HTML. 번역 여부와 재사용 가능한 사전 파싱 HTML.
     */
    async function resolveTranslateFlag(
        data: string,
        charArg: string | CharacterRuntimeFields,
        chatID: number,
    ): Promise<{ shouldTranslate: boolean; preParsed?: CachedLookupResult["preParsed"] }> {
        if (autoTranslateCachedOnly && translatorType === 'llm') {
            const lookup = await lookupLLMCache(data, charArg, chatID)
            return { shouldTranslate: lookup.cache !== null, preParsed: lookup.preParsed }
        }
        return { shouldTranslate: true }
    }

    /**
     * Consumes a matching pre-parsed HTML snapshot when the input text,
     * chat index, and parse mode still match.
     * 입력 텍스트, 채팅 인덱스, 파싱 모드가 여전히 일치하면 사전 파싱 HTML
     * 스냅샷을 소비해 반환함.
     *
     * @param data - Message source text. 메시지 원문 텍스트.
     * @param chatID - Chat id owning the message. 메시지를 소유한 채팅 id.
     * @param mode - Required parse mode. 필요한 파싱 모드.
     * @returns Reusable pre-parsed HTML, or `null` when unavailable. 재사용 가능한 사전 파싱 HTML, 없으면 `null`.
     */
    function consumePendingPreParsed(
        data: string,
        chatID: number,
        mode: "notrim" | "pretranslate",
    ): string | null {
        const snapshot = pendingPreParsed
        pendingPreParsed = null
        if (!snapshot) return null
        if (snapshot.data !== data || snapshot.chatID !== chatID || snapshot.mode !== mode) {
            return null
        }
        return snapshot.html
    }

    /**
     * Translates the message body according to the translator type and
     * legacy translation settings, toggling the `translating` indicator
     * around remote calls and remembering the character argument.
     *
     * 번역기 종류와 레거시 번역 설정에 따라 메시지 본문을 번역하며, 원거리
     * 호출 전후로 `translating` 표시를 토글하고 캐릭터 인자를 기억함.
     *
     * @param data - Message source text. 메시지 원문 텍스트.
     * @param charArg - Character argument for parsing. 파싱용 캐릭터 인자.
     * @param chatID - Chat id owning the message. 메시지를 소유한 채팅 id.
     * @returns Translated and marked-up message body. 번역 및 마크업된 메시지 본문.
     */
    async function translateMessageBody(data: string, charArg: string | CharacterRuntimeFields, chatID: number): Promise<string> {
        if (translatorType === 'llm' && translateBeforeHTMLFormatting) {
            await sleep(100)
            translating = true
            const translatedText = await translateHTML(data, false, charArg, chatID, retranslate, parsingTarget)
            translating = false
            const marked = await ParseMarkdown(translatedText, charArg, "notrim", chatID, getCbsCondition(), parsingTarget)
            lastCharArg = charArg
            return marked
        }
        if (!legacyTranslation) {
            const marked =
                consumePendingPreParsed(data, chatID, "pretranslate") ??
                await ParseMarkdown(data, charArg, "pretranslate", chatID, getCbsCondition(), parsingTarget)
            translating = true
            const translatedText = await postTranslationParse(await translateHTML(marked, false, charArg, chatID, retranslate, parsingTarget))
            translating = false
            lastCharArg = charArg
            return translatedText
        }
        const marked =
            consumePendingPreParsed(data, chatID, "notrim") ??
            await ParseMarkdown(data, charArg, "notrim", chatID, getCbsCondition(), parsingTarget)
        translating = true
        const translatedText = await translateHTML(marked, false, charArg, chatID, retranslate, parsingTarget)
        translating = false
        lastCharArg = charArg
        return translatedText
    }

    /**
     * Shows the translation spinner unless pending content is preserved.
     * 대기 중인 본문을 보존하는 경우가 아니면 번역 스피너를 표시함.
     *
     * @param preservePendingContent - Whether the pending body is kept. 대기 중 본문 보존 여부.
     */
    function showTranslationLoadingIndicator(preservePendingContent: boolean) {
        if (showTranslationLoading && !preservePendingContent) {
            translationLoadingHtml = `<div style="display:flex;justify-content:center;align-items:center;height:48px;"><div style="animation: spin 1s linear infinite; border-radius: 50%; height: 32px; width: 32px; border: 2px solid #3b82f6; border-top: 2px solid transparent;"></div></div><style>@keyframes spin { to { transform: rotate(360deg); } }</style>`
        }
    }

    /**
     * Handles a parsing failure: after the retry limit it surfaces the error
     * and returns the raw body, otherwise it retries with one more attempt.
     *
     * 파싱 실패를 처리함. 재시도 한도를 초과하면 오류를 노출하고 원문
     * 본문을 반환하며, 그 외에는 시도를 하나 늘려 재시도함.
     *
     * @param error - Caught failure value. 잡힌 실패 값.
     * @param data - Raw message body. 원문 메시지 본문.
     * @param tries - Attempts made so far. 현재까지의 시도 횟수.
     * @param options - Original parsing options. 원래 파싱 옵션.
     * @returns Retried result, or the raw body when retries are exhausted. 재시도 결과. 재시도 소진 시 원문 본문.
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
     * and schedules the `translated` update when it changed. Returns whether
     * markParsing should wait for the state change, plus any pre-parsed HTML.
     *
     * 바뀐 캐릭터/채팅을 기억하고 번역 판단을 조회한 뒤 값이 바뀐 경우에만
     * `translated` 갱신을 예약함. 상태 변경 대기 여부와 사전 파싱 HTML을 반환함.
     *
     * @param data - Message source text. 메시지 원문 텍스트.
     * @param charArg - Character argument for parsing. 파싱용 캐릭터 인자.
     * @param chatID - Chat id owning the message. 메시지를 소유한 채팅 id.
     * @returns Wait flag and optional reusable pre-parsed HTML. 대기 여부와 재사용 가능한 사전 파싱 HTML.
     */
    async function syncTranslateDecision(
        data: string,
        charArg: string | CharacterRuntimeFields,
        chatID: number,
    ): Promise<{ waitForToggle: boolean; preParsed?: CachedLookupResult["preParsed"] }> {
        lastCharArg = charArg
        lastChatId = chatID
        lastAutoTranslate = autoTranslate
        lastIsStreaming = isStreaming
        let translateText = false
        let preParsed: CachedLookupResult["preParsed"]
        try {
            if (autoTranslate && !isStreaming) {
                const resolved = await resolveTranslateFlag(data, charArg, chatID)
                translateText = resolved.shouldTranslate
                preParsed = resolved.preParsed
            }

            const lastTranslated = translated
            if (lastTranslated !== translateText) {
                if (translateText && preParsed) {
                    pendingPreParsed = { data, chatID, ...preParsed }
                }
                setTimeout(() => {
                    translated = translateText
                }, 10)
                return { waitForToggle: true }
            }
            return { waitForToggle: false, preParsed }
        } catch (error) {
            console.error(error)
        }
        return { waitForToggle: false }
    }

    /**
     * Checks whether translation state needs re-evaluation for the next parse pass.
     * 다음 파싱 패스에서 번역 상태를 다시 판정해야 하는지 확인함.
     *
     * @param charArg - Character argument for parsing. 파싱용 캐릭터 인자.
     * @param chatID - Message index being parsed. 파싱할 메시지 인덱스.
     * @returns `true` when character, message index, or auto-translate changed. 캐릭터·메시지 인덱스·자동 번역 설정이 바뀌었으면 `true`.
     */
    function needsTranslateDecisionSync(
        charArg: string | CharacterRuntimeFields,
        chatID: number,
    ): boolean {
        return (
            !isEqual(lastCharArg, charArg) ||
            chatID !== lastChatId ||
            lastAutoTranslate !== autoTranslate ||
            lastIsStreaming !== isStreaming
        )
    }

    /**
     * Executes translation parsing and resets any one-shot retranslation flag.
     * 번역 파싱을 실행하고 일회성 재번역 플래그를 초기화함.
     *
     * @param data - Message source text. 메시지 원문 텍스트.
     * @param charArg - Character argument for parsing. 파싱용 캐릭터 인자.
     * @param chatID - Message index being parsed. 파싱할 메시지 인덱스.
     * @param preservePendingContent - Whether existing content stays visible. 기존 본문 유지 여부.
     * @returns Translated HTML output. 번역된 HTML 출력.
     */
    async function runTranslationPass(
        data: string,
        charArg: string | CharacterRuntimeFields,
        chatID: number,
        preservePendingContent: boolean,
    ): Promise<string> {
        showTranslationLoadingIndicator(preservePendingContent)
        const transResult = await translateMessageBody(data, charArg, chatID)
        if (retranslate) {
            setTimeout(() => {
                retranslate = false
            }, 10)
        }
        return transResult
    }

    const markParsing = async (options: MarkParsingOptions): Promise<string | undefined> => {
        const { data, charArg, chatID, requestedRevision, tries } = options
        const preservePendingContent = lastRenderedRevision !== null && requestedRevision !== lastRenderedRevision
        try {
            let preParsed: CachedLookupResult["preParsed"]
            if (needsTranslateDecisionSync(charArg, chatID)) {
                const decision = await syncTranslateDecision(data, charArg, chatID)
                if (decision.waitForToggle) return
                preParsed = decision.preParsed
            }
            if (!isStreaming && (retranslate || translated)) {
                return await runTranslationPass(data, charArg, chatID, preservePendingContent)
            }
            if (preParsed?.mode === "notrim") {
                lastCharArg = charArg
                return preParsed.html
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
     * 매칭하기에 너무 짧으면 true를 반환함.
     *
     * @param name - Lowercased asset name. 소문자화된 자산 이름.
     */
    function isUnmatchableAssetName(name: string): boolean {
        return name.length > 200 || name.includes(':') || name.length < 3;
    }

    /**
     * Resolves a single message image against the chat asset catalog and
     * updates its attributes in place.
     *
     * 메시지의 개별 이미지를 채팅 자산 카탈로그와 대조하고 속성을 제자리에서
     * 갱신함.
     *
     * @param img - Image element to update. 갱신할 이미지 요소.
     * @param currentCharacter - Character asset source. 캐릭터 자산 소스.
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
    let illustrationLayout = $derived(illustrationDisplayLayoutEntries(msgDisplay, sourceMessage?.illustrations))
    let illustrationDisplay = $derived(illustrationLayout.display)
    // Chat normalizes the display before CBS; slot identity comes from the stored narrative.
    let illustrationBindings = $derived(
        shouldRenderRawStreaming
            ? []
            : illustrationDisplayLayoutEntries(sourceMessage?.data, sourceMessage?.illustrations).bindings,
    )
    let illustrationTarget = $derived<IllustrationTarget | null>(
        chatTarget && sourceMessage?.chatId
            ? {
                  characterId: chatTarget.characterId,
                  chatId: chatTarget.chatId,
                  messageId: sourceMessage.chatId,
              }
            : null,
    )
    // Generated inlay tokens vary in length while the rendered slot stays the same.
    // Only visible text changes may invalidate the parsing promise and its DOM.
    let parsingRetryKey = $derived(`${idx}|${illustrationDisplay.length}`)

    let effectiveRevisionKey = $derived(`${renderRevision}|${reloadKey}`)

    let markParsingResult = $derived.by(() => {
        if (shouldRenderRawStreaming) {
            return Promise.resolve<string | undefined>(undefined)
        }
        void assetRev;
        void firstMessage;
        void role;
        void parsingTarget;
        void isStreaming;
        const isTranslated = translated
        const isRetranslate = retranslate
        const isAutoTranslate = autoTranslate
        if (isTranslated || isRetranslate || isAutoTranslate) {
            void autoTranslateCachedOnly;
            void translatorType;
            void translateBeforeHTMLFormatting;
            void legacyTranslation;
            void showTranslationLoading;
        }
        const retryKey = parsingRetryKey
        if(retryKey !== lastRetryKey){
            lastRetryKey = retryKey
            assetRetries = 0
        }
        const data = illustrationDisplay
        const charArg = stableCharArg
        const chatID = idx
        const requestedRevision = effectiveRevisionKey
        return untrack(() => markParsing({
            data,
            charArg,
            chatID,
            requestedRevision,
            tries: 0,
        }))
    })
    // Keep one HTML block alive. An await block can switch through its pending
    // branch when upstream props are refreshed, replacing otherwise identical DOM.
    let parsedHtml = $state('')
    let sanitizedHtml = $derived(
        parsedHtml
            ? addMetadataToElement(trimMarkdown(parsedHtml), modelShortName)
            : '',
    )
    $effect(() => {
        if (shouldRenderRawStreaming) return;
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
        const root = bodyRoot;
        if (!root) return;
        const onError = (e: Event) => {
            if (!(e.target instanceof HTMLImageElement)) return;
            const img = e.target;
            // A slot owns its image lifecycle; its failures must never replace the chat body.
            if (img.closest('[data-risu-illustration-image]')) return;
            const src = img.getAttribute('src') || ''
            if (src.startsWith('blob:')) {
                // Image failed to load after its blob was evicted; re-parse
                // the message so a fresh URL is embedded.
                untrackObjectUrl(src)
                bumpAssetRev()
            }
        }
        root.addEventListener('error', onError, true)
        return () => {
            root.removeEventListener('error', onError, true)
        }
    })

    $effect(() => {
        if (shouldRenderRawStreaming) return;
        const html = sanitizedHtml;
        if (!html || !html.includes('<img')) return;
        let cancelled = false;
        void tick().then(() => {
            if (!cancelled) void checkImg();
        });
        return () => { cancelled = true; };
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
     * 해제함.
     *
     * @param hosts - Current binding hosts keyed by slot key. 슬롯 키로 매핑된 현재 바인딩 호스트.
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
     * IllustrationSlot 컴포넌트를 마운트함.
     *
     * @param hosts - Current binding hosts keyed by slot key. 슬롯 키로 매핑된 현재 바인딩 호스트.
     * @param targetKey - Serialized execution target key. 직렬화된 실행 대상 키.
     */
    function mountMissingIllustrations(
        hosts: SvelteMap<string, IllustrationHost>,
        target: IllustrationTarget | null,
    ) {
        if (!target) return;
        const { characterId, chatId, messageId } = target;
        for (const [key, { id, host }] of hosts) {
            if (illustrationMounts.has(key)) continue;
            const component = mount(IllustrationSlot, { target: host, props: {
                target: { characterId, chatId, messageId, illustrationId: id },
                get sourceIllustrations() { return sourceMessage?.illustrations; },
                get hasSourceMessage() { return sourceMessage !== undefined; },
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
     * 현재 바인딩 목록과 마운트된 IllustrationSlot 컴포넌트를 동기화함.
     * 오래된 슬롯은 해제하고 없는 슬롯은 마운트함.
     *
     * @param root - Parsed message root element. 파싱된 메시지 루트 요소.
     * @param target - Execution target metadata. 실행 대상 메타데이터.
     * @param bindings - Illustration bindings from the parser. 파서가 만든 삽화 바인딩.
     * @param rawStreaming - Whether raw streaming is rendered. 원본 스트리밍 렌더링 여부.
     */
    function syncIllustrationMounts(
        root: HTMLElement | null | undefined,
        target: IllustrationTarget | null,
        bindings: readonly IllustrationBinding[],
        rawStreaming: boolean,
    ) {
        untrack(() => {
            const hosts = new SvelteMap<string, IllustrationHost>();
            if (root && target && !rawStreaming && bindings.length > 0) {
                const targetPrefix = `${target.characterId}:${target.chatId}:${target.messageId}`;
                for (const { id, index } of bindings) {
                    const host = root.querySelector(`[data-risu-illustration="${index}"]`);
                    if (host) hosts.set(`${targetPrefix}:${id}`, { id, host });
                }
            }
            unmountStaleIllustrations(hosts);
            mountMissingIllustrations(hosts, target);
        });
    }

    $effect(() => {
        const rawStreaming = shouldRenderRawStreaming;
        const root = bodyRoot;
        const target = illustrationTarget;
        const bindings = illustrationBindings;
        if (rawStreaming) {
            syncIllustrationMounts(root, target, bindings, true);
            return;
        }
        const parsed = markParsingResult;
        let cancelled = false;
        void parsed.then(async () => {
            await tick();
            if (cancelled) return;
            syncIllustrationMounts(root, target, bindings, false);
        }).catch(() => {});
        return () => { cancelled = true; };
    })
 </script>

{#if shouldRenderRawStreaming}
    <span class="whitespace-pre-wrap">{rawStreamingText}</span>
{:else}
    <span class="contents" use:safeHtml={translationLoadingHtml}></span>
    <span class="contents" use:safeHtml={sanitizedHtml}></span>
{/if}