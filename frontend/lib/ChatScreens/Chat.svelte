<script lang="ts">
  import { ArrowLeftRightIcon, PencilIcon } from "@lucide/svelte";
  import { aiLawApplies } from "src/ts/core/globalApi.svelte";
  import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
  import { risuChatParser } from "src/ts/process/scripts/scripts";
  import { displayController } from "src/ts/chatRender";
  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { getChatScreenContext } from "./chatScreenContext.svelte";
  import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
  import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import * as m from "src/paraglide/messages";
  import {
    ParseMarkdown,
    type CbsConditions,
  } from "../../ts/parser/parser.svelte";
  import type { CharacterRuntimeFields } from "../../ts/character/characterParseFields";
  import { HideIconStore } from "../../ts/core/stores.svelte";
  import type {
    Message,
    MessageGenerationInfo,
    StreamingDisplayOptimizationMode,
  } from "@risuai/protocol/domain/database.ts";
  import { illustrationDisplayLayout } from "src/ts/process/illustration/illustrationDisplay";
  import {
    CHARACTER_RENDER_KEYS,
    CHAT_RENDER_KEYS,
    CHAT_SETTINGS_KEYS,
    branchFromMessage,
    getMaxWidth,
    mergeChatSettings,
    removeMessageAt,
    saveEditedMessage as persistEditedMessage,
    toggleBookmark as toggleBookmarkAt,
    toggleMessageDisabled,
    toggleMessagesAboveDisabled,
    toggleMessageRole,
    type ChatAppSettings,
  } from "./chatHelpers";
  import { copyMessage } from "./chatCopyHelpers";
  import {
    handleButtonTriggerWithin as handleButtonTrigger,
    handleFormTriggerWithin as handleFormTrigger,
  } from "./chatTriggerHelpers";
  import ChatMessageBody from "./ChatMessageBody.svelte";
  import ChatIconButtons from "./ChatIconButtons.svelte";
  import ChatGenInfo from "./ChatGenInfo.svelte";
  import ChatSenderIcon from "./ChatSenderIcon.svelte";
  import ChatHtmlRenderer from "./ChatHtmlRenderer.svelte";

  let translating = $state(false);
  let editMode = $state(false);
  let statusMessage: string = $state("");
  let retranslate = $state(false);
  let editTranslationMode = $state(false);
  let loadingTranslationEdit = $state(false);
  let editTranslationText = $state("");
  let editTranslationKey: string | null = null;
  let chatBodyRevision = $state(0);

  interface Props {
    message?: string;
    name?: string;
    largePortrait?: boolean;
    isLastMemory: boolean;
    img?: string | Promise<string>;
    idx?: number;
    scriptIdx?: number;
    messageGenerationInfo?: MessageGenerationInfo | null;
    rerollIcon?: boolean | "dynamic";
    role?: string | null;
    totalLength?: number;
    onReroll?: (messageIndex?: number) => void | Promise<void>;
    unReroll?: (messageIndex?: number) => void | Promise<void>;
    character?: CharacterRuntimeFields | string | null;
    firstMessage?: boolean;
    altGreeting?: boolean;
    currentPage?: number;
    totalPages?: number;
    isComment?: boolean;
    disabled?: boolean | "allBefore";
    isOptimizedStreamingMessage?: boolean;
    streamingOptimizationMode?: StreamingDisplayOptimizationMode;
    rawStreamingText?: string;
    hideButtons?: boolean;
    sourceMessage?: Message;
    chatTarget?: ChatExecutionTarget;
  }

  let {
    message = $bindable(""),
    name = "",
    largePortrait = false,
    isLastMemory,
    img = "",
    idx = -1,
    scriptIdx = idx,
    rerollIcon = false,
    messageGenerationInfo = null,
    role = "",
    totalLength = 0,
    onReroll = () => {},
    unReroll = () => {},
    character = null,
    firstMessage = false,
    altGreeting = false,
    currentPage = 1,
    totalPages = 1,
    isComment = false,
    disabled = false,
    isOptimizedStreamingMessage = false,
    streamingOptimizationMode = "off",
    rawStreamingText = message,
    hideButtons = false,
    sourceMessage,
    chatTarget,
  }: Props = $props();

  const sharedChatScreen = getChatScreenContext();
  const settingsQuery = sharedChatScreen
    ? null
    : createSqlQuery({
        query: async () => {
          trackSettingKeys(CHAT_SETTINGS_KEYS);
          const sql = await getSqlStorage();
          return sql.setting.getMany(CHAT_SETTINGS_KEYS);
        },
      });
  let appSettings: ChatAppSettings = $derived(
    sharedChatScreen
      ? sharedChatScreen.chatSettings
      : mergeChatSettings(settingsQuery?.data),
  );
  const characterQuery = sharedChatScreen
    ? null
    : createSqlQuery({
        domains: ["character"],
        query: async () => {
          const chaId = activeSelection.chaId;
          if (!chaId) return null;
          const sql = await getSqlStorage();
          return sql.character.read(chaId, ...CHARACTER_RENDER_KEYS);
        },
      });
  const chatQuery = sharedChatScreen
    ? null
    : createSqlQuery({
        domains: ["chat"],
        query: async () => {
          const chatId = activeSelection.chatId;
          if (!chatId) return null;
          const sql = await getSqlStorage();
          return sql.chat.read(chatId, ...CHAT_RENDER_KEYS);
        },
      });
  let activeCharacter = $derived(
    sharedChatScreen ? sharedChatScreen.character : (characterQuery?.data ?? null),
  );
  let activeChatSession = $derived(
    sharedChatScreen ? sharedChatScreen.chat : (chatQuery?.data ?? null),
  );

  let effectiveChatTarget: ChatExecutionTarget | undefined = $derived.by(
    () => {
      if (chatTarget) return chatTarget;
      const chatId = activeSelection.chatId;
      const chaId = activeSelection.chaId;
      return chaId && chatId ? { characterId: chaId, chatId } : undefined;
    },
  );

  let msgDisplay = $state("");
  let translated = $state(false);
  let partialEditEnabled = $state(true);
  let translationViewControlsDisabled = $derived(
    editMode || editTranslationMode || loadingTranslationEdit,
  );
  let originalEditControlDisabled = $derived(
    editTranslationMode || loadingTranslationEdit,
  );
  let translationEditControlDisabled = $derived(
    editMode || loadingTranslationEdit,
  );
  let renderedGenerationInfo = $derived(
    sourceMessage?.generationInfo ?? messageGenerationInfo,
  );

  /**
   * Updates the live streaming display inputs from the chat renderer.
   * 채팅 렌더러에서 실시간 스트리밍 표시 입력을 갱신함.
   *
   * @param state - New streaming display state. 새 스트리밍 표시 상태.
   */
  export function updateStreamingDisplay(state: {
    isOptimizedStreamingMessage: boolean;
    streamingOptimizationMode: StreamingDisplayOptimizationMode;
    rawStreamingText: string;
  }): void {
    isOptimizedStreamingMessage = state.isOptimizedStreamingMessage;
    streamingOptimizationMode = state.streamingOptimizationMode;
    rawStreamingText = state.rawStreamingText;
  }

  /**
   * Rerolls or restores the message at the currently displayed index.
   * 현재 표시된 인덱스의 메시지를 리롤하거나 되돌림.
   *
   * @param direction - Direction of the reroll action. 리롤 동작 방향.
   */
  async function rerollAtCurrentMessage(
    direction: "previous" | "next",
  ): Promise<void> {
    const targetIndex = idx;
    if (direction === "previous") {
      await unReroll(targetIndex);
    } else {
      await onReroll(targetIndex);
    }
  }

  /**
   * Removes the current message after optional confirmation.
   * 선택적 확인 후 현재 메시지를 제거함.
   *
   * @param event - Mouse event carrying modifier keys. 보조 키를 포함한 마우스 이벤트.
   * @param recursive - Whether long-press recursive removal was requested. 길게 누르기 연속 제거 요청 여부.
   */
  async function removeMessage(
    event: MouseEvent,
    recursive?: boolean,
  ): Promise<void> {
    await removeMessageAt(idx, event.shiftKey, recursive, appSettings);
  }

  /**
   * Saves the edited message through SQL persistence.
   * SQL 영속화를 통해 편집된 메시지를 저장함.
   *
   * @param newData - New message body. 새 메시지 본문.
   * @param createBranch - Whether to fork a branch before saving. 저장 전 브랜치 분기 여부.
   */
  async function saveEditedMessage(
    newData: string,
    createBranch = false,
  ): Promise<void> {
    await persistEditedMessage(
      idx,
      newData,
      createBranch,
      (snapshotSource) => $state.snapshot(snapshotSource),
    );
  }

  /**
   * Saves edits using the current message text.
   * 현재 메시지 본문을 사용해 편집을 저장함.
   *
   * @param createBranch - Whether to fork a branch before saving. 저장 전 브랜치 분기 여부.
   */
  async function edit(createBranch = false): Promise<void> {
    await saveEditedMessage(message, createBranch);
  }

  /**
   * Enters original message editing mode.
   * 원문 메시지 편집 모드로 진입함.
   */
  function startOriginalEdit(): void {
    if (originalEditControlDisabled) return;
    editMode = true;
  }

  /**
   * Toggles original message editing mode.
   * 원문 메시지 편집 모드를 토글함.
   */
  function toggleOriginalEdit(): void {
    if (originalEditControlDisabled) return;
    if (editMode) {
      editMode = false;
      void edit(false);
    } else {
      startOriginalEdit();
    }
  }

  /**
   * Exits editing mode and saves the message as a new branch.
   * 편집 모드를 종료하고 메시지를 새 브랜치로 저장함.
   */
  function editAsBranch(): void {
    editMode = false;
    void edit(true);
  }

  /**
   * Toggles the translated view.
   * 번역 보기를 토글함.
   */
  function toggleTranslation(): void {
    if (translationViewControlsDisabled) return;
    translated = !translated;
  }

  /**
   * Requests translation to rerun for the message.
   * 메시지 번역을 다시 실행하도록 요청함.
   */
  function requestRetranslation(): void {
    if (translationViewControlsDisabled) return;
    retranslate = true;
  }

  /**
   * Handles partial edits produced by the partial edit controller.
   * 부분 편집 컨트롤러가 생성한 부분 편집을 처리함.
   *
   * @param event - Custom save event with edit payload. 편집 페이로드가 담긴 사용자 지정 저장 이벤트.
   */
  async function handlePartialEditSave(
    event: CustomEvent<{
      newData: string;
      target: "original" | "translation";
      translationKey?: string;
    }>,
  ): Promise<void> {
    if (idx < 0) return;
    if (event.detail.target === "translation") {
      if (!event.detail.translationKey) return;
      await updateTranslationCache(
        event.detail.translationKey,
        event.detail.newData,
      );
      return;
    }
    message = event.detail.newData;
    await saveEditedMessage(event.detail.newData, false);
    displaya(event.detail.newData);
  }

  /**
   * Writes a translation into the LLM translation cache and refreshes display.
   * 번역을 LLM 번역 캐시에 기록하고 화면을 새로고침함.
   *
   * @param key - Translation cache key. 번역 캐시 키.
   * @param data - Translated text data. 번역된 텍스트 데이터.
   */
  async function updateTranslationCache(
    key: string,
    data: string,
  ): Promise<void> {
    const { setLLMCache } = await import("../../ts/translator/translator");
    await setLLMCache(key, data);
    editTranslationText = data;
    chatBodyRevision += 1;
  }

  /**
   * Loads cached translation data for partial translation editing.
   * 부분 번역 편집용 캐시된 번역 데이터를 불러옴.
   *
   * @returns Cache key and translation data, or null when unavailable. 캐시 키와 번역 데이터, 사용 불가 시 null.
   */
  async function getTranslationPartialEditContext(): Promise<{
    key: string;
    data: string;
  } | null> {
    if (!translated || appSettings.translatorType !== "llm") return null;
    const key = await getTranslationCacheKey();
    if (!key) return null;
    const { getLLMCache } = await import("../../ts/translator/translator");
    const data = await getLLMCache(key);
    return data === null ? null : { key, data };
  }

  /**
   * Builds CBS conditions for the current message.
   * 현재 메시지의 CBS 조건을 구성함.
   *
   * @returns CBS condition object. CBS 조건 객체.
   */
  function getCbsCondition(): CbsConditions {
    return {
      firstmsg: firstMessage,
      chatRole: sourceMessage?.role ?? (role ?? undefined),
    };
  }

  /**
   * Computes the translation cache key for the rendered message.
   * 렌더링된 메시지의 번역 캐시 키를 계산함.
   *
   * @returns Translation cache key. 번역 캐시 키.
   */
  async function getTranslationCacheKey(): Promise<string> {
    if (appSettings.translateBeforeHTMLFormatting) {
      return msgDisplay;
    }
    const mode = appSettings.legacyTranslation ? "notrim" : "pretranslate";
    return await ParseMarkdown(
      msgDisplay,
      character,
      mode,
      scriptIdx,
      getCbsCondition(),
      effectiveChatTarget,
    );
  }

  /**
   * Loads cached translation text into the translation editor.
   * 캐시된 번역 텍스트를 번역 편집기로 불러옴.
   */
  async function loadTranslationForEdit(): Promise<void> {
    if (translationViewControlsDisabled) return;
    loadingTranslationEdit = true;
    try {
      const key = await getTranslationCacheKey();
      const { getLLMCache } = await import("../../ts/translator/translator");
      const cached = await getLLMCache(key);
      editTranslationKey = key;
      editTranslationText = cached ?? "";
      editTranslationMode = true;
    } catch (error) {
      editTranslationKey = null;
      throw error;
    } finally {
      loadingTranslationEdit = false;
    }
  }

  /**
   * Saves translation editor contents to the translation cache.
   * 번역 편집기 내용을 번역 캐시에 저장함.
   */
  async function saveTranslationEdit(): Promise<void> {
    if (editTranslationKey === null) return;
    await updateTranslationCache(editTranslationKey, editTranslationText);
    editTranslationKey = null;
    editTranslationMode = false;
  }

  /**
   * Renders a message string into displayed parser output.
   * 메시지 문자열을 표시용 파서 출력으로 렌더링함.
   *
   * @param sourceMessageText - Message text to render. 렌더링할 메시지 텍스트.
   */
  function displaya(sourceMessageText: string): void {
    msgDisplay = risuChatParser(sourceMessageText, {
      chara: name,
      chatID: scriptIdx,
      rmVar: true,
      visualize: true,
      cbsConditions: getCbsCondition(),
      chatTarget: effectiveChatTarget,
    });
  }

  /**
   * Sets a transient status message shown beside message buttons.
   * 메시지 버튼 옆에 표시할 일시적 상태 메시지를 설정함.
   *
   * @param statusText - Message text to show. 표시할 메시지 텍스트.
   * @param timeout - Auto-clear delay in milliseconds; zero keeps it. 자동 지우기 지연 밀리초. 0이면 유지함.
   */
  function setStatusMessage(statusText: string, timeout = 0): void {
    statusMessage = statusText;
    if (timeout === 0) return;
    setTimeout(() => {
      statusMessage = "";
    }, timeout);
  }

  let blankMessage = $derived(
    ((message === "{{none}}" || message === "{{blank}}" || message === "") &&
      idx === -1) ||
      isComment,
  );
  let displayMessage = $derived(
    isOptimizedStreamingMessage
      ? rawStreamingText
      : illustrationDisplayLayout(message, sourceMessage?.illustrations)
          .display,
  );
  let renderRawStreaming = $derived(
    isOptimizedStreamingMessage && streamingOptimizationMode === "strong",
  );
  let displayContext = $derived({
    author: name,
    index: scriptIdx,
    first: firstMessage,
    target: effectiveChatTarget,
  });

  $effect.pre(() => {
    void displayController.revision;
    if (renderRawStreaming) return;
    const context = displayContext;
    msgDisplay = risuChatParser(displayMessage, {
      chara: context.author,
      chatID: context.index,
      rmVar: true,
      visualize: true,
      cbsConditions: { firstmsg: Boolean(context.first), chatRole: undefined },
      chatTarget: context.target,
    });
  });

  /**
   * Renders custom GUI HTML through the CBS parser.
   * CBS 파서를 통해 사용자 지정 GUI HTML을 렌더링함.
   *
   * @param html - Raw GUI HTML template. 원본 GUI HTML 템플릿.
   * @returns Parsed HTML body element. 파싱된 HTML 본문 요소.
   */
  function RenderGUIHtml(html: string): Element {
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(
        risuChatParser(html, {
          chatID: scriptIdx,
          cbsConditions: getCbsCondition(),
          chatTarget: effectiveChatTarget,
        }),
        "text/html",
      );
      return doc.body;
    } catch {
      return document.createElement("div");
    }
  }

  /**
   * Handles captured click events that may trigger scripts inside a message.
   * 메시지 내부 스크립트를 트리거할 수 있는 캡처된 클릭 이벤트를 처리함.
   *
   * @param event - Captured UI event. 캡처된 UI 이벤트.
   */
  async function handleButtonTriggerWithin(event: UIEvent): Promise<void> {
    await handleButtonTrigger(event, hideButtons, Boolean(activeCharacter));
  }

  /**
   * Handles captured form submissions inside a message.
   * 메시지 내부의 캡처된 폼 제출을 처리함.
   *
   * @param event - Captured submit event. 캡처된 제출 이벤트.
   */
  async function handleFormTriggerWithin(event: SubmitEvent): Promise<void> {
    await handleFormTrigger(event, hideButtons);
  }

  let isBookmarked = $derived(
    activeChatSession?.bookmarks?.some(
      (bookmark) => bookmark.messageId === sourceMessage?.chatId,
    ) ?? false,
  );

  /**
   * Toggles a bookmark for the current message.
   * 현재 메시지의 북마크를 토글함.
   */
  async function handleToggleBookmark(): Promise<void> {
    await toggleBookmarkAt(idx, name);
  }

  /**
   * Creates a branch after the current message.
   * 현재 메시지 뒤에 브랜치를 생성함.
   */
  async function handleBranch(): Promise<void> {
    await branchFromMessage(idx);
  }

  /**
   * Toggles disabled state for the current message.
   * 현재 메시지의 비활성화 상태를 토글함.
   */
  async function handleToggleDisabled(): Promise<void> {
    await toggleMessageDisabled(idx);
  }

  /**
   * Toggles all-above disabled state for the current message.
   * 현재 메시지의 위쪽 전체 비활성화 상태를 토글함.
   */
  async function handleToggleAboveDisabled(): Promise<void> {
    await toggleMessagesAboveDisabled(idx);
  }

  /**
   * Toggles the user/character role of the current message.
   * 현재 메시지의 사용자/캐릭터 역할을 토글함.
   */
  async function handleToggleRole(): Promise<void> {
    await toggleMessageRole(idx);
  }

  /**
   * Copies the current message as rich HTML or plain text.
   * 현재 메시지를 리치 HTML 또는 일반 텍스트로 복사함.
   */
  async function handleCopy(): Promise<void> {
    const copyText = renderRawStreaming
      ? risuChatParser(rawStreamingText, {
          chara: name,
          chatID: scriptIdx,
          rmVar: true,
          visualize: true,
          cbsConditions: getCbsCondition(),
          chatTarget: effectiveChatTarget,
        })
      : msgDisplay;
    await copyMessage({
      copyText,
      activeCharacter,
      scriptIdx,
      cbsConditions: getCbsCondition(),
      chatTarget: effectiveChatTarget,
      role: role ?? "",
      name,
      generationInfo: renderedGenerationInfo,
      onCopiedStatus: (statusText) => setStatusMessage(statusText),
    });
  }
