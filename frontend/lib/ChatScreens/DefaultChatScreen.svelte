<script lang="ts">
  import {
    ChevronRightIcon,
    CompassIcon,
  } from "@lucide/svelte";
  import { tick, untrack } from "svelte";
  import { get } from "svelte/store";
  import {
    selectedCharID,
    PlaygroundStore,
    ScrollToMessageStore,
    additionalFloatingActionButtons,
    chatPanelStore,
    startupPhase,
  } from "../../ts/core/stores.svelte";
  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import {
    activeCharacterSqlCache,
    activeChatSqlCache,
    sharedChatSettingsSqlCache,
    userPersonaSqlCache,
  } from "src/ts/storage/sql/chatScreenQueryCaches";
  import { setChatScreenContext } from "./chatScreenContext.svelte";
  import {
    loadActiveParserPreset,
    loadParserSettings,
    syncActiveParserRoom,
  } from "src/ts/parser/parser.svelte";
  import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
  import { saveChatMessage } from "src/ts/storage/sql/messagePersistence";
  import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
  import {
    activeGenerationChatIds,
    chatProcessStages,
    getChatProcessStage,
  } from "../../ts/process/chat/runtimeState";
  import {
    aiLawApplies,
    chatFoldedState,
    chatFoldedStateMessageIndex,
  } from "src/ts/core/globalApi.svelte";
  import { ConnectionOpenStore } from "src/ts/sync/multiuserState";
  import {
    compactChatMessages,
    registerChatCompactionHandler,
  } from "src/ts/storage/sql/chatMemoryControl";
  import {
    coldStorageHeader,
    preLoadChat,
  } from "src/ts/process/coldstorage/coldstorage.svelte";
  import { chatTabsStore, navigateToChatTab } from "src/ts/chat/chatTabs.svelte";
  import {
    getAdditionalChatLoadPages,
    getInitialChatLoadPages,
  } from "src/ts/chat/chatLoadPages";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import { getCharImage } from "../../ts/character/image";
  import { createCharacterParseFields } from "../../ts/character/convert";
  import { sleep } from "../../ts/util/util";
  import { getActiveOnboarding, isOnboardingPending } from "src/ts/character/onboarding";
  import {
    getNextFirstMessageIndex,
    getPreviousFirstMessageIndex,
    getSelectedFirstMessage,
    normalizeFirstMessageIndex,
  } from "src/ts/chat/firstMessageSelection";
  import * as m from "src/paraglide/messages";
  import Chat from "./Chat.svelte";
  import CreatorQuote from "./CreatorQuote.svelte";
  import MainMenu from "../UI/MainMenu.svelte";
  import Chats from "./Chats.svelte";
  import ChatTabs from "./ChatTabs.svelte";
  import Button from "../UI/GUI/Button.svelte";
  import PluginDefinedIcon from "../Others/PluginDefinedIcon.svelte";
  import LogExporterModal from "src/lib/LogExporter/LogExporterModal.svelte";
  import GenerationStatsFloat from "./GenerationStatsFloat.svelte";
  import ChatPluginPanel from "./ChatPluginPanel.svelte";
  import DefaultChatComposer from "./DefaultChatComposer.svelte";
  import DefaultChatMenu from "./DefaultChatMenu.svelte";
  import DefaultChatNewMessageButton from "./DefaultChatNewMessageButton.svelte";
  import {
    CHAT_BODY_SETTINGS_KEYS, CHAT_SETTINGS_KEYS,
    isGroupCharacterLike, mergeChatBodySettings, mergeChatSettings,
  } from "./chatHelpers";
  import {
    DEFAULT_CHAT_SETTINGS_KEYS, EMPTY_MESSAGE_PAGE, getEdgeFadeGradient,
    loadActivePersona, loadFullMessagesIfPaged, mergeDefaultChatSettings,
    openActiveOnboarding, readActiveCharacter, readActiveChat,
    readCachedActiveChatMessagePage, readActivePreset, readActivePresetId,
    readUserPersona, updateActiveCharacter, updateActiveChat,
    type DefaultChatSettings,
  } from "./defaultChatScreenHelpers";
  import {
    abortChatWithRegistry, createChatAbortRegistry, prepareSendPayload,
    sendChatMainWithRegistry, takeChatScreenshot,
  } from "./defaultChatScreenSendHelpers";
  import { rerollConversation, unRerollConversation } from "./defaultChatScreenRerollHelpers";
  import {
    handleChatScroll, scrollChatToBeginning, scrollChatToBottom, scrollChatToMessage,
  } from "./defaultChatScreenScrollHelpers";

  interface ChatsInstance {
    scrollToLatestMessage: () => void;
  }

  const settingsQuery = createSqlQuery({
    query: async () => {
      trackSettingKeys(DEFAULT_CHAT_SETTINGS_KEYS);
      const sql = await getSqlStorage();
      return sql.setting.getMany(DEFAULT_CHAT_SETTINGS_KEYS);
    },
  });
  let appSettings: DefaultChatSettings = $derived(
    mergeDefaultChatSettings(settingsQuery.data),
  );
  const sharedChatSettingsKeys = [...CHAT_SETTINGS_KEYS, ...CHAT_BODY_SETTINGS_KEYS];
  const sharedSettingsQuery = createSqlQuery({
    query: async () => (await getSqlStorage()).setting.getMany(sharedChatSettingsKeys),
    cache: sharedChatSettingsSqlCache(),
  });
  const sharedChatSettings = $derived(mergeChatSettings(sharedSettingsQuery.data));
  const sharedChatBodySettings = $derived(mergeChatBodySettings(sharedSettingsQuery.data));
  const sharedSettingsReady = $derived(sharedSettingsQuery.data !== undefined);
  const activeCharacterQuery = createSqlQuery({ domains: ["character"], query: readActiveCharacter, cache: activeCharacterSqlCache() });
  const activeChatQuery = createSqlQuery({ domains: ["chat", "branch"], query: readActiveChat, cache: activeChatSqlCache() });
  let currentCharacter = $derived(activeCharacterQuery.data?.chaId === activeSelection.chaId ? activeCharacterQuery.data : null);
  let currentChatSession = $derived(activeChatQuery.data?.id === activeSelection.chatId ? activeChatQuery.data : null);
  setChatScreenContext({
    get character() { return currentCharacter; },
    get chat() { return currentChatSession; },
    get chatSettings() { return sharedChatSettings; },
    get chatBodySettings() { return sharedChatBodySettings; },
  });
  let loadPages = $state(untrack(() => getInitialChatLoadPages(appSettings)));
  let loadPagesUserExpanded = false;
  let loadPagesCharacterId = -1;
  let loadPagesChatPage = -1;
  let loadPagesChatId: string | null = null;
  let isScrollingToMessage = $state(false);
  let readingFromBeginning = $state(false);
  let fullHistoryRequested = $state(false);
  let requiresFullHistory = $derived(fullHistoryRequested || readingFromBeginning || !Number.isFinite(loadPages));
  let requestedMessageLimit = $derived(Number.isFinite(loadPages) ? Math.max(1, Math.floor(loadPages)) : 1);
  const messagesQuery = createSqlQuery({
    domains: ["message", "branch"],
    query: () => readCachedActiveChatMessagePage(activeSelection.chatId, requiresFullHistory, requestedMessageLimit),
  });
  let messagesReady = $derived(messagesQuery.data?.chatId === activeSelection.chatId);
  let messagePage = $derived(messagesReady && messagesQuery.data ? messagesQuery.data.page : EMPTY_MESSAGE_PAGE);
  const activePresetQuery = createSqlQuery({ domains: ["preset"], query: readActivePreset });
  const parserPresetQuery = createSqlQuery({ domains: ["preset"], query: loadActiveParserPreset });
  const parserSettingsQuery = createSqlQuery({ domains: ["setting"], query: loadParserSettings });
  const activePreset = $derived({ subModel: activePresetQuery.data?.subModel ?? "", autoSuggestClean: activePresetQuery.data?.autoSuggestClean ?? true });
  const presetMetaQuery = createSqlQuery({ domains: ["preset"], query: readActivePresetId });
  const userPersonaQuery = createSqlQuery({ domains: ["persona", "chat"], query: readUserPersona, cache: userPersonaSqlCache() });
  let userPersonaReady = $derived(userPersonaQuery.data?.chatId === activeSelection.chatId);
  $effect(() => {
    syncActiveParserRoom({
      character: currentCharacter,
      chat: currentChatSession,
      messages: messagePage.messages,
      messageOffset: messagePage.offset,
      userName: userPersonaReady ? userPersonaQuery.data?.currentUsername : undefined,
      personaPrompt: userPersonaReady ? userPersonaQuery.data?.personaPrompt : undefined,
      preset: parserPresetQuery.data,
      settings: parserSettingsQuery.data,
      customModels: sharedChatSettings.customModels,
    });
  });
  $effect(() => () => { syncActiveParserRoom(null); });

  let lowSpecMode = $derived(appSettings.lowSpecMode === true);
  const loadPlaygroundMenu = () =>
    import("../Playground/PlaygroundMenu.svelte").then((module) => module.default);

  interface Props {
    openModuleList?: boolean;
    openChatList?: boolean;
    customStyle?: string;
    groupId?: string;
    reserveSidebarSpace?: boolean;
    allowSplit?: boolean;
    showTabBar?: boolean;
  }

  let messageInput: string = $state("");
  let messageInputTranslate: string = $state("");
  let openMenu = $state(false);
  let autoMode = $state(false);
  let fileInput: string[] = $state([]);
  let showNewMessageButton = $state(false);
  let chatsInstance: ChatsInstance | undefined = $state();
  let chatScrollContainer: HTMLDivElement | undefined = $state();
  let edgeFadeSize = $derived(appSettings.chatEdgeFadeSize ?? 48);
  let edgeFadeCurve = $derived(appSettings.chatEdgeFadeCurve ?? "cosine");
  let topFadeStyle = $derived(
    `height: ${edgeFadeSize}px; background: ${getEdgeFadeGradient("to bottom", edgeFadeCurve)};`,
  );
  let bottomFadeStyle = $derived(
    `height: ${edgeFadeSize}px; background: ${getEdgeFadeGradient("to top", edgeFadeCurve)};`,
  );
  let draftTabId: string | null = null;
  const abortRegistry = createChatAbortRegistry();
  let {
    openModuleList = $bindable(false),
    openChatList = $bindable(false),
    customStyle = "",
    groupId,
    reserveSidebarSpace = false,
    allowSplit = false,
    showTabBar = true,
  }: Props = $props();
  let paneGroupId = $derived(groupId ?? chatTabsStore.focusedGroupId);
  let paneTab = $derived(chatTabsStore.activeTabForGroup(paneGroupId));
  let selectedCharacterIndex = $derived(get(selectedCharID));
  let selectedChatIndex = $derived(currentChatSession?.position ?? -1);
  let currentChat = $derived(messagePage.messages);
  let messageOffset = $derived(messagePage.offset);
  let totalMessageCount = $derived(messagePage.total);
  let hasOlderMessages = $derived(messagePage.hasMore);
  let firstMessageCharacter = $derived(currentCharacter ? createCharacterParseFields(currentCharacter) : null);
  let firstMessageImagePath = $derived(currentCharacter?.image ?? "");
  let firstMessageImage = $derived(
    getCharImage(firstMessageImagePath, "css", lowSpecMode ? { thumbnail: true } : undefined).then((src) => src ?? ""),
  );
  let currentChatGenerating = $derived(
    Boolean(
      currentChatSession?.id &&
      $activeGenerationChatIds.has(currentChatSession.id),
    ),
  );
  let currentChatProcessStage = $derived(
    getChatProcessStage($chatProcessStages, currentChatSession?.id),
  );
  let isFocusedPane = $derived(chatTabsStore.focusedGroupId === paneGroupId);

  $effect(() => {
    if (selectedCharacterIndex < 0 && !paneTab) return;
    if (
      selectedCharacterIndex >= 0 &&
      currentCharacter &&
      selectedChatIndex >= 0 &&
      currentChatSession &&
      sharedSettingsReady &&
      userPersonaReady
    ) {
      return;
    }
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
  });

  /**
   * Saves the current composer fields into a previous tab draft.
   * 현재 작성기 필드를 이전 탭 초안에 저장함.
   *
   * @param tabId - Previous tab identifier. 이전 탭 식별자.
   */
  function saveDraftForTab(tabId: string): void {
    const previousDraft = untrack(() => ({
      messageInput,
      messageInputTranslate,
      fileInput: [...fileInput],
    }));
    chatTabsStore.saveDraft(
      tabId,
      previousDraft.messageInput,
      previousDraft.messageInputTranslate,
      previousDraft.fileInput,
    );
  }

  /**
   * Restores composer fields from the selected tab draft.
   * 선택한 탭 초안에서 작성기 필드를 복원함.
   *
   * @param tabId - Target tab identifier. 대상 탭 식별자.
   */
  function restoreDraftForTab(tabId: string): void {
    const nextTab = untrack(() =>
      chatTabsStore.tabs.find((tab) => tab.id === tabId),
    );
    messageInput = nextTab?.draft ?? "";
    messageInputTranslate = nextTab?.translatedDraft ?? "";
    fileInput = [...(nextTab?.fileInput ?? [])];
    draftTabId = tabId;
  }

  $effect(() => {
    const activeTabId = chatTabsStore.getGroup(paneGroupId)?.activeTabId;
    if (!activeTabId || activeTabId === draftTabId) return;
    if (draftTabId) saveDraftForTab(draftTabId);
    restoreDraftForTab(activeTabId);
  });

  $effect(() =>
    registerChatCompactionHandler((chatId) => {
      if (chatId !== activeSelection.chatId) return;
      fullHistoryRequested = false;
      loadPagesUserExpanded = false;
      loadPages = getInitialChatLoadPages(appSettings);
    }),
  );

  $effect(() => {
    const configuredInitial = getInitialChatLoadPages(appSettings);
    if (!loadPagesUserExpanded && !readingFromBeginning) {
      loadPages = configuredInitial;
    }
  });

  $effect(() => {
    const characterId = selectedCharacterIndex;
    const chatPage = selectedChatIndex;
    if (
      characterId === loadPagesCharacterId &&
      chatPage === loadPagesChatPage
    ) {
      return;
    }
    if ((readingFromBeginning || fullHistoryRequested) && loadPagesChatId) {
      compactChatMessages(loadPagesChatId);
    }
    loadPagesCharacterId = characterId;
    loadPagesChatPage = chatPage;
    loadPagesChatId = activeSelection.chatId;
    loadPagesUserExpanded = false;
    fullHistoryRequested = false;
    loadPages = getInitialChatLoadPages(appSettings);
    readingFromBeginning = false;
  });

  $effect(() => {
    if (isFocusedPane && ScrollToMessageStore.value !== -1) {
      const index = ScrollToMessageStore.value;
      ScrollToMessageStore.value = -1;
      void scrollToMessage(index);
    }
  });

  /**
   * Scrolls the chat viewport to the latest message.
   * 채팅 뷰포트를 최신 메시지로 스크롤함.
   */
  async function scrollToBottom(): Promise<void> {
    await scrollChatToBottom({
      readingFromBeginning,
      activeChatId: activeSelection.chatId,
      setReadingFromBeginning: (v) => { readingFromBeginning = v; },
      scrollToLatest: () => chatsInstance?.scrollToLatestMessage(),
    });
  }

  /**
   * Loads full history and scrolls the chat viewport to the beginning.
   * 전체 이력을 불러오고 채팅 뷰포트를 맨 처음으로 스크롤함.
   */
  async function scrollToBeginning(): Promise<void> {
    await scrollChatToBeginning({
      isScrollingToMessage,
      activeChatId: activeSelection.chatId,
      setScrollingToMessage: (v) => { isScrollingToMessage = v; },
      closeMenu: () => { openMenu = false; },
      setReadingFromBeginning: (v) => { readingFromBeginning = v; },
      setFullHistoryRequested: (v) => { fullHistoryRequested = v; },
      setLoadPages: (v) => { loadPagesUserExpanded = false; loadPages = v; },
      initialLoadPages: getInitialChatLoadPages(appSettings),
      setShowNewMessageButton: (v) => { showNewMessageButton = v; },
      refreshMessages: messagesQuery.refresh,
      getScrollContainer: () => chatScrollContainer,
    });
  }

  /**
   * Scrolls to a message index and highlights it temporarily.
   * 메시지 인덱스로 스크롤하고 일시적으로 강조함.
   *
   * @param index - Message index to reveal. 표시할 메시지 인덱스.
   */
  async function scrollToMessage(index: number): Promise<void> {
    await scrollChatToMessage(index, {
      currentChatLength: currentChat.length,
      totalMessageCount,
      loadPages,
      readingFromBeginning,
      setLoadPages: (v) => { loadPagesUserExpanded = true; loadPages = v; },
      setReadingFromBeginning: (v) => { readingFromBeginning = v; },
      setScrollingToMessage: (v) => { isScrollingToMessage = v; },
    });
  }

  /**
   * Handles scroll events for chat pagination.
   * 채팅 페이지네이션용 스크롤 이벤트를 처리함.
   *
   * @param event - Scroll event. 스크롤 이벤트.
   */
  function handleScrollEvent(event: Event): void {
    const container = event.currentTarget;
    if (!(container instanceof HTMLElement)) return;
    void handleChatScroll(container, {
      readingFromBeginning,
      currentChatLength: currentChat.length,
      hasOlderMessages,
      loadPages,
      additionalLoadPages: getAdditionalChatLoadPages(appSettings),
      fixedChatTextarea: Boolean(appSettings.fixedChatTextarea),
      setLoadPages: (v) => { loadPagesUserExpanded = true; loadPages = v; },
      setShowNewMessageButton: (v) => { showNewMessageButton = v; },
    });
  }

  /**
   * Sends the current composer input.
   * 현재 작성기 입력을 전송함.
   */
  async function send(): Promise<void> {
    await sendMain(false);
  }

  /**
   * Sends a continue-response request.
   * 이어쓰기 응답 요청을 전송함.
   */
  async function sendContinue(): Promise<void> {
    await sendMain(true);
  }

  /**
   * Selects the live message list unless cold storage restored messages or the
   * visible window is paged.
   * 콜드 스토리지가 메시지를 복원했거나 현재 화면이 페이징된 경우가 아니면
   * 라이브 메시지 목록을 유지해 반환함.
   *
   * @param chatId - Active chat ID. 활성 채팅 ID.
   * @param hydrated - Cold-storage pre-load result. 콜드 스토리지 선로드 결과.
   * @returns Message list to pass into send preparation. 전송 준비에 전달할 메시지 목록.
   */
  async function selectMessagesForSend(
    chatId: string,
    hydrated: Awaited<ReturnType<typeof preLoadChat>>,
  ) {
    if (hydrated && (hydrated.restored || hasOlderMessages)) {
      return hydrated.messages;
    }
    return await loadFullMessagesIfPaged(chatId, currentChat, hasOlderMessages);
  }

  /**
   * Prepares and sends the current composer message.
   * 현재 작성기 메시지를 준비하고 전송함.
   *
   * @param continueResponse - Whether to request a continuation. 이어쓰기 요청 여부.
   */
  async function sendMain(continueResponse: boolean): Promise<void> {
    if (currentChatGenerating) return;
    if (readingFromBeginning) {
      readingFromBeginning = false;
      await tick();
      chatsInstance?.scrollToLatestMessage();
    }
    const activeChat = currentChatSession;
    if (!activeChat) return;
    const [activePersonaName, hydrated] = await Promise.all([
      loadActivePersona().then((persona) => persona?.name ?? "User"),
      preLoadChat({ full: true }),
    ]);
    if (hydrated?.restored) {
      messagesQuery.refresh();
    }
    const fullMessages = await selectMessagesForSend(activeChat.id, hydrated);
    const result = await prepareSendPayload({
      messageInput,
      fileInput,
      currentChat: fullMessages,
      currentCharacter,
      activeChat,
      selectedCharacterIndex,
      selectedChatIndex,
      activePersonaName,
      useSayNothing: appSettings.useSayNothing,
      connectionOpen: $ConnectionOpenStore,
      refreshMessages: messagesQuery.refresh,
    });
    messageInput = result.messageInput;
    if (result.handledCommand) return;
    messageInputTranslate = "";
    fileInput = result.fileInput;
    if (result.appendedUserMessage) {
      await saveChatMessage(activeChat.id, result.appendedUserMessage);
    }
    await sleep(10);
    await sendChatMain(continueResponse);
  }

  /**
   * Runs chat generation using the pane abort registry.
   * 패널 중단 레지스트리를 사용해 채팅 생성을 실행함.
   *
   * @param continued - Whether this is a continue response request. 이어쓰기 요청 여부.
   * @returns True when generation was cancelled or aborted. 생성이 취소되거나 중단되면 true.
   */
  async function sendChatMain(continued = false): Promise<boolean> {
    return await sendChatMainWithRegistry(abortRegistry, continued, () => {
      messageInput = "";
    });
  }

  /**
   * Aborts the active chat generation.
   * 활성 채팅 생성을 중단함.
   */
  async function abortChat(): Promise<void> {
    await abortChatWithRegistry(abortRegistry, currentChatSession?.id);
  }

  /**
   * Runs auto mode until cancelled or the selection changes.
   * 취소되거나 선택이 변경될 때까지 자동 모드를 실행함.
   */
  async function runAutoMode(): Promise<void> {
    if (autoMode) {
      autoMode = false;
      return;
    }
    const selectedChar = selectedCharacterIndex;
    autoMode = true;
    while (autoMode) {
      const cancelled = await sendChatMain();
      if (cancelled || selectedChar !== selectedCharacterIndex) {
        autoMode = false;
      }
    }
  }

  /**
   * Executes a forward or backward reroll action on the active chat.
   * 활성 채팅에서 정방향 또는 역방향 리롤 동작을 실행함.
   *
   * @param direction - Reroll direction. 리롤 방향.
   * @param targetMessageIndex - Optional target message index. 선택적 대상 메시지 인덱스.
   */
  async function runRerollAction(
    direction: "reroll" | "unReroll",
    targetMessageIndex?: number,
  ): Promise<void> {
    if (currentChatGenerating || !currentChatSession) return;
    const fullMessages = await loadFullMessagesIfPaged(
      currentChatSession.id, currentChat, hasOlderMessages,
    );
    const handler = direction === "reroll" ? rerollConversation : unRerollConversation;
    await handler({
      activeChat: currentChatSession,
      messages: fullMessages,
      targetMessageIndex,
      activeBranchId: currentChatSession.activeBranchId,
      refreshMessages: messagesQuery.refresh,
      closeMenu: () => { openMenu = false; },
      sendChatMain: () => sendChatMain(false),
      snapshotMessage: (message) => $state.snapshot(message),
    });
  }

  const reroll = (targetMessageIndex?: number) => runRerollAction("reroll", targetMessageIndex);
  const unReroll = (targetMessageIndex?: number) => runRerollAction("unReroll", targetMessageIndex);

  /**
   * Opens onboarding for the active chat.
   * 활성 채팅의 온보딩을 엶.
   */
  async function openOnboarding(): Promise<void> {
    await openActiveOnboarding(messagesQuery.refresh);
  }

  /**
   * Advances or rewinds the first-message greeting selection.
   * 첫 메시지 인사말 선택을 앞이나 뒤로 이동함.
   *
   * @param direction - Greeting navigation direction. 인사말 이동 방향.
   */
  function rerollFirstMessage(direction: "previous" | "next"): void {
    const character = currentCharacter;
    const chat = currentChatSession;
    if (!character || !chat || isGroupCharacterLike(character)) return;
    const greetingCount = character.alternateGreetings.length;
    const fmIndex =
      direction === "next"
        ? getNextFirstMessageIndex(chat.fmIndex, greetingCount)
        : getPreviousFirstMessageIndex(chat.fmIndex, greetingCount);
    void updateActiveChat({ fmIndex });
  }

  /**
   * Removes creator quotes from the active character.
   * 활성 캐릭터에서 제작자 인용을 제거함.
   */
  function handleCreatorQuoteRemove(): void {
    const character = currentCharacter;
    if (character && !isGroupCharacterLike(character)) {
      void updateActiveCharacter({ removedQuotes: true });
    }
  }

  /**
   * Persists one boolean chat setting and refreshes settings data.
   * 불리언 채팅 설정 하나를 저장하고 설정 데이터를 새로고침함.
   *
   * @param key - Setting key to update. 갱신할 설정 키.
   * @param value - New boolean value. 새 불리언 값.
   */
  async function handleSetBooleanSetting(
    key: "useAutoTranslateInput" | "useAutoSuggestions",
    value: boolean,
  ): Promise<void> {
    const sql = await getSqlStorage();
    await sql.setting.set(key, value);
    settingsQuery.refresh();
  }

  /**
   * Posts the current input as chat files.
   * 현재 입력을 채팅 파일로 게시함.
   */
  async function handlePostChatFile(): Promise<void> {
    const { postChatFile } =
      await import("src/ts/process/files/multisend");
    const results = await postChatFile(messageInput);
    if (!results) return;
    for (const result of results) {
      if (result.type === "asset") {
        fileInput.push(result.data);
      } else if (result.type === "text") {
        messageInput += `{{file::${result.name}::${result.data}}}`;
      }
    }
  }

  /**
   * Captures and downloads a screenshot of the chat.
   * 채팅 스크린샷을 캡처하고 다운로드함.
   */
  function handleScreenshot(): void {
    void takeChatScreenshot({
      setLoadPages: (value) => {
        loadPages = value;
      },
      initialLoadPages: getInitialChatLoadPages(appSettings),
    });
  }

  /**
   * Retries loading the active preset metadata.
   * 활성 프리셋 메타데이터 로드를 재시도함.
   */
  function handleRetryStartup(): void {
    presetMetaQuery.refresh();
    if (presetMetaQuery.error && presetMetaQuery.data) {
      $startupPhase = "chat-ready";
    }
  }

  /**
   * Focuses this chat pane and navigates to its active tab.
   * 이 채팅 패널에 포커스하고 활성 탭으로 이동함.
   */
  function handlePanePointerDown(): void {
    const activeTab = chatTabsStore.activeTabForGroup(paneGroupId);
    if (chatTabsStore.focusedGroupId !== paneGroupId) {
      chatTabsStore.focusGroup(paneGroupId);
      if (activeTab) void navigateToChatTab(activeTab.id);
    }
  }
