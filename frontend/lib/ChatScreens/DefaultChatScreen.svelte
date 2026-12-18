<script lang="ts">

    import Suggestion from './Suggestion.svelte';
    import { CameraIcon, DatabaseIcon, DicesIcon, ExternalLinkIcon, FileText, GlobeIcon, ImagePlusIcon, LanguagesIcon, Laugh, MenuIcon, MicOffIcon, PackageIcon, Plus, RefreshCcwIcon, ReplyIcon, Send, StepForwardIcon, XIcon, BrainIcon, ArrowDown, ArrowUp, SparkleIcon, CompassIcon, ChevronRightIcon } from "@lucide/svelte";
    import { isTauriWindows } from "src/ts/platform";
    import { selectedCharID, PlaygroundStore, hypaV3ModalOpen, ScrollToMessageStore, additionalChatMenu, additionalFloatingActionButtons, easyPanelStore, chatPanelStore, startupPhase, onboardingModalStore } from "../../ts/stores.svelte";
    import { createSimpleCharacter } from "../../ts/character/convert";
    import { tick, untrack } from 'svelte';
    import { get } from 'svelte/store';
    import Chat from "./Chat.svelte";
import type { Message } from "@risuai/protocol/domain/database.ts";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
    import { diffChatUpdate, snapshotChatFields } from "src/ts/storage/sql/character/chatPatchDiff";
    import { saveChatMessage, commitChatMessages } from 'src/ts/storage/sql/messagePersistence';
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { CHARACTER_KEYS, type CharacterFields, type CharacterUpdate } from "@risuai/protocol/domain/character.ts";
    import type { ChatFields, ExactChatUpdate } from "@risuai/protocol/domain/chat.ts";
    import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
    import { getCharImage } from "../../ts/character/image";
    import { activeGenerationChatIds, chatProcessStages, getChatProcessStage } from "../../ts/process/chat/runtimeState";
    import { sleep } from "../../ts/util";
    import { language } from "../../lang";
    import { alertError, alertNormal, alertWait, showHypaV2Alert } from "../../ts/alert";
    import { processScript } from "src/ts/process/scripts";
    import CreatorQuote from "./CreatorQuote.svelte";
    import LiquidMergeSpinner from "../UI/LiquidMergeSpinner.svelte";
    import MainMenu from '../UI/MainMenu.svelte';
    import AssetInput from './AssetInput.svelte';
    import { aiLawApplies, chatFoldedState, chatFoldedStateMessageIndex, downloadFile } from 'src/ts/globalApi.svelte';
    import { resolveRerollTarget } from 'src/ts/chatReroll';
    import { v4 } from 'uuid';
    import { getInlayAsset } from 'src/ts/process/files/inlays';
    import { ConnectionOpenStore } from 'src/ts/sync/multiuserState';
    import { coldStorageHeader, preLoadChat } from 'src/ts/process/coldstorage.svelte';
    import Chats from './Chats.svelte';
    import ChatTabs from './ChatTabs.svelte';
    import { chatTabsStore, navigateToChatTab } from 'src/ts/chatTabs.svelte';
    import Button from '../UI/GUI/Button.svelte';
    import PluginDefinedIcon from '../Others/PluginDefinedIcon.svelte';
    import { getAdditionalChatLoadPages, getInitialChatLoadPages } from 'src/ts/chatLoadPages';
    import { getMimeType } from 'src/ts/media';
    import { compactChatMessages } from 'src/ts/storage/sql/chatMemoryControl';
    import { getSqlStorage } from 'src/ts/storage/sql/sqlStorageFactory';
    import { openLogExporter } from 'src/ts/logexporter/index';
    import LogExporterModal from 'src/lib/LogExporter/LogExporterModal.svelte';
    import GenerationStatsFloat from './GenerationStatsFloat.svelte';
    import { androidComposerPrefill, clearAndroidComposerPrefill } from 'src/ts/android/androidNativeEntryState';
    import { triggerAndroidHaptic } from 'src/ts/android/androidNativeIntegration';
    import {
        getNextFirstMessageIndex,
        getPreviousFirstMessageIndex,
        getSelectedFirstMessage,
        normalizeFirstMessageIndex,
    } from 'src/ts/firstMessageSelection';

    async function updateActiveCharacter(patch: CharacterUpdate, storage?: ISqlStorage) {
        const chaId = activeSelection.chaId
        if (!chaId) return
        const sql = storage ?? (await getSqlStorage())
        await sql.character.update(chaId, patch)
    }

    async function updateActiveChat<T extends ExactChatUpdate<T>>(patch: T, storage?: ISqlStorage) {
        const chatId = activeSelection.chatId
        if (!chatId) return
        const sql = storage ?? (await getSqlStorage())
        await sql.chat.update(chatId, patch)
    }

    async function loadActivePersona(storage?: ISqlStorage) {
        const sql = storage ?? (await getSqlStorage())
        const active = await sql.persona.active.get()
        if (active) return active.get()
        const first = await sql.persona.list(
            { offset: 0, limit: 1 },
            "name",
            "icon",
            "personaPrompt",
            "note",
            "largePortrait",
        )
        return first[0] ?? null
    }

    async function loadPersonaById(id: string, storage?: ISqlStorage) {
        const sql = storage ?? (await getSqlStorage())
        try {
            return await sql.persona.read(id)
        } catch {
            return null
        }
    }

    async function openOnboarding() {
        const chaId = activeSelection.chaId
        const chatId = activeSelection.chatId
        if (!chaId || !chatId) return
        const target = { characterId: chaId, chatId }
        await preLoadChat()
        messagesQuery.refresh()
        onboardingModalStore.target = target
        onboardingModalStore.open = true
    }

    import { getActiveOnboarding, isOnboardingPending } from 'src/ts/onboarding';

    const CHAT_READ_KEYS: [keyof ChatFields, ...(keyof ChatFields)[]] = [
        "id",
        "characterId",
        "position",
        "lastDate",
        "activeBranchId",
        "note",
        "globalAuthorNoteId",
        "name",
        "localLore",
        "sdData",
        "supaMemoryData",
        "hypaV2Data",
        "lastMemory",
        "suggestMessages",
        "isStreaming",
        "activeStreamingDisplayOptimizationMode",
        "scriptstate",
        "modules",
        "bindedPersona",
        "fmIndex",
        "hypaV3Data",
        "folderId",
        "bookmarks",
        "useLocallySetGlobalVariables",
        "GLGlobalVariables",
        "onboardingDone",
        "btwSessions",
        "activeBtwSessionId",
    ];

    const chatSettingsKeys = [
        "lowSpecMode",
        "chatEdgeFadeSize",
        "chatEdgeFadeCurve",
        "useSayNothing",
        "useAutoTranslateInput",
        "newMessageButtonStyle",
        "showChatTabs",
        "chatEdgeFade",
        "fixedChatTextarea",
        "chatEdgeFadeFromBottom",
        "fixedChatTextareaBottomCover",
        "useChatSticker",
        "sendWithEnter",
        "useLiquidLoadingSpinner",
        "waitingMinigame",
        "useAutoSuggestions",
        "showMenuChatList",
        "enableRisuaiProTools",
        "showMenuHypaMemoryModal",
        "supaModelType",
        "hypav2",
        "hypaV3",
        "translator",
        "sideMenuRerollButton",
        "chatLoadInitialPages",
        "chatLoadAdditionalPages",
    ] as const;
    const chatSettingsDefaults = {
        useSayNothing: false,
        useAutoTranslateInput: false,
        showChatTabs: true,
        fixedChatTextarea: false,
        useChatSticker: false,
        sendWithEnter: false,
        useAutoSuggestions: false,
        showMenuHypaMemoryModal: false,
        supaModelType: "none",
        hypav2: false,
        hypaV3: false,
        translator: "",
    };
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(chatSettingsKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(chatSettingsKeys);
        },
    });
    const appSettings = $derived({
        ...chatSettingsDefaults,
        ...(settingsQuery.data ?? {}),
    });
    const activeCharacterQuery = createSqlQuery({
        domains: ["character"],
        query: async () => {
            const chaId = activeSelection.chaId;
            if (!chaId) return null;
            const sql = await getSqlStorage();
            return sql.character.read(
                chaId,
                ...(CHARACTER_KEYS as [keyof CharacterFields, ...(keyof CharacterFields)[]]),
            );
        },
    });
    const activeChatQuery = createSqlQuery({
        domains: ["chat"],
        query: async () => {
            const chatId = activeSelection.chatId;
            if (!chatId) return null;
            const sql = await getSqlStorage();
            return sql.chat.read(chatId, ...CHAT_READ_KEYS);
        },
    });
    const messagesQuery = createSqlQuery({
        domains: ["message", "chat", "branch"],
        query: async () => {
            const chatId = activeSelection.chatId;
            if (!chatId) return [];
            const sql = await getSqlStorage();
            return sql.message.list(chatId, { mode: "full" });
        },
    });
    const activePresetQuery = createSqlQuery({
        domains: ["preset"],
        query: async () => {
            const sql = await getSqlStorage();
            const active = await sql.preset.active.get();
            const targetId =
                active?.id ?? (await sql.preset.list({ offset: 0, limit: 1 }))[0]?.id ?? null;
            if (!targetId) return null;
            const fields = await sql.preset.read(targetId, "subModel", "autoSuggestClean");
            return { ...fields, id: targetId };
        },
    });
    const activePreset = $derived({
        subModel: activePresetQuery.data?.subModel ?? "",
        autoSuggestClean: activePresetQuery.data?.autoSuggestClean ?? true,
    });
    const presetMetaQuery = createSqlQuery({
        domains: ["preset"],
        query: async () => {
            const sql = await getSqlStorage();
            const active = await sql.preset.active.get();
            return active?.id ?? null;
        },
    });
    const userPersonaQuery = createSqlQuery({
        domains: ["persona", "chat"],
        query: async () => {
            const chatId = activeSelection.chatId;
            const sql = await getSqlStorage();
            const chat = chatId
                ? await sql.chat.read(chatId, "bindedPersona")
                : null;
            const binded = chat?.bindedPersona
                ? await loadPersonaById(chat.bindedPersona, sql)
                : null;
            const persona = binded ?? (await loadActivePersona(sql));
            return {
                currentUsername: persona?.name ?? "User",
                userIconPortrait: persona?.largePortrait ?? false,
                userIcon: persona?.icon ?? "",
            };
        },
    });

    let lowSpecMode = $derived(appSettings.lowSpecMode === true)

    const loadPlaygroundMenu = () => import('../Playground/PlaygroundMenu.svelte').then(m => m.default);

    const loadDinoGame = () => import('./WaitingDinoGame.svelte').then(m => m.default);
    let minigameDismissed = $state(false)
    let minigameWasGenerating = false
    let minigameActive = $state(false)
    let minigameShouldBeFrozen = $state(false)
    let dinoGameInstance: {
        freezeGame?: (message?: string) => void
        resetGame?: () => void
    } | undefined = $state()

    interface Props {
        openModuleList?: boolean;
        openChatList?: boolean;
        customStyle?: string;
        groupId?: string;
        reserveSidebarSpace?: boolean;
        allowSplit?: boolean;
        showTabBar?: boolean;
    }

    let messageInput:string = $state('')
    let messageInputTranslate:string = $state('')
    let openMenu = $state(false)
    let loadPages = $state(getInitialChatLoadPages(appSettings))
    let loadPagesCharacterId = -1
    let loadPagesChatPage = -1
    let loadPagesChatId: string | null = null
    let autoMode = $state(false)
    let doingChatInputTranslate = false
    let toggleStickers:boolean = $state(false)
    let fileInput:string[] = $state([])
    let showNewMessageButton = $state(false)
    let chatsInstance: any = $state()
    let chatScrollContainer: HTMLDivElement | undefined = $state()
    const getEdgeFadeGradient = (direction: 'to bottom' | 'to top', curve: string) => {
        if (curve === 'linear') {
            return `linear-gradient(${direction}, ` +
                `var(--color-bgcolor) 0%, ` +
                `color-mix(in srgb, var(--color-bgcolor) 80%, transparent) 20%, ` +
                `color-mix(in srgb, var(--color-bgcolor) 60%, transparent) 40%, ` +
                `color-mix(in srgb, var(--color-bgcolor) 40%, transparent) 60%, ` +
                `color-mix(in srgb, var(--color-bgcolor) 20%, transparent) 80%, ` +
                `color-mix(in srgb, var(--color-bgcolor) 0%, transparent) 100%)`
        }
        if (curve === 'ease-out') {
            return `linear-gradient(${direction}, ` +
                `var(--color-bgcolor) 0%, ` +
                `color-mix(in srgb, var(--color-bgcolor) 95%, transparent) 15%, ` +
                `color-mix(in srgb, var(--color-bgcolor) 85%, transparent) 30%, ` +
                `color-mix(in srgb, var(--color-bgcolor) 70%, transparent) 48%, ` +
                `color-mix(in srgb, var(--color-bgcolor) 50%, transparent) 65%, ` +
                `color-mix(in srgb, var(--color-bgcolor) 30%, transparent) 80%, ` +
                `color-mix(in srgb, var(--color-bgcolor) 12%, transparent) 92%, ` +
                `color-mix(in srgb, var(--color-bgcolor) 0%, transparent) 100%)`
        }
        if (curve === 'buffered') {
            return `linear-gradient(${direction}, ` +
                `var(--color-bgcolor) 0%, ` +
                `var(--color-bgcolor) 12%, ` +
                `color-mix(in srgb, var(--color-bgcolor) 96%, transparent) 22%, ` +
                `color-mix(in srgb, var(--color-bgcolor) 85%, transparent) 35%, ` +
                `color-mix(in srgb, var(--color-bgcolor) 68%, transparent) 50%, ` +
                `color-mix(in srgb, var(--color-bgcolor) 48%, transparent) 65%, ` +
                `color-mix(in srgb, var(--color-bgcolor) 28%, transparent) 78%, ` +
                `color-mix(in srgb, var(--color-bgcolor) 12%, transparent) 89%, ` +
                `color-mix(in srgb, var(--color-bgcolor) 0%, transparent) 100%)`
        }
        return `linear-gradient(${direction}, ` +
            `var(--color-bgcolor) 0%, ` +
            `color-mix(in srgb, var(--color-bgcolor) 98%, transparent) 8%, ` +
            `color-mix(in srgb, var(--color-bgcolor) 93%, transparent) 17%, ` +
            `color-mix(in srgb, var(--color-bgcolor) 82%, transparent) 28%, ` +
            `color-mix(in srgb, var(--color-bgcolor) 65%, transparent) 40%, ` +
            `color-mix(in srgb, var(--color-bgcolor) 45%, transparent) 53%, ` +
            `color-mix(in srgb, var(--color-bgcolor) 25%, transparent) 67%, ` +
            `color-mix(in srgb, var(--color-bgcolor) 9%, transparent) 81%, ` +
            `color-mix(in srgb, var(--color-bgcolor) 2%, transparent) 92%, ` +
            `color-mix(in srgb, var(--color-bgcolor) 0%, transparent) 100%)`
    }
    let edgeFadeSize = $derived(appSettings.chatEdgeFadeSize ?? 48)
    let edgeFadeCurve = $derived(appSettings.chatEdgeFadeCurve ?? 'cosine')
    let topFadeStyle = $derived(
        `height: ${edgeFadeSize}px; background: ${getEdgeFadeGradient('to bottom', edgeFadeCurve)};`
    )
    let bottomFadeStyle = $derived(
        `height: ${edgeFadeSize}px; background: ${getEdgeFadeGradient('to top', edgeFadeCurve)};`
    )
    let isScrollingToMessage = $state(false)
    let loadingOlderMessages = $state(false)
    let readingFromBeginning = $state(false)
    let draftTabId: string | null = null
    let {
        openModuleList = $bindable(false),
        openChatList = $bindable(false),
        customStyle = '',
        groupId,
        reserveSidebarSpace = false,
        allowSplit = false,
        showTabBar = true,
    }: Props = $props();
    let paneGroupId = $derived(groupId ?? chatTabsStore.focusedGroupId)
    let paneTab = $derived(chatTabsStore.activeTabForGroup(paneGroupId))
    let selectedCharacterIndex = $derived(get(selectedCharID))
    let currentCharacter = $derived(activeCharacterQuery.data ?? null)
    let currentChatSession = $derived(activeChatQuery.data ?? null)
    let selectedChatIndex = $derived(currentChatSession?.position ?? -1)
    let currentChat = $derived(messagesQuery.data ?? [])
    let currentChatGenerating = $derived(
        Boolean(currentChatSession?.id && $activeGenerationChatIds.has(currentChatSession.id))
    )
    let currentChatProcessStage = $derived(
        getChatProcessStage($chatProcessStages, currentChatSession?.id)
    )
    let isFocusedPane = $derived(chatTabsStore.focusedGroupId === paneGroupId)

    $effect(() => {
        // The "loading chat data" fallback must only ever be a transient
        // hydration state. If the selection or the active tab points at a
        // missing character/chat for more than a grace period, that is an
        // invariant violation — log it so deadlocks surface in diagnostics
        // without spamming during navigation frames.
        if (
            selectedCharacterIndex < 0 &&
            !paneTab
        ) return; // main-menu state, not a gate
        if (
            selectedCharacterIndex >= 0 &&
            currentCharacter &&
            selectedChatIndex >= 0 &&
            currentChatSession
        ) return; // healthy
        const stalePaneTab = paneTab
            ? { characterId: paneTab.characterId, chatId: paneTab.chatId }
            : null;
        const timer = setTimeout(() => {
            console.error(
                "[DefaultChatScreen] chat data gate stuck — invalid selection",
                {
                    selectedCharacterIndex,
                    selectedChatIndex,
                    hasCharacter: Boolean(currentCharacter),
                    paneTab: stalePaneTab,
                },
            );
        }, 2000);
        return () => clearTimeout(timer);
    })

    $effect(() => {
        // new generation session begins → show the minigame again
        if (currentChatGenerating && !minigameWasGenerating) {
            minigameDismissed = false
            minigameShouldBeFrozen = false
            if (minigameActive) {
                dinoGameInstance?.resetGame?.()
            }
            minigameActive = true
        }
        // generation finished → freeze the running game; keep it mounted for manual close
        if (!currentChatGenerating && minigameWasGenerating) {
            minigameShouldBeFrozen = true
        }
        minigameWasGenerating = currentChatGenerating
    })

    $effect(() => {
        if (minigameShouldBeFrozen) {
            dinoGameInstance?.freezeGame?.()
        }
    })

    $effect(() => {
        const activeTabId = chatTabsStore.getGroup(paneGroupId)?.activeTabId
        if (!activeTabId || activeTabId === draftTabId) return

        if (draftTabId) {
            const previousDraft = untrack(() => ({
                messageInput,
                messageInputTranslate,
                fileInput: [...fileInput],
            }))
            chatTabsStore.saveDraft(
                draftTabId,
                previousDraft.messageInput,
                previousDraft.messageInputTranslate,
                previousDraft.fileInput,
            )
        }

        const nextTab = untrack(() => chatTabsStore.tabs.find((tab) => tab.id === activeTabId))
        messageInput = nextTab?.draft ?? ''
        messageInputTranslate = nextTab?.translatedDraft ?? ''
        fileInput = [...(nextTab?.fileInput ?? [])]
        draftTabId = activeTabId
        void tick().then(() => updateInputSizeAll())
    })

    $effect(() => {
        const characterId = selectedCharacterIndex
        const chatPage = selectedChatIndex
        if(characterId !== loadPagesCharacterId || chatPage !== loadPagesChatPage){
            if(readingFromBeginning && loadPagesChatId){
                compactChatMessages(loadPagesChatId)
            }
            loadPagesCharacterId = characterId
            loadPagesChatPage = chatPage
            loadPagesChatId = activeSelection.chatId
            loadPages = getInitialChatLoadPages(appSettings)
            readingFromBeginning = false
        }
    })

    async function scrollToBottom() {
        const shouldCompactHistory = readingFromBeginning
        readingFromBeginning = false
        if(shouldCompactHistory && activeSelection.chatId){
            compactChatMessages(activeSelection.chatId)
        }
        await tick()
        chatsInstance?.scrollToLatestMessage();
    }

    async function scrollToBeginning() {
        if(isScrollingToMessage) return
        const chatId = activeSelection.chatId
        if(!chatId) return

        isScrollingToMessage = true
        openMenu = false
        readingFromBeginning = true
        loadPages = getInitialChatLoadPages(appSettings)
        showNewMessageButton = false
        try {
            await preLoadChat({ full: true })
            messagesQuery.refresh()

            showNewMessageButton = false
            await tick()

            const chatContainer = chatScrollContainer
            if(!chatContainer) return

            const images = Array.from(chatContainer.querySelectorAll('img'))
            if(images.some((img) => !img.complete)){
                await Promise.race([
                    Promise.all(images.map((img) => img.complete
                        ? Promise.resolve()
                        : new Promise<void>((resolve) => {
                            img.addEventListener('load', () => resolve(), { once: true })
                            img.addEventListener('error', () => resolve(), { once: true })
                        }))),
                    sleep(1500),
                ])
            }

            await tick()
            await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
            chatContainer.scrollTop = Math.min(0, chatContainer.clientHeight - chatContainer.scrollHeight)
            await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
            chatContainer.scrollTop = Math.min(0, chatContainer.clientHeight - chatContainer.scrollHeight)
        } finally {
            isScrollingToMessage = false
        }
    }

    async function loadOlderMessages() {
        if (loadingOlderMessages) return
        const chatId = activeSelection.chatId
        if (!chatId) return

        loadingOlderMessages = true
        try {
            loadPages += getAdditionalChatLoadPages(appSettings)
        } finally {
            loadingOlderMessages = false
        }
    }
    $effect(() => {
        if(isFocusedPane && ScrollToMessageStore.value !== -1){
            const index = ScrollToMessageStore.value
            ScrollToMessageStore.value = -1
            scrollToMessage(index)
        }
    })

    async function scrollToMessage(index: number){
        // Forces the loading of past messages not rendered on the screen
        isScrollingToMessage = true
        try {
            if(readingFromBeginning){
                readingFromBeginning = false
                await tick()
            }
            const totalMessages = currentChat.length
            const neededLoadPages = totalMessages - index + 5

            if(loadPages < neededLoadPages){
                loadPages = neededLoadPages
                await tick()
            }

            let element: Element | null = null;
            // Poll for element existence (max 5 seconds)
            for(let i = 0; i < 50; i++){
                element = document.querySelector(`[data-chat-index="${index}"]`)
                if(element) break;
                await sleep(100)
            }

            const preIndex = Math.max(0, index - 3)
            const preElement = document.querySelector(`[data-chat-index="${preIndex}"]`)
            if(preElement){
                preElement.scrollIntoView({behavior: "instant", block: "start"})
            } else {
                element?.scrollIntoView({behavior: "instant", block: "start"})
            }
            await sleep(50)

            if(element){
                // Wait for images to load to prevent layout shift
                const chatContainer = document.querySelector('.default-chat-screen');
                if(chatContainer) {
                    const images = Array.from(chatContainer.querySelectorAll('img'));
                    const promises = images.map(img => {
                        if (img.complete) return Promise.resolve();
                        return new Promise(resolve => {
                            img.onload = () => resolve(null);
                            img.onerror = () => resolve(null);
                        });
                    });
                    // Wait for all images or timeout after 4 seconds
                    await Promise.race([
                        Promise.all(promises),
                        sleep(4000)
                    ]);
                }

                element.scrollIntoView({behavior: "instant", block: "start"})

                // Small delay and scroll again to ensure position is correct after any final layout adjustments
                await sleep(50)
                element.scrollIntoView({behavior: "instant", block: "start"})

                element.classList.add('ring-2', 'ring-blue-500')
                setTimeout(() => {
                    element.classList.remove('ring-2', 'ring-blue-500')
                }, 2000)
            }
        } finally {
            isScrollingToMessage = false
        }
    }

    async function send(){
        return sendMain(false)
    }
    async function sendContinue(){
        return sendMain(true)
    }

    async function sendMain(continueResponse:boolean) {
        if(currentChatGenerating){
            return
        }
        if(readingFromBeginning){
            readingFromBeginning = false
            await tick()
            chatsInstance?.scrollToLatestMessage()
        }
        await preLoadChat({ full: true })
        messagesQuery.refresh()
        const activeChat = currentChatSession
        if(!activeChat?.id) return
        const activePersonaName = (await loadActivePersona())?.name ?? 'User'
        let messages = [...currentChat]
        let appendedUserMessage: Message | undefined

        if(messageInput.startsWith('/')){
            const { processMultiCommand } = await import('src/ts/process/command')
            const commandProcessed = await processMultiCommand(messageInput, {
                characterIndex: selectedCharacterIndex,
                chatIndex: selectedChatIndex,
            })
            if(commandProcessed !== false){
                messageInput = ''
                if (activeChat.id) void compactChatMessages(activeChat.id)
                return
            }
        }

        if(fileInput.length > 0){
            for(const file of fileInput){
                messageInput += `{{inlayed::${file}}}`
            }
            fileInput = []
        }

        void triggerAndroidHaptic('confirm')

        if(messageInput === ''){
            if((currentCharacter as { type?: string } | null)?.type !== 'group'){
                if(messages.length === 0 || messages[messages.length - 1].role !== 'user'){
                    if(appSettings.useSayNothing){
                        appendedUserMessage = {
                            role: 'user',
                            data: '*says nothing*',
                            name: $ConnectionOpenStore ? activePersonaName : undefined
                        }
                        messages.push(appendedUserMessage)
                    }
                }
            }
        }
        else{
            const char = currentCharacter
            if(char?.type === 'character'){
                const executionTarget = {
                    characterId: char.chaId,
                    chatId: activeSelection.chatId!,
                }
                const { runTrigger } = await import('src/ts/process/triggers')
                const beforeChat = snapshotChatFields(activeChat)
                const triggerResult = await runTrigger(char,'input', {
                    chat: { ...activeChat, message: messages },
                    target: executionTarget
                })
                if(triggerResult){
                    const previousIds = messages
                        .map((m) => m.chatId)
                        .filter((id): id is string => Boolean(id))
                    const replacedMessages = triggerResult.chat.message
                    messages = replacedMessages
                    await commitChatMessages(activeChat.id, replacedMessages, previousIds)
                    messagesQuery.refresh()
                    const chatPatch = diffChatUpdate(beforeChat, triggerResult.chat)
                    if(chatPatch){
                        void updateActiveChat(chatPatch)
                    }
                }

                appendedUserMessage = {
                    role: 'user',
                    data: await processScript(char,messageInput,'editinput', {}, executionTarget),
                    time: Date.now(),
                    name: $ConnectionOpenStore ? activePersonaName : undefined
                }
                messages.push(appendedUserMessage)
            }
            else{
                appendedUserMessage = {
                    role: 'user',
                    data: messageInput,
                    time: Date.now(),
                    name: $ConnectionOpenStore ? activePersonaName : undefined
                }
                messages.push(appendedUserMessage)
            }
        }
        messageInput = ''
        messageInputTranslate = ''
        if(activeChat.id && appendedUserMessage){
            // Persist before generation because request setup, cancellation, or
            // provider errors can return before the normal completion commit.
            await saveChatMessage(activeChat.id, appendedUserMessage)
        }
        await sleep(10)
        updateInputSizeAll()
        await sendChatMain(continueResponse)

    }

    async function persistBranchSwitch(chatId: string, branchId: string, _msgs: Message[]) {
        const storage = await getSqlStorage()
        await storage.branch.activate(chatId, branchId)
        void updateActiveChat({ activeBranchId: branchId })
        messagesQuery.refresh()
        return true
    }

    async function createRerollBranch(
        chatId: string,
        branchMessageIndex: number,
        parentBranchId: string,
        msgs: Message[],
    ) {
        const storage = await getSqlStorage()
        const forkMessage = msgs[branchMessageIndex]
        if(!forkMessage?.chatId) throw new Error('Cannot reroll a message without a persistent message id')
        const branch = await storage.branch.create({
            id: v4(),
            chatId,
            parentBranchId,
            forkMessageId: forkMessage.chatId,
            reason: 'reroll',
            createdAt: Date.now(),
        })
        void updateActiveChat({ activeBranchId: branch.id })
        msgs.splice(branchMessageIndex + 1)
        messagesQuery.refresh()
        return branch
    }

    async function resolveRerollAlternatives(
        chatId: string | undefined,
        branchMessageIndex: number,
        msgs: Message[],
    ) {
        if(!chatId) return null
        const storage = await getSqlStorage()
        const branches = await storage.branch.list(chatId)
        const forkMessageId = msgs[branchMessageIndex]?.chatId
        const activeId = currentChatSession?.activeBranchId
            ?? branches.find((branch) => branch.reason === 'root')?.id
        const active = branches.find((branch) => branch.id === activeId)
        if(!activeId || !active) return null
        const sameFork = active.reason === 'reroll'
            && (!active.forkMessageId || !forkMessageId || active.forkMessageId === forkMessageId)
        const parentBranchId = sameFork
            ? (active.parentBranchId ?? active.id)
            : active.id
        const siblings = branches
            .filter((branch) => branch.reason === 'reroll'
                && branch.parentBranchId === parentBranchId
                && (!forkMessageId || !branch.forkMessageId || branch.forkMessageId === forkMessageId))
            .sort((a, b) => a.createdAt - b.createdAt)
        const branchIds = [
            parentBranchId,
            ...siblings.map((branch) => branch.id).filter((id) => id !== parentBranchId),
        ]
        return {
            parentBranchId,
            branchIds,
            currentIndex: Math.max(0, branchIds.indexOf(activeId)),
        }
    }

    async function reroll(targetMessageIndex?: number) {
        if(currentChatGenerating) return

        const activeChat = currentChatSession
        if(!activeChat || currentChat.length === 0) return

        const msgs = [...currentChat]
        const target = resolveRerollTarget(msgs, targetMessageIndex)
        if(!target) return
        const { branchMessageIndex, responseMessageIndex } = target

        const alternatives = await resolveRerollAlternatives(activeChat.id, branchMessageIndex, msgs)
        if(!alternatives) return
        if(alternatives.currentIndex < alternatives.branchIds.length - 1){
            await persistBranchSwitch(activeChat.id, alternatives.branchIds[alternatives.currentIndex + 1], msgs)
            return
        }

        const sourceResponse = responseMessageIndex === null
            ? undefined
            : $state.snapshot(msgs[responseMessageIndex])
        const genId = sourceResponse?.generationInfo?.generationId
        if(genId){
            const { Prereroll } = await import('src/ts/process/prereroll')
            const preroll = Prereroll(genId)
            if(preroll && sourceResponse){
                await createRerollBranch(activeChat.id, branchMessageIndex, alternatives.parentBranchId, msgs)
                const rerolledMessage = {
                    ...sourceResponse,
                    data: preroll,
                    chatId: v4(),
                }
                msgs.push(rerolledMessage)
                await saveChatMessage(activeChat.id, rerolledMessage)
                messagesQuery.refresh()
                return
            }
        }

        openMenu = false
        await createRerollBranch(activeChat.id, branchMessageIndex, alternatives.parentBranchId, msgs)
        await sendChatMain(false)
    }

    async function unReroll(targetMessageIndex?: number) {
        if(currentChatGenerating) return

        const activeChat = currentChatSession
        if(!activeChat) return
        const msgs = [...currentChat]
        const target = resolveRerollTarget(msgs, targetMessageIndex)
        if(!target) return

        const alternatives = await resolveRerollAlternatives(activeChat.id, target.branchMessageIndex, msgs)
        if(!alternatives || alternatives.currentIndex <= 0) return
        await persistBranchSwitch(activeChat.id, alternatives.branchIds[alternatives.currentIndex - 1], msgs)
    }

    const abortControllers = new Map<string, AbortController>()

    async function sendChatMain(
        continued:boolean = false,
    ) {
        const chaId = activeSelection.chaId
        const chatId = activeSelection.chatId
        if(!chaId || !chatId) return true
        messageInput = ''
        const controller = new AbortController()
        abortControllers.set(chatId, controller)
        let completed = false
        try {
            const { sendChat } = await import('../../ts/process/index.svelte')
            completed = await sendChat(-1, {
                signal:controller.signal,
                continue:continued,
                targetCharacterId:chaId,
                targetChatId:chatId,
            })
        } catch (error) {
            console.error(error)
            alertError(error)
        } finally {
            if(abortControllers.get(chatId) === controller){
                abortControllers.delete(chatId)
            }
        }
        compactChatMessages(chatId)
        return !completed || controller.signal.aborted
    }

    async function abortChat(){
        const chatId = currentChatSession?.id
        if(!chatId) return
        const controller = abortControllers.get(chatId)
        if(controller){
            controller.abort()
            return
        }
        const { cancelNodeChatGeneration } = await import('../../ts/process/nodeRealtimeSync')
        await cancelNodeChatGeneration(chatId)
    }

    async function runAutoMode() {
        if(autoMode){
            autoMode = false
            return
        }
        const selectedChar = selectedCharacterIndex
        autoMode = true
        while(autoMode){
            const cancelled = await sendChatMain()
            if(cancelled || selectedChar !== selectedCharacterIndex){
                autoMode = false
            }
        }
    }

    let { userIconPortrait, currentUsername, userIcon } = $derived.by(() => {
        const data = userPersonaQuery.data
        return {
            currentUsername: data?.currentUsername ?? 'User',
            userIconPortrait: data?.userIconPortrait ?? false,
            userIcon: data?.userIcon ?? ''
        }
    })

    let inputHeight = $state("44px")
    // Numeric button height for sizing the liquid spinner (inputHeight is a
    // "44px"-style string that grows with the textarea content). The drops
    // travel ±53px (+blur) within the 140px box during the split phase, so
    // drawing at only 80% of the button height keeps them clear of the
    // button's top/bottom borders.
    let spinnerSize = $derived(Math.floor((parseInt(inputHeight) || 44) * 0.8))
    let inputEle: HTMLTextAreaElement | undefined = $state()
    let inputTranslateHeight = $state("44px")
    let inputTranslateEle: HTMLTextAreaElement | undefined = $state()
    let lastNativePrefillId = 0

    $effect(() => {
        const prefill = $androidComposerPrefill
        if (!prefill || prefill.id === lastNativePrefillId || !isFocusedPane) return
        if (!currentCharacter?.chaId || !currentChatSession?.id) return
        if (prefill.characterId && prefill.characterId !== currentCharacter.chaId) return
        if (prefill.chatId && prefill.chatId !== currentChatSession.id) return

        const incoming = prefill.text.trim()
        lastNativePrefillId = prefill.id
        clearAndroidComposerPrefill(prefill.id)
        if (!incoming) return
        messageInput = messageInput.trim() ? `${messageInput}\n${incoming}` : incoming
        void tick().then(() => {
            updateInputSizeAll()
            inputEle?.focus()
        })
    })

    function updateInputSizeAll() {
        updateInputSize()
        updateInputTranslateSize()
    }

    function updateInputTranslateSize() {
        if(inputTranslateEle) {
            inputTranslateEle.style.height = "0";
            inputTranslateHeight = (inputTranslateEle.scrollHeight) + "px";
            inputTranslateEle.style.height = inputTranslateHeight
        }
    }
    function updateInputSize() {
        if(inputEle){
            inputEle.style.height = "0";
            inputHeight = (inputEle.scrollHeight) + "px";
            inputEle.style.height = inputHeight
        }
    }

    $effect.pre(() => {
        updateInputSizeAll()
    });

    $effect(() => {
        updateInputSizeAll()
    });

    async function updateInputTransateMessage(reverse: boolean) {
        if(!appSettings.useAutoTranslateInput){
            return
        }
        const { isExpTranslator, translate } = await import('../../ts/translator/translator')
        if(await isExpTranslator()){
            if(!reverse){
                messageInputTranslate = ''
                return
            }
            if(messageInputTranslate === '') {
                messageInput = ''
                return
            }
            const lastMessageInputTranslate = messageInputTranslate
            await sleep(1500)
            if(lastMessageInputTranslate === messageInputTranslate){
                translate(reverse ? messageInputTranslate : messageInput, reverse).then((translatedMessage) => {
                    if(translatedMessage){
                        if(reverse)
                            messageInput = translatedMessage
                        else
                            messageInputTranslate = translatedMessage
                    }
                })
            }
            return

        }
        if(reverse && messageInputTranslate === '') {
            messageInput = ''
            return
        }
        if(!reverse && messageInput === '') {
            messageInputTranslate = ''
            return
        }
        translate(reverse ? messageInputTranslate : messageInput, reverse).then((translatedMessage) => {
            if(translatedMessage){
                if(reverse)
                    messageInput = translatedMessage
                else
                    messageInputTranslate = translatedMessage
            }
        })
    }

    async function screenShot(){
        try {
            loadPages = Infinity
            const html2canvas = await import('html-to-image');
            const chats = document.querySelectorAll('.default-chat-screen .risu-chat')
            alertWait("Taking screenShot...")
            let canvases:HTMLCanvasElement[] = []

            for(const chat of chats){
                const cnv = await html2canvas.toCanvas(chat as HTMLElement)
                alertWait("Taking screenShot... "+canvases.length+"/"+chats.length)
                canvases.push(cnv)
            }

            canvases.reverse()

            alertWait("Merging images...")

            let mergedCanvas = document.createElement('canvas');
            mergedCanvas.width = 0;
            mergedCanvas.height = 0;
            let mergedCtx = mergedCanvas.getContext('2d');
            if(!mergedCtx) throw new Error("Failed to get canvas context");

            let totalHeight = 0;
            let maxWidth = 0;
            for(let i = 0; i < canvases.length; i++) {
                let canvas = canvases[i];
                totalHeight += canvas.height;
                maxWidth = Math.max(maxWidth, canvas.width);

                mergedCanvas.width = maxWidth;
                mergedCanvas.height = totalHeight;
            }

            mergedCtx.fillStyle = 'var(--risu-theme-bgcolor)'
            mergedCtx.fillRect(0, 0, maxWidth, totalHeight);
            let indh = 0
            for(let i = 0; i < canvases.length; i++) {
                let canvas = canvases[i];
                indh += canvas.height
                mergedCtx.drawImage(canvas, 0, indh - canvas.height);
                canvases[i].remove();
            }

            if(mergedCanvas){
                const pngData = mergedCanvas.toDataURL('png').split(',').at(-1)
                if(pngData){
                    await downloadFile(`chat-${v4()}.png`, Buffer.from(pngData, 'base64'))
                }
                mergedCanvas.remove();
            }
            alertNormal(language.screenshotSaved)
            loadPages = getInitialChatLoadPages(appSettings)
        } catch (error) {
            console.error(error)
            alertError("Error while taking screenshot")
        }
    }