</script>

{#snippet textBox()}
  <ChatMessageBody
    bind:message
    bind:editMode
    bind:editTranslationText
    bind:translated
    bind:translating
    bind:retranslate
    {name}
    {character}
    {firstMessage}
    {scriptIdx}
    {idx}
    {totalLength}
    {msgDisplay}
    role={role ?? null}
    {isComment}
    {blankMessage}
    {hideButtons}
    {editTranslationMode}
    {isOptimizedStreamingMessage}
    {renderRawStreaming}
    {rawStreamingText}
    {sourceMessage}
    {effectiveChatTarget}
    {renderedGenerationInfo}
    settings={appSettings}
    {partialEditEnabled}
    {chatBodyRevision}
    onStartOriginalEdit={startOriginalEdit}
    onSaveTranslationEdit={saveTranslationEdit}
    onPartialEditSave={handlePartialEditSave}
    getTranslationEditContext={getTranslationPartialEditContext}
  />
{/snippet}

{#snippet genInfo()}
  <ChatGenInfo
    {hideButtons}
    {renderedGenerationInfo}
    showRequestInfo={Boolean(appSettings.requestInfoInsideChat || aiLawApplies())}
    {idx}
    translatorType={appSettings.translatorType}
    {translated}
    {editTranslationMode}
    {translationEditControlDisabled}
    onRequestRetranslation={requestRetranslation}
    onSaveTranslationEdit={saveTranslationEdit}
    onLoadTranslationForEdit={loadTranslationForEdit}
  />
{/snippet}

{#snippet iconButtons(options: { applyTextColors?: boolean } = {})}
  <ChatIconButtons
    {hideButtons}
    {isComment}
    {statusMessage}
    translator={appSettings.translator}
    {blankMessage}
    {isOptimizedStreamingMessage}
    {renderRawStreaming}
    {translated}
    {translating}
    {translationViewControlsDisabled}
    {editMode}
    {originalEditControlDisabled}
    useChatCopy={appSettings.useChatCopy}
    enableBookmark={Boolean(appSettings.enableBookmark)}
    swipe={appSettings.swipe}
    showFirstMessagePages={appSettings.showFirstMessagePages}
    {activeCharacter}
    {isBookmarked}
    {rerollIcon}
    {altGreeting}
    {firstMessage}
    {currentPage}
    {totalPages}
    {idx}
    ttsText={isOptimizedStreamingMessage ? rawStreamingText : message}
    applyTextColors={options.applyTextColors ?? true}
    onRemove={removeMessage}
    onCopy={handleCopy}
    onToggleTranslation={toggleTranslation}
    onToggleOriginalEdit={toggleOriginalEdit}
    onEditBranch={editAsBranch}
    onReroll={rerollAtCurrentMessage}
    onToggleBookmark={handleToggleBookmark}
    onBranch={handleBranch}
    onToggleDisabled={handleToggleDisabled}
    onToggleAboveDisabled={handleToggleAboveDisabled}
  />
{/snippet}

{#snippet senderIcon(options: { rounded?: boolean; styleFix?: string } = {})}
  <ChatSenderIcon
    {blankMessage}
    playground={activeSelection.chaId === "§playground"}
    {img}
    {largePortrait}
    iconsize={appSettings.iconsize}
    {name}
    rounded={options.rounded}
    styleFix={options.styleFix}
  />
{/snippet}

{#if disabled === true}
  <div class="w-full border-t-2 border-dashed border-blue-500"></div>
{/if}
<div
  class="flex max-w-full justify-center risu-chat items-center"
  data-chat-index={idx}
  data-chat-id={sourceMessage?.chatId ?? ""}
  style:border-top={isLastMemory
    ? `${appSettings.memoryLimitThickness}px solid rgba(98, 114, 164, 0.7)`
    : ""}
  onclickcapture={handleButtonTriggerWithin}
  onsubmitcapture={handleFormTriggerWithin}
>
  <div
    class="text-textcolor mt-1 ml-4 mr-4 mb-1 p-2 bg-transparent grow border-t-gray-900 border-opacity/30 border-transparent flexium items-start"
    style:max-width={getMaxWidth(appSettings.chatLimitSize)}
  >
    {#if appSettings.theme === "mobilechat" && !blankMessage}
      <div
        class={role === "user"
          ? "flex items-start w-full justify-end"
          : "flex items-start w-full justify-start"}
      >
        {#if role !== "user"}
          {@render senderIcon({ rounded: true })}
        {/if}
        <div
          class="flex flex-col max-w-[85%] sm:max-w-[75%] mx-2"
          class:items-end={role === "user"}
        >
          {#if role !== "user" && name}
            <span class="text-xs text-textcolor2 font-medium mb-1 ml-1">
              {name}
            </span>
          {/if}
          <div
            class="rounded-2xl p-3 shadow-md border"
            class:bg-darkbg={role !== "user"}
            class:border-darkborderc={role !== "user"}
            class:bg-selected={role === "user"}
            class:border-borderc={role === "user"}
            class:rounded-tl-none={role !== "user"}
            class:rounded-tr-none={role === "user"}
          >
            <div class="text-textcolor">{@render textBox()}</div>
            {#if sourceMessage?.time}
              <span
                class="text-xs text-textcolor2/80 mt-1 block"
                class:text-right={role === "user"}
              >
                {new Intl.DateTimeFormat(undefined, {
                  hour: "2-digit",
                  minute: "2-digit",
                  second: "2-digit",
                  month: "2-digit",
                  day: "2-digit",
                  hour12: false,
                }).format(sourceMessage.time)}
              </span>
            {/if}
          </div>
          {#if !hideButtons}
            <div
              class="flex items-center mt-1 w-full"
              class:justify-end={role === "user"}
            >
              {#if role !== "user"}
                {@render genInfo()}
              {/if}
              {@render iconButtons()}
            </div>
          {/if}
        </div>
        {#if role === "user"}
          {@render senderIcon({ rounded: true })}
        {/if}
      </div>
    {:else if appSettings.theme === "cardboard" && !blankMessage}
      <div class="w-full flex flex-col px-0 sm:px-4 py-4 relative">
        <div
          class="rounded-xl shadow-xl border p-4 flex flex-col transition-colors relative {role ===
          'user'
            ? 'bg-selected/20 border-borderc/40'
            : 'bg-darkbg border-darkborderc'}"
        >
          <div class="flex gap-4 mt-2 flex-col sm:flex-row">
            <div class="flex flex-col items-center">
              <div
                class="sm:h-96 sm:w-72 sm:min-w-72 w-48 h-64 overflow-hidden rounded-lg"
              >
                {@render senderIcon({
                  rounded: false,
                  styleFix: "height:100%;width:100%;object-fit:cover;",
                })}
              </div>
              <h2
                class="text-base font-bold text-textcolor text-center mt-2 max-w-full text-ellipsis"
              >
                {name}
              </h2>
            </div>
            {#if editMode}
              <div class="grow flex flex-col">
                <textarea
                  class="grow h-138 sm:h-96 overflow-y-auto bg-darkbg/50 text-textcolor border border-darkborderc rounded-lg p-3 mb-2 resize-none message-edit-area focus:outline-hidden focus:border-borderc"
                  bind:value={message}
                ></textarea>
                <div class="flex justify-end gap-2">
                  <button
                    class="text-sm px-3 py-1.5 text-textcolor2 border border-darkborderc hover:bg-darkbutton rounded-md hover:text-textcolor transition-all flex items-center gap-1"
                    onclick={() => {
                      editMode = false;
                      void edit();
                    }}
                  >
                    <PencilIcon size={16} />
                    <span>{m.edit()}</span>
                  </button>
                </div>
              </div>
            {:else}
              <div
                class="grow h-138 sm:h-96 overflow-y-auto p-2 mb-2 sm:mb-0 pb-10 text-textcolor"
              >
                {@render textBox()}
              </div>
            {/if}
          </div>
          {#if !hideButtons}
            <div
              class="absolute bottom-2 right-2 bg-darkbutton/90 backdrop-blur-xs px-2 py-1 rounded-lg border border-darkborderc text-textcolor2 shadow-md flex items-center gap-1"
            >
              {@render genInfo()}
              {@render iconButtons()}
            </div>
          {/if}
        </div>
      </div>
    {:else if appSettings.theme === "customHTML" && !blankMessage}
      <ChatHtmlRenderer
        dom={RenderGUIHtml(appSettings.guiHTML)}
        {textBox}
        {senderIcon}
        {iconButtons}
        {genInfo}
      />
    {:else}
      {@render senderIcon({ rounded: appSettings.roundIcons })}
      <span class="flex flex-col ml-4 w-full max-w-full min-w-0 text-black">
        <div class="flexium items-center chat-width">
          {#if activeSelection.chaId === "§playground" && !blankMessage && sourceMessage}
            <span
              class="chat-width text-xl border-darkborderc flex items-center text-textcolor"
            >
              <span>
                {sourceMessage.role === "char" ? "Assistant" : "User"}
              </span>
              {#if !hideButtons}
                <button
                  class="ml-2 text-textcolor2 hover:text-textcolor"
                  onclick={() => {
                    void handleToggleRole();
                  }}
                >
                  <ArrowLeftRightIcon size="18" />
                </button>
              {/if}
            </span>
          {:else if !blankMessage && !$HideIconStore}
            <div
              class="chat-width text-xl unmargin text-textcolor flex items-center"
            >
              <span>{name}</span>
            </div>
          {/if}
          {@render iconButtons()}
        </div>
        {@render genInfo()}
        {@render textBox()}
      </span>
    {/if}
  </div>
</div>

{#if disabled}
  <div
    class={{
      "w-full border-t-2 border-dashed": true,
      "border-blue-500": disabled === true,
      "border-amber-500": disabled === "allBefore",
    }}
  ></div>
{/if}