</script>

<div
  class="w-full h-full relative cursor-auto"
  style={customStyle}
  role="button"
  tabindex="0"
  onclick={() => { openMenu = false; }}
  onkeydown={(event) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openMenu = false;
    }
  }}
>
  {#if showNewMessageButton}
    <DefaultChatNewMessageButton
      styleName={appSettings.newMessageButtonStyle}
      onScroll={scrollToBottom}
    />
  {/if}
  {#if isScrollingToMessage}
    <div
      class="absolute inset-0 z-50 flex items-center justify-center bg-black/50 text-white text-xl font-bold backdrop-blur-sm"
    >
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
  {:else if selectedCharacterIndex < 0 || !currentCharacter || selectedChatIndex < 0 || !currentChatSession || !sharedSettingsReady || !userPersonaReady}
    <div
      class="h-full w-full flex items-center justify-center text-textcolor2 bg-bgcolor"
    >
      {m.loadingChatData()}
    </div>
  {:else}
    <div
      class="default-chat-pane relative h-full w-full min-h-0 flex flex-col"
      class:has-chat-tabs={showTabBar && appSettings.showChatTabs}
      onpointerdowncapture={handlePanePointerDown}
    >
      <div class="rs-linux-csd-header-spacer shrink-0" aria-hidden="true"></div>
      {#if showTabBar}
        <ChatTabs groupId={paneGroupId} {reserveSidebarSpace} {allowSplit} />
      {/if}
      {#if appSettings.chatEdgeFade}
        <div
          class="pointer-events-none absolute left-0 right-0 z-20 rs-chat-edge-fade-top"
          class:top-0={!showTabBar || appSettings.showChatTabs === false}
          class:top-10={showTabBar && appSettings.showChatTabs}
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
        onscroll={handleScrollEvent}
      >
        <DefaultChatComposer
          settings={appSettings}
          currentCharacter={currentCharacter}
          {currentChatSession}
          {currentChatGenerating}
          {currentChatProcessStage}
          {autoMode}
          {isFocusedPane}
          presetMetaError={presetMetaQuery.error}
          suggestionSubModel={activePreset.subModel}
          suggestionAutoClean={activePreset.autoSuggestClean}
          {bottomFadeStyle}
          bind:messageInput
          bind:messageInputTranslate
          bind:fileInput
          bind:openMenu
          onRetryStartup={handleRetryStartup}
          onSend={send}
          onAbort={abortChat}
          onReroll={reroll}
        />
        {#if chatPanelStore.length > 0}
          <div class="mx-4 my-2 flex flex-col gap-2">
            {#each chatPanelStore as panel (panel.id)}
              <ChatPluginPanel
                html={panel.html}
                className={panel.className ?? ""}
                panelId={panel.id}
              />
            {/each}
          </div>
        {/if}
        {#if isOnboardingPending(currentCharacter, currentChatSession)}
          <div class="mx-4 my-2 flex justify-center">
            <button
              class="w-full max-w-xl flex items-center gap-3 px-4 py-3 rounded-md border border-darkborderc bg-darkbg text-left text-textcolor hover:bg-selected transition-colors"
              onclick={() => { void openOnboarding(); }}
            >
              <CompassIcon size={20} class="shrink-0 text-textcolor2" />
              <span class="flex flex-col min-w-0 flex-1">
                <span class="text-sm font-semibold">
                  {m.onboardingAvailable()}
                </span>
                <span class="text-xs text-textcolor2">
                  {m.onboardingAvailableDesc()}
                </span>
              </span>
              <ChevronRightIcon size={18} class="shrink-0 text-textcolor2" />
            </button>
          </div>
        {/if}
        {#if currentChat[0]?.data?.startsWith(coldStorageHeader)}
          {#await preLoadChat()}
            <div
              class="w-full flex justify-center text-textcolor2 italic mb-12"
            >
              {m.loadingChatData()}
            </div>
          {/await}
        {:else}
          {#if chatFoldedStateMessageIndex.index !== -1}
            <button class="w-full flex justify-center max-w-full p-4">
              <Button
                className="max-w-xl w-full"
                onclick={() => {
                  loadPagesUserExpanded = true;
                  loadPages += chatFoldedStateMessageIndex.index + 1;
                  chatFoldedState.data = null;
                }}
              >
                {m.loadMore()}
              </Button>
            </button>
          {/if}
          <Chats
            bind:this={chatsInstance}
            messages={currentChat}
            {messagesReady}
            {messageOffset}
            {totalMessageCount}
            {loadPages}
            renderFromBeginning={readingFromBeginning}
            onReroll={reroll}
            {unReroll}
            currentUsername={userPersonaQuery.data?.currentUsername ?? "User"}
            userIcon={userPersonaQuery.data?.userIcon ?? ""}
            userIconPortrait={userPersonaQuery.data?.userIconPortrait ?? false}
            bind:hasNewUnreadMessage={showNewMessageButton}
            targetCharacterIndex={selectedCharacterIndex}
            targetChatIndex={selectedChatIndex}
          />
          {#if messagesReady && (readingFromBeginning || (messageOffset === 0 && currentChat.length <= loadPages)) && totalMessageCount >= 0}
            {#if !isGroupCharacterLike(currentCharacter)}
              <Chat
                character={firstMessageCharacter}
                name={currentCharacter.name}
                message={getSelectedFirstMessage(
                  currentCharacter.firstMessage,
                  currentCharacter.alternateGreetings,
                  currentChatSession.fmIndex,
                )}
                role="char"
                img={firstMessageImage}
                idx={-1}
                altGreeting={currentCharacter.alternateGreetings.length > 0}
                largePortrait={currentCharacter.largePortrait}
                firstMessage={true}
                onReroll={() => { rerollFirstMessage("next"); }}
                unReroll={() => { rerollFirstMessage("previous"); }}
                isLastMemory={false}
                currentPage={normalizeFirstMessageIndex(
                  currentChatSession.fmIndex,
                  currentCharacter.alternateGreetings.length,
                ) + 2}
                totalPages={currentCharacter.alternateGreetings.length + 1}
              />
              {#if aiLawApplies() && totalMessageCount === 0}
                <div
                  class="ml-auto mr-auto mt-4 text-textcolor2 italic max-w-2/3 wrap-break-word text-center"
                >
                  {m.aiGenerationWarning()}
                </div>
              {/if}
              {#if !currentCharacter.removedQuotes && currentCharacter.creatorNotes.length >= 2}
                <CreatorQuote
                  quote={currentCharacter.creatorNotes}
                  onRemove={handleCreatorQuoteRemove}
                />
              {/if}
            {/if}
          {/if}
        {/if}
        {#if openMenu}
          <DefaultChatMenu
            settings={appSettings}
            {currentCharacter}
            {currentChatSession}
            canContinue={totalMessageCount >= 2 && currentChat.at(-1)?.role === "char"}
            {selectedCharacterIndex}
            {selectedChatIndex}
            bind:openChatList
            bind:openModuleList
            onClose={() => { openMenu = false; }}
            onScrollToBeginning={() => { void scrollToBeginning(); }}
            onScrollToBottom={() => { void scrollToBottom(); }}
            onRunAutoMode={() => { void runAutoMode(); }}
            onSendContinue={() => { void sendContinue(); }}
            onSetBooleanSetting={handleSetBooleanSetting}
            onScreenshot={handleScreenshot}
            onPostChatFile={handlePostChatFile}
            onOpenOnboarding={() => { void openOnboarding(); }}
            onReroll={() => { void reroll(); }}
          />
        {/if}
      </div>
    </div>
  {/if}
  {#if selectedCharacterIndex >= 0 && currentCharacter}
    <GenerationStatsFloat
      selectedChar={selectedCharacterIndex}
      selectedChat={selectedChatIndex}
    />
  {/if}
</div>

{#if isFocusedPane}
  {#if additionalFloatingActionButtons.length > 0 || getActiveOnboarding(currentCharacter)?.floatingButton}
    <div class="fixed top-4 right-4 flex flex-col gap-3 z-50">
      {#if getActiveOnboarding(currentCharacter)?.floatingButton}
        <button
          class="bg-darkbutton text-textcolor px-4 py-2 rounded-full shadow-lg flex items-center gap-2 hover:bg-selected transition-colors"
          title={m.onboarding()}
          aria-label={m.onboarding()}
          onclick={() => { void openOnboarding(); }}
        >
          <CompassIcon size={20} />
        </button>
      {/if}
      {#each additionalFloatingActionButtons as button (button.id)}
        <button
          class="bg-blue-500 text-white px-4 py-2 rounded-full shadow-lg flex items-center gap-2 hover:bg-blue-600 transition-colors"
          onclick={() => { void button.callback(); }}
        >
          <PluginDefinedIcon ico={button} />
        </button>
      {/each}
    </div>
  {/if}
  <LogExporterModal />
{/if}