</script>



<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="w-full h-full relative" style={customStyle} onclick={() => {
    openMenu = false
}}>

    {#if showNewMessageButton}
        {#if (appSettings.newMessageButtonStyle === 'bottom-center' || !appSettings.newMessageButtonStyle)}
            <button class="absolute bottom-16 left-1/2 -translate-x-1/2 bg-blue-500 text-white px-4 py-2 rounded-full shadow-lg z-50 flex items-center gap-2 hover:bg-blue-600 transition-colors" onclick={scrollToBottom}>
                <ArrowDown size={16} />
                <span>{language.newMessage}</span>
            </button>
        {/if}

        {#if appSettings.newMessageButtonStyle === 'bottom-right'}
            <button class="absolute bottom-20 right-4 bg-blue-500 text-white px-4 py-2 rounded-full shadow-lg z-50 flex items-center gap-2 hover:bg-blue-600 transition-colors" onclick={scrollToBottom}>
                <ArrowDown size={16} />
                <span>{language.newMessage}</span>
            </button>
        {/if}

        {#if appSettings.newMessageButtonStyle === 'bottom-left'}
            <button class="absolute bottom-20 left-4 bg-blue-500 text-white px-4 py-2 rounded-full shadow-lg z-50 flex items-center gap-2 hover:bg-blue-600 transition-colors" onclick={scrollToBottom}>
                <ArrowDown size={16} />
                <span>{language.newMessage}</span>
            </button>
        {/if}

        {#if appSettings.newMessageButtonStyle === 'floating-circle'}
            <button class="absolute bottom-36 right-4 bg-blue-500 text-white w-12 h-12 rounded-full shadow-lg z-50 flex items-center justify-center hover:bg-blue-600 transition-colors" onclick={scrollToBottom} title="4. 원형 (우하단)">
                <ArrowDown size={20} />
            </button>
        {/if}

        {#if appSettings.newMessageButtonStyle === 'right-center'}
            <button class="absolute top-1/2 right-2 -translate-y-1/2 bg-blue-500 text-white px-2 py-3 rounded-l-lg shadow-lg z-50 flex flex-col items-center gap-1 hover:bg-blue-600 transition-colors" onclick={scrollToBottom}>
                <ArrowDown size={14} />
                <span class="text-xs writing-mode-vertical">{language.newMessage}</span>
            </button>
        {/if}

        {#if appSettings.newMessageButtonStyle === 'top-bar'}
            <button class="absolute top-2 left-1/2 -translate-x-1/2 bg-blue-500 text-white px-6 py-1.5 rounded-full shadow-lg z-50 flex items-center gap-2 hover:bg-blue-600 transition-colors text-sm" onclick={scrollToBottom}>
                <ArrowDown size={14} />
                <span>{language.newMessage}</span>
            </button>
        {/if}
    {/if}
    {#if isScrollingToMessage}
        <div class="absolute inset-0 z-50 flex items-center justify-center bg-black/50 text-white text-xl font-bold backdrop-blur-sm">
            Loading...
        </div>
    {/if}
    {#if selectedCharacterIndex < 0 && !paneTab}
        {#if $PlaygroundStore === 0}
            <MainMenu />
        {:else}
            {#await loadPlaygroundMenu() then PlaygroundMenu}
                <PlaygroundMenu />
            {/await}
        {/if}
    {:else if selectedCharacterIndex < 0 || !currentCharacter || selectedChatIndex < 0 || !currentChatSession}
        <div class="h-full w-full flex items-center justify-center text-textcolor2 bg-bgcolor">
            {language.loadingChatData}
        </div>
    {:else}
        <div
            class="default-chat-pane relative h-full w-full min-h-0 flex flex-col"
            class:has-chat-tabs={showTabBar && (appSettings.showChatTabs ?? true)}
            onpointerdowncapture={() => {
                const activeTab = chatTabsStore.activeTabForGroup(paneGroupId)
                if(chatTabsStore.focusedGroupId !== paneGroupId){
                    chatTabsStore.focusGroup(paneGroupId)
                    if(activeTab) void navigateToChatTab(activeTab.id)
                }
            }}
        >
            <div class="rs-linux-csd-header-spacer shrink-0" aria-hidden="true"></div>
            {#if showTabBar}
                <ChatTabs groupId={paneGroupId} reserveSidebarSpace={reserveSidebarSpace} allowSplit={allowSplit} />
            {/if}
            {#if appSettings.chatEdgeFade}
                <div
                    class="pointer-events-none absolute left-0 right-0 z-20 rs-chat-edge-fade-top"
                    class:top-0={!showTabBar || appSettings.showChatTabs === false}
                    class:top-10={showTabBar && (appSettings.showChatTabs ?? true)}
                    style={topFadeStyle}
                    aria-hidden="true"
                ></div>
                {#if !appSettings.fixedChatTextarea || appSettings.chatEdgeFadeFromBottom}
                    <div
                        class="pointer-events-none absolute bottom-0 left-0 right-0 z-20 rs-chat-edge-fade-bottom"
                        style={bottomFadeStyle}
                        aria-hidden="true"
                    ></div>
                {/if}
            {/if}
            <div
                bind:this={chatScrollContainer}
                class="grow min-h-0 w-full flex flex-col-reverse overflow-y-auto relative default-chat-screen"
                onscroll={async (e) => {
            const chatTarget = e.target as HTMLElement;
            const scrolledFromTop = chatTarget.scrollHeight - chatTarget.clientHeight + chatTarget.scrollTop
            const reachedPaginationEdge = readingFromBeginning
                ? Math.abs(chatTarget.scrollTop) < 100
                : scrolledFromTop < 100
            if(reachedPaginationEdge){
                if(currentChat.length > loadPages){
                    const anchorIndex = readingFromBeginning
                        ? Math.min(currentChat.length - 1, Math.max(0, loadPages - 1))
                        : -1
                    const anchorElement = anchorIndex >= 0
                        ? chatTarget.querySelector(`[data-chat-index="${anchorIndex}"]`) as HTMLElement | null
                        : null
                    const anchorTop = anchorElement?.getBoundingClientRect().top

                    loadPages += getAdditionalChatLoadPages(appSettings)

                    if(readingFromBeginning && anchorElement && anchorTop !== undefined){
                        await tick()
                        const newAnchorTop = anchorElement.getBoundingClientRect().top
                        chatTarget.scrollTop += newAnchorTop - anchorTop
                    }
                } else if (!readingFromBeginning && currentChat.length > loadPages) {
                    await loadOlderMessages()
                }
            }
            const chatsContainer = (appSettings.fixedChatTextarea && chatTarget.children[1]) ? chatTarget.children[1] : chatTarget.children[0];
            const lastEl = chatsContainer?.firstElementChild;
            const isAtBottom = lastEl ? lastEl.getBoundingClientRect().top <= chatTarget.getBoundingClientRect().bottom + 100 : true;
            if(isAtBottom){
                showNewMessageButton = false;
            }
        }}>
            <div
                    class="{appSettings.fixedChatTextarea ? 'sticky relative pt-2 pb-2 right-0 bottom-0' : 'mt-2 mb-2'} flex items-stretch w-full rs-chat-input-area-container"
                    style="{appSettings.fixedChatTextarea ? 'z-index:29;' : ''}"
            >
                {#if appSettings.fixedChatTextarea && appSettings.fixedChatTextareaBottomCover}
                    <div
                        class="pointer-events-none absolute left-0 right-0 bottom-0 bg-bgcolor"
                        style="height: max(0.5rem, var(--risu-safe-area-inset-bottom, 0.5rem));"
                        aria-hidden="true"
                    ></div>
                {/if}
                {#if appSettings.chatEdgeFade && appSettings.fixedChatTextarea && !appSettings.chatEdgeFadeFromBottom}
                    <div
                        class="pointer-events-none absolute left-0 right-0"
                        style="bottom: calc(100% - 0.5rem); {bottomFadeStyle}"
                        aria-hidden="true"
                    ></div>
                {/if}
                <div class="flex items-stretch w-full rs-chat-input-row">
                    {#if appSettings.useChatSticker && (currentCharacter as { type?: string }).type !== 'group'}
                        <div onclick={()=>{toggleStickers = !toggleStickers}}
                             class={"ml-4 bg-textcolor2 flex justify-center items-center  w-12 h-12 rounded-md hover:bg-blue-500 transition-colors rs-chat-sticker-btn "+(toggleStickers ? 'text-green-500':'text-textcolor')}>
                            <Laugh/>
                        </div>
                    {/if}

                    <div class="contents rs-chat-composer">
                    <textarea class="peer text-input-area focus:border-textcolor transition-colors outline-hidden text-textcolor p-2 min-w-0 border border-r-0 bg-bgcolor rounded-md rounded-r-none input-text text-xl grow ml-4 border-darkborderc resize-none overflow-y-hidden overflow-x-hidden max-w-full placeholder:text-sm rs-chat-textarea"
                              bind:value={messageInput}
                              bind:this={inputEle}
                              onkeydown={(e) => {
                            if(e.key.toLocaleLowerCase() === "enter" && !e.isComposing){
                                if(appSettings.sendWithEnter && (!e.shiftKey)){
                                    send()
                                    e.preventDefault()
                                }else if(!appSettings.sendWithEnter && e.shiftKey){
                                    send()
                                    e.preventDefault()
                                }
                            }
                            if(e.key.toLocaleLowerCase() === "m" && (e.ctrlKey)){
                                reroll()
                                e.preventDefault()
                            }
                        }}
                              onpaste={(e) => {
                            const items = e.clipboardData?.items
                            if(!items){
                                return
                            }
                            let canceled = false

                            for(const item of items){
                                if(item.kind === 'file' && item.type.startsWith('image')){
                                    if(!canceled){
                                        e.preventDefault()
                                        canceled = true
                                    }
                                    const file = item.getAsFile()
                                    if(file){
                                        const reader = new FileReader()
                                        reader.onload = async (e) => {
                                            const buf = e.target?.result as ArrayBuffer
                                            const uint8 = new Uint8Array(buf)
                                            const { postChatFile } = await import('src/ts/process/files/multisend')
                                            const results = await postChatFile({
                                                name: file.name,
                                                data: uint8
                                            })
                                            if(!results) return
                                            for(const res of results){
                                                if(res?.type === 'asset'){
                                                    fileInput.push(res.data)
                                                }
                                                if(res?.type === 'text'){
                                                    messageInput += `{{file::${res.name}::${res.data}}}`
                                                }
                                            }
                                            updateInputSizeAll()
                                        }
                                        reader.readAsArrayBuffer(file)
                                    }
                                }
                            }
                        }}
                              oninput={()=>{updateInputSizeAll();updateInputTransateMessage(false)}}
                              style:height={inputHeight}
                    ></textarea>


                    {#if currentChatGenerating || doingChatInputTranslate}
                        <button
                                aria-labelledby="cancel"
                                class="peer-focus:border-textcolor bg-bgcolor flex justify-center border-y border-darkborderc items-center text-textcolor p-3 hover:bg-blue-500 hover:text-white transition-colors rs-chat-cancel-btn" onclick={abortChat}
                                style:height={inputHeight}
                        >
                            {#if appSettings.useLiquidLoadingSpinner}
                                <LiquidMergeSpinner size={spinnerSize} stage={currentChatProcessStage} autoMode={autoMode} />
                            {:else}
                                <div class="loadmove chat-process-stage-{currentChatProcessStage}" class:autoload={autoMode}></div>
                            {/if}
                        </button>
                    {:else if $startupPhase !== 'chat-ready'}
                        <button
                            onclick={async () => {
                                presetMetaQuery.refresh()
                                if (presetMetaQuery.error) {
                                    if (presetMetaQuery.data) $startupPhase = 'chat-ready'
                                }
                            }}
                            disabled={!presetMetaQuery.error}
                            title={presetMetaQuery.error?.message ?? 'Chat runtime is loading'}
                            class="bg-bgcolor flex justify-center border-y border-darkborderc items-center text-textcolor2 px-3 text-xs rs-chat-loading-btn"
                            style:height={inputHeight}
                        >
                            {presetMetaQuery.error ? 'Retry' : 'Loading…'}
                        </button>
                    {:else}
                        <button
                                onclick={send}
                                class="bg-bgcolor flex justify-center border-y border-darkborderc items-center text-textcolor p-3 peer-focus:border-textcolor hover:bg-blue-500 hover:text-white transition-colors button-icon-send rs-chat-send-btn"
                                style:height={inputHeight}
                        >
                            <Send />
                        </button>
                    {/if}
                    {#if activeSelection.chaId !== '§playground'}
                        <button
                                onclick={(e) => {
                                openMenu = !openMenu
                                e.stopPropagation()
                            }}
                                class="peer-focus:border-textcolor bg-bgcolor mr-2 flex border-y border-r border-darkborderc justify-center items-center text-textcolor p-3 rounded-r-md hover:bg-blue-500 hover:text-white transition-colors rs-chat-menu-btn"
                                style:height={inputHeight}
                        >
                            <MenuIcon />
                        </button>
                    {:else}
                        <div onclick={(e) => {
                            const chatId = activeSelection.chatId
                            if (chatId) {
                                void saveChatMessage(chatId, {
                                    role: 'char',
                                    data: '',
                                    chatId: v4()
                                })
                            }
                        }}
                             class="peer-focus:border-textcolor bg-bgcolor mr-2 flex border-y border-r border-darkborderc justify-center items-center text-textcolor p-3 rounded-r-md hover:bg-blue-500 hover:text-white transition-colors rs-chat-menu-btn"
                             style:height={inputHeight}
                        >
                            <Plus />
                        </div>
                    {/if}
                    </div>
                </div>
            </div>
            {#if minigameActive && appSettings.waitingMinigame !== false && !minigameDismissed}
                {#await loadDinoGame() then DinoGame}
                    <div class="relative shrink-0 mx-4 my-1 rounded-md overflow-hidden border border-darkborderc bg-bgcolor"
                         style={appSettings.fixedChatTextarea ? 'z-index:29;' : ''}
                    >
                        <button
                                class="absolute right-1 top-1 z-10 p-1 bg-darkbg text-textcolor rounded-md transition-colors hover:text-draculared focus:text-draculared"
                                aria-label="Close minigame"
                                onclick={() => { minigameDismissed = true; minigameActive = false; dinoGameInstance = undefined }}
                        >
                            <XIcon size={16} />
                        </button>
                        <DinoGame bind:this={dinoGameInstance} />
                    </div>
                {/await}
            {/if}
            {#if appSettings.useAutoTranslateInput && activeSelection.chaId !== '§playground'}
                <div class="flex items-center mt-2 mb-2">
                    <label for='messageInputTranslate' class="text-textcolor ml-4">
                        <LanguagesIcon />
                    </label>
                    <textarea id = 'messageInputTranslate' class="text-textcolor rounded-md p-2 min-w-0 bg-bgcolor input-text text-xl grow ml-4 mr-2 border-darkbutton resize-none focus:bg-selected overflow-y-hidden overflow-x-hidden max-w-full"
                              bind:value={messageInputTranslate}
                              bind:this={inputTranslateEle}
                              onkeydown={(e) => {
                            if(e.key.toLocaleLowerCase() === "enter" && (!e.shiftKey)){
                                if(appSettings.sendWithEnter){
                                    send()
                                    e.preventDefault()
                                }
                            }
                            if(e.key.toLocaleLowerCase() === "m" && (e.ctrlKey)){
                                reroll()
                                e.preventDefault()
                            }
                        }}
                              oninput={()=>{updateInputSizeAll();updateInputTransateMessage(true)}}
                              placeholder={language.enterMessageForTranslateToEnglish}
                              style:height={inputTranslateHeight}
                    ></textarea>
                </div>
            {/if}

            {#if fileInput.length > 0}
                <div class="flex items-center ml-4 flex-wrap p-2 m-2 border-darkborderc border rounded-md bg-bgcolor">
                    {#each fileInput as file, i}
                        {#await getInlayAsset(file) then inlayAsset}
                            {#if inlayAsset}
                                <div class="relative">
                                    {#if inlayAsset.type === 'image'}
                                        <img src={inlayAsset.data} alt="Inlay" class="max-w-48 max-h-48 border border-darkborderc">
                                    {:else if inlayAsset.type === 'video'}
                                        <video controls class="max-w-48 max-h-48 border border-darkborderc">
                                            <source src={inlayAsset.data} type={inlayAsset.name ? getMimeType(inlayAsset.name) : 'video/mp4'} />
                                            <track kind="captions" />
                                            Your browser does not support the video tag.
                                        </video>
                                    {:else if inlayAsset.type === 'audio'}
                                        <audio controls class="max-w-48 max-h-24 border border-darkborderc">
                                            <source src={inlayAsset.data} type={inlayAsset.name ? getMimeType(inlayAsset.name) : 'audio/mpeg'} />
                                            Your browser does not support the audio tag.
                                        </audio>
                                    {:else}
                                        <div class="max-w-24 max-h-24">{file}</div>
                                    {/if}
                                    <button class="absolute -right-1 -top-1 p-1 bg-darkbg text-textcolor rounded-md transition-colors hover:text-draculared focus:text-draculared" onclick={() => {
                                        fileInput.splice(i, 1)
                                        updateInputSizeAll()
                                    }}>
                                        <XIcon size={18} />
                                    </button>
                                </div>
                            {/if}
                        {/await}
                    {/each}
                </div>

            {/if}

            {#if toggleStickers}
                <div class="ml-4 flex flex-wrap">
                    <AssetInput currentCharacter={currentCharacter} onSelect={(additionalAsset)=>{
                        let fileType = 'img'
                        if(additionalAsset.length > 2 && additionalAsset[2]) {
                            const fileExtension = additionalAsset[2]
                            if(fileExtension === 'mp4' || fileExtension === 'webm')
                                fileType = 'video'
                            else if(fileExtension === 'mp3' || fileExtension === 'wav')
                                fileType = 'audio'
                        }
                        messageInput += `<span class='notranslate' translate='no'>{{${fileType}::${additionalAsset[0]}}}</span> *${additionalAsset[0]} added*`
                        updateInputSizeAll()
                    }}/>
                </div>
            {/if}

            {#if appSettings.useAutoSuggestions}
                <Suggestion messageInput={(msg)=>messageInput=(
                    (activePreset.subModel === "textgen_webui" || activePreset.subModel === "mancer" || activePreset.subModel.startsWith('local_')) && activePreset.autoSuggestClean
                    ? msg.replace(/ +\(.+?\) *$| - [^"'*]*?$/, '')
                    : msg
                )} {send}/>
            {/if}

            {#if chatPanelStore.length > 0}
                <div class="mx-4 my-2 flex flex-col gap-2">
                    {#each chatPanelStore as panel (panel.id)}
                        <section class={`rounded-md border border-darkborderc bg-darkbg/80 p-3 text-textcolor ${panel.className ?? ''}`} data-plugin-chat-panel={panel.id}>
                            {@html panel.html}
                        </section>
                    {/each}
                </div>
            {/if}

            {#if isOnboardingPending(currentCharacter, currentChatSession)}
                <div class="mx-4 my-2 flex justify-center">
                    <button
                        class="w-full max-w-xl flex items-center gap-3 px-4 py-3 rounded-md border border-darkborderc bg-darkbg text-left text-textcolor hover:bg-selected transition-colors"
                        onclick={() => { openOnboarding() }}
                    >
                        <CompassIcon size={20} class="shrink-0 text-textcolor2" />
                        <span class="flex flex-col min-w-0 flex-1">
                            <span class="text-sm font-semibold">{language.onboardingAvailable}</span>
                            <span class="text-xs text-textcolor2">{language.onboardingAvailableDesc}</span>
                        </span>
                        <ChevronRightIcon size={18} class="shrink-0 text-textcolor2" />
                    </button>
                </div>
            {/if}

            {#if currentChat[0]?.data?.startsWith(coldStorageHeader) }
                {#await preLoadChat()}
                    <div class="w-full flex justify-center text-textcolor2 italic mb-12">
                        {language.loadingChatData}
                    </div>
                {:then a}
                    <div></div>
                {/await}
            {:else}

            {#if chatFoldedStateMessageIndex.index !== -1}
                <button class="w-full flex justify-center max-w-full p-4">
                    <Button className="max-w-xl w-full" onclick={() => {
                        loadPages += chatFoldedStateMessageIndex.index + 1
                        chatFoldedState.data = null
                    }}>
                        {language.loadMore}
                    </Button>
                </button>
            {/if}

            <Chats
                bind:this={chatsInstance}
                messages={currentChat}
                loadPages={loadPages}
                renderFromBeginning={readingFromBeginning}
                onReroll={reroll}
                unReroll={unReroll}
                currentUsername={currentUsername}
                userIcon={userIcon}
                userIconPortrait={userIconPortrait}
                bind:hasNewUnreadMessage={showNewMessageButton}
                targetCharacterIndex={selectedCharacterIndex}
                targetChatIndex={selectedChatIndex}
            />

            {#if (readingFromBeginning || currentChat.length <= loadPages) &&
                currentChat.length >= 0}
                {#if (currentCharacter as { type?: string } | undefined)?.type !== 'group' }
                    <Chat
                        character={createSimpleCharacter(currentCharacter)}
                        name={currentCharacter?.name ?? ""}
                        message={getSelectedFirstMessage(
                            currentCharacter?.firstMessage ?? "",
                            currentCharacter?.alternateGreetings ?? [],
                            currentChatSession?.fmIndex,
                        )}
                        role='char'
                        img={getCharImage(currentCharacter?.image ?? '', 'css', lowSpecMode ? { thumbnail: true } : undefined).then((src) => src ?? '')}
                        idx={-1}
                        altGreeting={(currentCharacter?.alternateGreetings?.length ?? 0) > 0}
                        largePortrait={currentCharacter?.largePortrait}
                        firstMessage={true}
                        onReroll={() => {
                            const cha = currentCharacter
                            const chat = currentChatSession
                            if(cha && chat && (cha as { type?: string }).type !== 'group'){
                                void updateActiveChat({ fmIndex: getNextFirstMessageIndex(chat.fmIndex, cha.alternateGreetings.length) })
                            }
                        }}
                        unReroll={() => {
                            const cha = currentCharacter
                            const chat = currentChatSession
                            if(cha && chat && (cha as { type?: string }).type !== 'group'){
                                void updateActiveChat({ fmIndex: getPreviousFirstMessageIndex(chat.fmIndex, cha.alternateGreetings.length) })
                            }
                        }}
                        isLastMemory={false}
                        currentPage={normalizeFirstMessageIndex(
                            currentChatSession?.fmIndex,
                            currentCharacter?.alternateGreetings?.length ?? 0,
                        ) + 2}
                        totalPages={(currentCharacter?.alternateGreetings?.length ?? 0) + 1}
                    />
                    {#if (aiLawApplies() && currentChat.length === 0)}
                        <div class="ml-auto mr-auto mt-4 text-textcolor2 italic max-w-2/3 wrap-break-word text-center">
                            {language.aiGenerationWarning}
                        </div>
                    {/if}
                    {#if !currentCharacter?.removedQuotes && (currentCharacter?.creatorNotes?.length ?? 0) >= 2}
                        <CreatorQuote quote={currentCharacter?.creatorNotes ?? ""} onRemove={() => {
                            if(currentCharacter && (currentCharacter as { type?: string }).type !== 'group'){
                                void updateActiveCharacter({ removedQuotes: true })
                            }
                        }} />
                    {/if}
                {/if}
            {/if}

            {/if}

            {#if openMenu}
                <div class="{appSettings.fixedChatTextarea ? 'fixed' : 'absolute'} right-2 bottom-16 p-5 bg-darkbg flex flex-col gap-3 text-textcolor rounded-md rs-chat-menu-popover" onclick={(e) => {
                    e.stopPropagation()
                }}>
                    <div class="flex items-center cursor-pointer hover:text-green-500 transition-colors" onclick={() => {
                        openMenu = false
                        void scrollToBeginning()
                    }}>
                        <ArrowUp />
                        <span class="ml-2">{language.goToBeginning}</span>
                    </div>

                    <div class="flex items-center cursor-pointer hover:text-green-500 transition-colors" onclick={() => {
                        openMenu = false
                        void scrollToBottom()
                    }}>
                        <ArrowDown />
                        <span class="ml-2">{language.goToLatest}</span>
                    </div>

                    {#if (currentCharacter as { type?: string } | undefined)?.type === 'group'}
                        <div class="flex items-center cursor-pointer hover:text-green-500 transition-colors" onclick={runAutoMode}>
                            <DicesIcon />
                            <span class="ml-2">{language.autoMode}</span>
                        </div>
                    {/if}


                    <!-- svelte-ignore block_empty -->
                    {#if currentCharacter?.ttsMode === 'webspeech' || currentCharacter?.ttsMode === 'elevenlab'}
                        <div class="flex items-center cursor-pointer hover:text-green-500 transition-colors" onclick={() => {
                            void import('src/ts/process/tts').then(({ stopTTS }) => stopTTS())
                        }}>
                            <MicOffIcon />
                            <span class="ml-2">{language.ttsStop}</span>
                        </div>
                    {/if}

                    <div class="flex items-center cursor-pointer hover:text-green-500 transition-colors"
                        class:text-textcolor2={(currentChat.length < 2) || (currentChat[currentChat.length - 1]?.role !== 'char')}
                        onclick={() => {
                            if((currentChat.length < 2) || (currentChat[currentChat.length - 1]?.role !== 'char')){
                                return
                            }
                            sendContinue();
                        }}
                    >
                        <StepForwardIcon />
                        <span class="ml-2">{language.continueResponse}</span>
                    </div>


                    {#if appSettings.showMenuChatList}
                        <div class="flex items-center cursor-pointer hover:text-green-500 transition-colors" onclick={() => {
                            openChatList = true
                            openMenu = false
                        }}>
                            <DatabaseIcon />
                            <span class="ml-2">{language.chatList}</span>
                        </div>
                    {/if}


                    {#if appSettings.enableRisuaiProTools}
                        <div class="flex items-center cursor-pointer hover:text-green-500 transition-colors" onclick={() => {
                            easyPanelStore.open = !easyPanelStore.open
                        }}>
                            <SparkleIcon />
                            <span class="ml-2">{language.easyPanel}</span>
                        </div>
                    {/if}

                    {#each additionalChatMenu as menu}
                        <div class="flex items-center cursor-pointer hover:text-green-500 transition-colors" onclick={() => {
                            menu.callback()
                            openMenu = false
                        }}>
                            <PluginDefinedIcon ico={menu} />
                            <span class="ml-2">{menu.name}</span>
                        </div>
                    {/each}

                    {#if appSettings.showMenuHypaMemoryModal}
                        {#if (appSettings.supaModelType !== 'none' && appSettings.hypav2) || appSettings.hypaV3}
                            <div class="flex items-center cursor-pointer hover:text-green-500 transition-colors" onclick={() => {
                                if (appSettings.hypav2) {
                                    if (!currentChatSession?.hypaV2Data) {
                                        void updateActiveChat({
                                            hypaV2Data: {
                                                lastMainChunkID: 0,
                                                mainChunks: [],
                                                chunks: [],
                                            },
                                        })
                                    }
                                    showHypaV2Alert();
                                } else if (appSettings.hypaV3) {
                                    $hypaV3ModalOpen = true
                                }

                                openMenu = false
                            }}>
                                <BrainIcon />
                                <span class="ml-2">
                                    {appSettings.hypav2 ? language.hypaMemoryV2Modal : language.hypaMemoryV3Modal}
                                </span>
                            </div>
                        {/if}
                    {/if}

                    {#if appSettings.translator !== ''}
                        <div class={"flex items-center cursor-pointer "+ (appSettings.useAutoTranslateInput ? 'text-green-500':'lg:hover:text-green-500')} onclick={async () => {
                            const next = !appSettings.useAutoTranslateInput
                            const sql = await getSqlStorage()
                            await sql.setting.set('useAutoTranslateInput', next)
                            settingsQuery.refresh()
                        }}>
                            <GlobeIcon />
                            <span class="ml-2">{language.autoTranslateInput}</span>
                        </div>

                    {/if}

                    <div class="flex items-center cursor-pointer hover:text-green-500 transition-colors" onclick={() => {
                        screenShot()
                    }}>
                        <CameraIcon />
                        <span class="ml-2">{language.screenshot}</span>
                    </div>

                    <div class="flex items-center cursor-pointer hover:text-green-500 transition-colors" onclick={() => {
                        openLogExporter()
                    }}>
                        <FileText />
                        <span class="ml-2">로그 내보내기</span>
                    </div>

                    {#if isTauriWindows}
                        <div class="flex items-center cursor-pointer hover:text-green-500 transition-colors" onclick={async () => {
                            openMenu = false
                            const { createWindowsChatShortcut } = await import('src/ts/windowsShortcut')
                            await createWindowsChatShortcut(selectedCharacterIndex, selectedChatIndex)
                        }}>
                            <ExternalLinkIcon />
                            <span class="ml-2">{language.createDesktopShortcut}</span>
                        </div>
                    {/if}

                    <div class="flex items-center cursor-pointer hover:text-green-500 transition-colors" onclick={async () => {
                        const { postChatFile } = await import('src/ts/process/files/multisend')
                        const results = await postChatFile(messageInput)
                        if(!results) return
                        for(const res of results){
                            if(res?.type === 'asset'){
                                fileInput.push(res.data)
                            }
                            if(res?.type === 'text'){
                                messageInput += `{{file::${res.name}::${res.data}}}`
                            }
                        }
                        updateInputSizeAll()
                    }}>

                        <ImagePlusIcon />
                        <span class="ml-2">{language.postFile}</span>
                    </div>


                    <div class={"flex items-center cursor-pointer "+ (appSettings.useAutoSuggestions ? 'text-green-500':'lg:hover:text-green-500')} onclick={async () => {
                        const next = !appSettings.useAutoSuggestions
                        const sql = await getSqlStorage()
                        await sql.setting.set('useAutoSuggestions', next)
                        settingsQuery.refresh()
                    }}>
                        <ReplyIcon />
                        <span class="ml-2">{language.autoSuggest}</span>
                    </div>


                    <div class="flex items-center cursor-pointer hover:text-green-500 transition-colors" onclick={() => {
                        if (!currentChatSession?.modules) {
                            void updateActiveChat({ modules: [] })
                        }
                        openModuleList = true
                        openMenu = false
                    }}>
                        <PackageIcon />
                        <span class="ml-2">{language.modules}</span>
                    </div>

                    {#if getActiveOnboarding(currentCharacter)}
                        <div class="flex items-center cursor-pointer hover:text-green-500 transition-colors" onclick={() => {
                            openOnboarding()
                            openMenu = false
                        }}>
                            <CompassIcon />
                            <span class="ml-2">{language.onboarding}</span>
                        </div>
                    {/if}

                    {#if appSettings.sideMenuRerollButton}
                        <div class="flex items-center cursor-pointer hover:text-green-500 transition-colors" onclick={() => reroll()}>
                            <RefreshCcwIcon />
                            <span class="ml-2">{language.reroll}</span>
                        </div>
                    {/if}
                </div>

            {/if}
            </div>
        </div>

    {/if}
    {#if selectedCharacterIndex >= 0 && currentCharacter}
        <GenerationStatsFloat selectedChar={selectedCharacterIndex} selectedChat={selectedChatIndex} />
    {/if}
</div>

{#if isFocusedPane}
    {#if additionalFloatingActionButtons.length > 0 || getActiveOnboarding(currentCharacter)?.floatingButton}
        <div class="fixed top-4 right-4 flex flex-col gap-3 z-50">
            {#if getActiveOnboarding(currentCharacter)?.floatingButton}
                <button class="bg-darkbutton text-textcolor px-4 py-2 rounded-full shadow-lg flex items-center gap-2 hover:bg-selected transition-colors" title={language.onboarding} aria-label={language.onboarding} onclick={() => {
                    openOnboarding()
                }}>
                    <CompassIcon size={20} />
                </button>
            {/if}
            {#each additionalFloatingActionButtons as button}
                <button class="bg-blue-500 text-white px-4 py-2 rounded-full shadow-lg flex items-center gap-2 hover:bg-blue-600 transition-colors" onclick={() => {
                    button.callback()
                }}>
                    <PluginDefinedIcon ico={button} />
                </button>
            {/each}
        </div>
    {/if}

    <LogExporterModal />
{/if}
<style>

    .chat-process-stage-1{
        border-top: 0.4rem solid #60a5fa;
        border-left: 0.4rem solid #60a5fa;
    }

    .chat-process-stage-2{
        border-top: 0.4rem solid #db2777;
        border-left: 0.4rem solid #db2777;
    }

    .chat-process-stage-3{
        border-top: 0.4rem solid #34d399;
        border-left: 0.4rem solid #34d399;
    }

    .chat-process-stage-4{
        border-top: 0.4rem solid #8b5cf6;
        border-left: 0.4rem solid #8b5cf6;
    }

    .autoload{
        border-top: 0.4rem solid #10b981;
        border-left: 0.4rem solid #10b981;
    }

    @keyframes spin {

        0% { transform: rotate(0deg); }
        100% { transform: rotate(360deg); }
    }
</style>
