<script lang="ts">
  import {
    LanguagesIcon,
    Laugh,
    Maximize2,
    MenuIcon,
    Plus,
    Send,
    XIcon,
  } from "@lucide/svelte";
  import { onDestroy, tick } from "svelte";
  import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import {
    popUpEditorStore,
    startupPhase,
  } from "src/ts/core/stores.svelte";
  import { hotkeyMatches } from "src/ts/gui/hotkey";
  import {
    androidComposerPrefill,
    clearAndroidComposerPrefill,
  } from "src/ts/android/androidNativeEntryState";
  import { getInlayAsset } from "src/ts/process/files/inlays";
  import { getMimeType } from "src/ts/media";
  import * as m from "src/paraglide/messages";
  import { v4 } from "uuid";
  import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
  import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
  import LiquidMergeSpinner from "../UI/LiquidMergeSpinner.svelte";
  import AssetInput from "./AssetInput.svelte";
  import Suggestion from "./Suggestion.svelte";
  import { isGroupCharacterLike } from "./chatHelpers";
  import { updateInputTranslateMessage } from "./defaultChatScreenSendHelpers";
  import type { DefaultChatSettings } from "./defaultChatScreenHelpers";

  interface Props {
    settings: DefaultChatSettings;
    currentCharacter: CharacterFields;
    currentChatSession: ChatFields;
    currentChatGenerating: boolean;
    currentChatProcessStage: number;
    autoMode: boolean;
    isFocusedPane: boolean;
    presetMetaError: Error | null;
    suggestionSubModel: string;
    suggestionAutoClean: boolean;
    bottomFadeStyle: string;
    messageInput: string;
    messageInputTranslate: string;
    fileInput: string[];
    openMenu: boolean;
    onRetryStartup: () => void;
    onSend: () => void | Promise<void>;
    onAbort: () => void | Promise<void>;
    onReroll: () => void | Promise<void>;
  }

  let {
    settings,
    currentCharacter,
    currentChatSession,
    currentChatGenerating,
    currentChatProcessStage,
    autoMode,
    isFocusedPane,
    presetMetaError,
    suggestionSubModel,
    suggestionAutoClean,
    bottomFadeStyle,
    messageInput = $bindable<string>(""),
    messageInputTranslate = $bindable<string>(""),
    fileInput = $bindable<string[]>([]),
    openMenu = $bindable(false),
    onRetryStartup,
    onSend,
    onAbort,
    onReroll,
  }: Props = $props();

  let toggleStickers = $state(false);
  let inputHeight = $state("44px");
  let spinnerSize = $derived(Math.floor((parseInt(inputHeight) || 44) * 0.8));
  let inputEle: HTMLTextAreaElement | undefined = $state();
  let inputTranslateHeight = $state("44px");
  let inputTranslateEle: HTMLTextAreaElement | undefined = $state();
  let popupEditingTarget = $state<"message" | "translate" | null>(null);
  let popupLongPressTimer: ReturnType<typeof setTimeout> | null = null;
  let popupTouchStartX = 0;
  let popupTouchStartY = 0;

  function clearPopupLongPressTimer(): void {
    if (popupLongPressTimer !== null) {
      clearTimeout(popupLongPressTimer);
      popupLongPressTimer = null;
    }
  }

  function openChatPopupEditor(target: "message" | "translate"): void {
    if (popupEditingTarget !== null) return;
    clearPopupLongPressTimer();
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    popupEditingTarget = target;
    popUpEditorStore.value =
      target === "message" ? messageInput : messageInputTranslate;
    popUpEditorStore.mode = "default";
    popUpEditorStore.language = "markdown";
    popUpEditorStore.open = true;
  }

  function handleChatPopupHotkey(
    event: KeyboardEvent,
    target: "message" | "translate",
  ): boolean {
    const popupHotkey = settings.hotkeys?.find(
      (hk) => hk.action === "popupEditor",
    );
    if (
      (event.ctrlKey || event.shiftKey || event.altKey) &&
      popupHotkey &&
      hotkeyMatches(popupHotkey, event)
    ) {
      event.preventDefault();
      openChatPopupEditor(target);
      return true;
    }
    return false;
  }

  function handleChatPopupContextMenu(
    event: MouseEvent,
    target: "message" | "translate",
  ): void {
    if (settings.longPressToPopupEditor) {
      event.preventDefault();
      openChatPopupEditor(target);
    }
  }

  function handleChatPopupTouchStart(
    event: TouchEvent,
    target: "message" | "translate",
  ): void {
    if (!settings.longPressToPopupEditor || event.touches.length !== 1) {
      clearPopupLongPressTimer();
      return;
    }
    const touch = event.touches[0];
    popupTouchStartX = touch.clientX;
    popupTouchStartY = touch.clientY;
    clearPopupLongPressTimer();
    popupLongPressTimer = setTimeout(() => {
      popupLongPressTimer = null;
      openChatPopupEditor(target);
    }, 550);
  }

  function handleChatPopupTouchMove(event: TouchEvent): void {
    if (popupLongPressTimer === null || event.touches.length !== 1) {
      clearPopupLongPressTimer();
      return;
    }
    const touch = event.touches[0];
    if (
      Math.abs(touch.clientX - popupTouchStartX) > 10 ||
      Math.abs(touch.clientY - popupTouchStartY) > 10
    ) {
      clearPopupLongPressTimer();
    }
  }

  $effect(() => {
    if (popupEditingTarget !== null && !popUpEditorStore.open) {
      const target = popupEditingTarget;
      popupEditingTarget = null;
      if (target === "message") {
        messageInput = popUpEditorStore.value;
        updateInputSizeAll();
        handleInputTranslateChange(false);
      } else {
        messageInputTranslate = popUpEditorStore.value;
        updateInputSizeAll();
        handleInputTranslateChange(true);
      }
    }
  });

  onDestroy(() => {
    clearPopupLongPressTimer();
  });
  let lastNativePrefillId = 0;
  let minigameDismissed = $state(false);
  let minigameWasGenerating = false;
  let minigameActive = $state(false);
  let minigameShouldBeFrozen = $state(false);
  let dinoGameInstance:
    | {
        freezeGame?: (message?: string) => void;
        resetGame?: () => void;
      }
    | undefined = $state();

  const loadDinoGame = () =>
    import("./WaitingDinoGame.svelte").then((module) => module.default);

  /**
   * Updates both composer textarea heights to fit their content.
   * 두 작성기 텍스트 영역 높이를 내용에 맞게 갱신함.
   */
  function updateInputSizeAll(): void {
    updateInputSize();
    updateInputTranslateSize();
  }

  /**
   * Updates the translated input textarea height.
   * 번역된 입력 텍스트 영역 높이를 갱신함.
   */
  function updateInputTranslateSize(): void {
    if (!inputTranslateEle) return;
    inputTranslateEle.style.height = "0";
    inputTranslateHeight = inputTranslateEle.scrollHeight + "px";
    inputTranslateEle.style.height = inputTranslateHeight;
  }

  /**
   * Updates the main input textarea height.
   * 기본 입력 텍스트 영역 높이를 갱신함.
   */
  function updateInputSize(): void {
    if (!inputEle) return;
    inputEle.style.height = "0";
    inputHeight = inputEle.scrollHeight + "px";
    inputEle.style.height = inputHeight;
  }

  /**
   * Handles changes in the translated input field.
   * 번역된 입력 필드 변경을 처리함.
   *
   * @param reverse - Whether to translate back into the main input. 기본 입력으로 역번역할지 여부.
   */
  function handleInputTranslateChange(reverse: boolean): void {
    updateInputSizeAll();
    void updateInputTranslateMessage({
      enabled: settings.useAutoTranslateInput,
      reverse,
      getInput: () => messageInput,
      setInput: (value) => {
        messageInput = value;
      },
      getTranslated: () => messageInputTranslate,
      setTranslated: (value) => {
        messageInputTranslate = value;
      },
    });
  }

  /**
   * Handles keybindings for the main composer textarea.
   * 기본 작성기 텍스트 영역의 키 바인딩을 처리함.
   *
   * @param event - Keyboard event. 키보드 이벤트.
   */
  function handleMainKeydown(event: KeyboardEvent): void {
    if (handleChatPopupHotkey(event, "message")) {
      return;
    }
    const key = event.key.toLocaleLowerCase();
    if (key === "enter" && !event.isComposing) {
      const shouldSend = settings.sendWithEnter
        ? !event.shiftKey
        : event.shiftKey;
      if (shouldSend) {
        void onSend();
        event.preventDefault();
      }
    }
    if (key === "m" && event.ctrlKey) {
      void onReroll();
      event.preventDefault();
    }
  }

  /**
   * Handles keybindings for the translated input textarea.
   * 번역된 입력 텍스트 영역의 키 바인딩을 처리함.
   *
   * @param event - Keyboard event. 키보드 이벤트.
   */
  function handleTranslateKeydown(event: KeyboardEvent): void {
    if (handleChatPopupHotkey(event, "translate")) {
      return;
    }
    const key = event.key.toLocaleLowerCase();
    if (key === "enter" && !event.shiftKey && settings.sendWithEnter) {
      void onSend();
      event.preventDefault();
    }
    if (key === "m" && event.ctrlKey) {
      void onReroll();
      event.preventDefault();
    }
  }

  /**
   * Appends post-file processing results to the composer fields.
   * 파일 후처리 결과를 작성기 필드에 추가함.
   *
   * @param results - Results returned by postChatFile. postChatFile이 반환한 결과.
   * @param currentInput - Current message input. 현재 메시지 입력.
   * @param currentFiles - Current file list. 현재 파일 목록.
   * @returns Updated input and file list. 갱신된 입력과 파일 목록.
   */
  function applyFileResults(
    results: readonly (
      | { type: "asset"; data: string }
      | { type: "text"; data: string; name: string }
      | { type: "void" }
    )[],
    currentInput: string,
    currentFiles: readonly string[],
  ): { input: string; files: string[] } {
    let input = currentInput;
    const files = [...currentFiles];
    for (const result of results) {
      if (result.type === "asset") {
        files.push(result.data);
      } else if (result.type === "text") {
        input += `{{file::${result.name}::${result.data}}}`;
      }
    }
    return { input, files };
  }

  /**
   * Reads a pasted image file and posts it through chat file handling.
   * 붙여넣은 이미지 파일을 읽어 채팅 파일 처리로 전송함.
   *
   * @param file - Pasted image file. 붙여넣은 이미지 파일.
   */
  async function handlePastedImage(file: File): Promise<void> {
    const uint8 = new Uint8Array(await file.arrayBuffer());
    const { postChatFile } =
      await import("src/ts/process/files/multisend");
    const results = await postChatFile({ name: file.name, data: uint8 });
    if (!results) return;
    const updated = applyFileResults(results, messageInput, fileInput);
    messageInput = updated.input;
    fileInput = updated.files;
    updateInputSizeAll();
  }

  /**
   * Handles pasted clipboard items and intercepts image files.
   * 클립보드 붙여넣기 항목을 처리하고 이미지 파일을 가로챔.
   *
   * @param event - Clipboard event. 클립보드 이벤트.
   */
  function handlePaste(event: ClipboardEvent): void {
    const items = event.clipboardData?.items;
    if (!items) return;
    let canceled = false;
    for (const item of items) {
      if (item.kind !== "file" || !item.type.startsWith("image")) continue;
      if (!canceled) {
        event.preventDefault();
        canceled = true;
      }
      const file = item.getAsFile();
      if (file) void handlePastedImage(file);
    }
  }

  /**
   * Toggles the sticker picker visibility.
   * 스티커 선택기 표시를 토글함.
   */
  function handleToggleStickers(): void {
    toggleStickers = !toggleStickers;
  }

  /**
   * Inserts a selected sticker asset token into the message input.
   * 선택한 스티커 자산 토큰을 메시지 입력에 삽입함.
   *
   * @param additionalAsset - Selected asset tuple. 선택한 자산 튜플.
   */
  function handleSelectSticker(
    additionalAsset: [string, string, string],
  ): void {
    let fileType = "img";
    const extension = additionalAsset[2];
    if (extension === "mp4" || extension === "webm") {
      fileType = "video";
    } else if (extension === "mp3" || extension === "wav") {
      fileType = "audio";
    }
    messageInput += `<span class='notranslate' translate='no'>{{${fileType}::${additionalAsset[0]}}}</span> *${additionalAsset[0]} added*`;
    updateInputSizeAll();
  }

  /**
   * Removes one pending file attachment.
   * 대기 중인 파일 첨부 하나를 제거함.
   *
   * @param index - File index to remove. 제거할 파일 인덱스.
   */
  function handleRemoveFile(index: number): void {
    fileInput.splice(index, 1);
    updateInputSizeAll();
  }

  /**
   * Applies suggestion text with optional cleanup for local models.
   * 로컬 모델용 선택적 정리를 적용해 제안 텍스트를 반영함.
   *
   * @param message - Suggested message text. 제안 메시지 텍스트.
   */
  function handleSuggestion(message: string): void {
    const shouldClean =
      suggestionAutoClean &&
      (suggestionSubModel === "textgen_webui" ||
        suggestionSubModel === "mancer" ||
        suggestionSubModel.startsWith("local_"));
    messageInput = shouldClean
      ? message.replace(/ +\(.+?\) *$| - [^"'*]*?$/, "")
      : message;
  }

  /**
   * Toggles the chat menu popover.
   * 채팅 메뉴 팝오버를 토글함.
   */
  function handleMenuToggle(event: MouseEvent): void {
    openMenu = !openMenu;
    event.stopPropagation();
  }

  /**
   * Adds an empty character message in the playground.
   * 플레이그라운드에서 빈 캐릭터 메시지를 추가함.
   */
  function handlePlaygroundAdd(): void {
    const chatId = activeSelection.chatId;
    if (chatId) {
      void getSqlStorage().then((sql) =>
        sql.message.create(chatId, {
          chatId: v4(),
          illustrations: [],
          role: "char",
          data: "",
          saying: "",
          time: Date.now(),
          generationInfo: {},
          promptInfo: {},
          name: "",
          otherUser: false,
          disabled: false,
          isComment: false,
        }),
      );
    }
  }

  /**
   * Starts the retry request for the chat runtime.
   * 채팅 런타임에 대한 재시도 요청을 시작함.
   */
  function handleRetryStartup(): void {
    onRetryStartup();
  }

  $effect(() => {
    const prefill = $androidComposerPrefill;
    if (!prefill || prefill.id === lastNativePrefillId || !isFocusedPane) {
      return;
    }
    if (prefill.characterId && prefill.characterId !== currentCharacter.chaId) {
      return;
    }
    if (prefill.chatId && prefill.chatId !== currentChatSession.id) return;
    const incoming = prefill.text.trim();
    lastNativePrefillId = prefill.id;
    clearAndroidComposerPrefill(prefill.id);
    if (!incoming) return;
    messageInput = messageInput.trim()
      ? `${messageInput}\n${incoming}`
      : incoming;
    void tick().then(() => {
      updateInputSizeAll();
      inputEle?.focus();
    });
  });

  $effect.pre(() => {
    void messageInput;
    void messageInputTranslate;
    updateInputSizeAll();
  });

  $effect(() => {
    void messageInput;
    void messageInputTranslate;
    updateInputSizeAll();
  });

  $effect(() => {
    if (currentChatGenerating && !minigameWasGenerating) {
      minigameDismissed = false;
      minigameShouldBeFrozen = false;
      if (minigameActive) {
        dinoGameInstance?.resetGame?.();
      }
      minigameActive = true;
    }
    if (!currentChatGenerating && minigameWasGenerating) {
      minigameShouldBeFrozen = true;
    }
    minigameWasGenerating = currentChatGenerating;
  });

  $effect(() => {
    if (minigameShouldBeFrozen) {
      dinoGameInstance?.freezeGame?.();
    }
  });
</script>

<div
  class="{settings.fixedChatTextarea
    ? 'sticky relative pt-2 pb-2 right-0 bottom-0'
    : 'mt-2 mb-2'} flex items-stretch w-full rs-chat-input-area-container"
  style={settings.fixedChatTextarea ? "z-index:29;" : ""}
>
  {#if settings.fixedChatTextarea && settings.fixedChatTextareaBottomCover}
    <div
      class="pointer-events-none absolute left-0 right-0 bottom-0 bg-bgcolor"
      style="height: max(0.5rem, var(--risu-safe-area-inset-bottom, 0.5rem));"
      aria-hidden="true"
    ></div>
  {/if}
  {#if settings.chatEdgeFade && settings.fixedChatTextarea && !settings.chatEdgeFadeFromBottom}
    <div
      class="pointer-events-none absolute left-0 right-0"
      style="bottom: calc(100% - 0.5rem); {bottomFadeStyle}"
      aria-hidden="true"
    ></div>
  {/if}
  <div class="flex items-stretch w-full rs-chat-input-row">
    {#if settings.useChatSticker && !isGroupCharacterLike(currentCharacter)}
      <button
        type="button"
        onclick={handleToggleStickers}
        class={"ml-4 bg-textcolor2 flex justify-center items-center  w-12 h-12 rounded-md hover:bg-blue-500 transition-colors rs-chat-sticker-btn text-left border-0 p-0 " +
          (toggleStickers ? "text-green-500" : "text-textcolor")}
      >
        <Laugh />
      </button>
    {/if}
    <div class="contents rs-chat-composer">
      <textarea
        class="peer text-input-area focus:border-textcolor transition-colors outline-hidden text-textcolor p-2 min-w-0 border border-r-0 bg-bgcolor rounded-md rounded-r-none input-text text-xl grow ml-4 border-darkborderc resize-none overflow-y-hidden overflow-x-hidden max-w-full placeholder:text-sm rs-chat-textarea"
        data-testid="chat-input"
        bind:value={messageInput}
        bind:this={inputEle}
        onkeydown={handleMainKeydown}
        oncontextmenu={(e) => handleChatPopupContextMenu(e, "message")}
        ontouchstart={(e) => handleChatPopupTouchStart(e, "message")}
        ontouchmove={handleChatPopupTouchMove}
        ontouchend={clearPopupLongPressTimer}
        ontouchcancel={clearPopupLongPressTimer}
        onpaste={handlePaste}
        oninput={() => {
          updateInputSizeAll();
          handleInputTranslateChange(false);
        }}
        style:height={inputHeight}
      ></textarea>

      <button
        type="button"
        onclick={() => openChatPopupEditor("message")}
        title={m.hotkeyDesc_popupEditor()}
        aria-label={m.hotkeyDesc_popupEditor()}
        class="peer-focus:border-textcolor bg-bgcolor flex justify-center border-y border-darkborderc items-center text-textcolor2 hover:text-white p-2.5 sm:p-3 hover:bg-blue-500 transition-colors touch-manipulation rs-chat-popup-editor-btn"
        style:height={inputHeight}
      >
        <Maximize2 size={18} />
      </button>

      {#if currentChatGenerating}
        <button
          aria-labelledby="cancel"
          class="peer-focus:border-textcolor bg-bgcolor flex justify-center border-y border-darkborderc items-center text-textcolor p-3 hover:bg-blue-500 hover:text-white transition-colors rs-chat-cancel-btn"
          onclick={() => {
            void onAbort();
          }}
          style:height={inputHeight}
        >
          {#if settings.useLiquidLoadingSpinner}
            <LiquidMergeSpinner
              size={spinnerSize}
              stage={currentChatProcessStage}
              {autoMode}
            />
          {:else}
            <div
              class="loadmove chat-process-stage-{currentChatProcessStage}"
              class:autoload={autoMode}
            ></div>
          {/if}
        </button>
      {:else if $startupPhase !== "chat-ready"}
        <button
          onclick={handleRetryStartup}
          disabled={!presetMetaError}
          title={presetMetaError?.message ?? "Chat runtime is loading"}
          class="bg-bgcolor flex justify-center border-y border-darkborderc items-center text-textcolor2 px-3 text-xs rs-chat-loading-btn"
          style:height={inputHeight}
        >
          {presetMetaError ? "Retry" : "Loading…"}
        </button>
      {:else}
        <button
          onclick={() => {
            void onSend();
          }}
          class="bg-bgcolor flex justify-center border-y border-darkborderc items-center text-textcolor p-3 peer-focus:border-textcolor hover:bg-blue-500 hover:text-white transition-colors button-icon-send rs-chat-send-btn"
          style:height={inputHeight}
        >
          <Send />
        </button>
      {/if}
      {#if activeSelection.chaId !== "§playground"}
        <button
          onclick={handleMenuToggle}
          class="peer-focus:border-textcolor bg-bgcolor mr-2 flex border-y border-r border-darkborderc justify-center items-center text-textcolor p-3 rounded-r-md hover:bg-blue-500 hover:text-white transition-colors rs-chat-menu-btn"
          style:height={inputHeight}
        >
          <MenuIcon />
        </button>
      {:else}
        <button
          type="button"
          onclick={handlePlaygroundAdd}
          class="peer-focus:border-textcolor bg-bgcolor mr-2 flex border-y border-r border-darkborderc justify-center items-center text-textcolor p-3 rounded-r-md hover:bg-blue-500 hover:text-white transition-colors rs-chat-menu-btn text-left"
          style:height={inputHeight}
        >
          <Plus />
        </button>
      {/if}
    </div>
  </div>
</div>

{#if minigameActive && settings.waitingMinigame !== false && !minigameDismissed}
  {#await loadDinoGame() then DinoGame}
    <div
      class="relative shrink-0 mx-4 my-1 rounded-md overflow-hidden border border-darkborderc bg-bgcolor"
      style={settings.fixedChatTextarea ? "z-index:29;" : ""}
    >
      <button
        class="absolute right-1 top-1 z-10 p-1 bg-darkbg text-textcolor rounded-md transition-colors hover:text-draculared focus:text-draculared"
        aria-label="Close minigame"
        onclick={() => {
          minigameDismissed = true;
          minigameActive = false;
          dinoGameInstance = undefined;
        }}
      >
        <XIcon size={16} />
      </button>
      <DinoGame bind:this={dinoGameInstance} />
    </div>
  {/await}
{/if}

{#if settings.useAutoTranslateInput && activeSelection.chaId !== "§playground"}
  <div class="flex items-center mt-2 mb-2">
    <label for="messageInputTranslate" class="text-textcolor ml-4">
      <LanguagesIcon />
    </label>
    <textarea
      id="messageInputTranslate"
      class="text-textcolor rounded-md p-2 min-w-0 bg-bgcolor input-text text-xl grow ml-4 mr-2 border-darkbutton resize-none focus:bg-selected overflow-y-hidden overflow-x-hidden max-w-full"
      bind:value={messageInputTranslate}
      bind:this={inputTranslateEle}
      onkeydown={handleTranslateKeydown}
      oncontextmenu={(e) => handleChatPopupContextMenu(e, "translate")}
      ontouchstart={(e) => handleChatPopupTouchStart(e, "translate")}
      ontouchmove={handleChatPopupTouchMove}
      ontouchend={clearPopupLongPressTimer}
      ontouchcancel={clearPopupLongPressTimer}
      oninput={() => {
        updateInputSizeAll();
        handleInputTranslateChange(true);
      }}
      placeholder={m.enterMessageForTranslateToEnglish()}
      style:height={inputTranslateHeight}
    ></textarea>
  </div>
{/if}

{#if fileInput.length > 0}
  <div
    class="flex items-center ml-4 flex-wrap p-2 m-2 border-darkborderc border rounded-md bg-bgcolor"
  >
    {#each fileInput as file, index (index)}
      {#await getInlayAsset(file) then inlayAsset}
        {#if inlayAsset}
          <div class="relative">
            {#if inlayAsset.type === "image"}
              <img
                src={inlayAsset.data}
                alt="Inlay"
                class="max-w-48 max-h-48 border border-darkborderc"
              />
            {:else if inlayAsset.type === "video"}
              <video
                controls
                class="max-w-48 max-h-48 border border-darkborderc"
              >
                <source
                  src={inlayAsset.data}
                  type={inlayAsset.name
                    ? getMimeType(inlayAsset.name)
                    : "video/mp4"}
                />
                <track kind="captions" />
                Your browser does not support the video tag.
              </video>
            {:else if inlayAsset.type === "audio"}
              <audio
                controls
                class="max-w-48 max-h-24 border border-darkborderc"
              >
                <source
                  src={inlayAsset.data}
                  type={inlayAsset.name
                    ? getMimeType(inlayAsset.name)
                    : "audio/mpeg"}
                />
                Your browser does not support the audio tag.
              </audio>
            {:else}
              <div class="max-w-24 max-h-24">{file}</div>
            {/if}
            <button
              class="absolute -right-1 -top-1 p-1 bg-darkbg text-textcolor rounded-md transition-colors hover:text-draculared focus:text-draculared"
              onclick={() => {
                handleRemoveFile(index);
              }}
            >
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
    <AssetInput {currentCharacter} onSelect={handleSelectSticker} />
  </div>
{/if}

{#if settings.useAutoSuggestions}
  <Suggestion
    messageInput={handleSuggestion}
    send={() => {
      void onSend();
    }}
  />
{/if}

<style>
  .chat-process-stage-1 { border-top: 0.4rem solid #60a5fa; border-left: 0.4rem solid #60a5fa; }
  .chat-process-stage-2 { border-top: 0.4rem solid #db2777; border-left: 0.4rem solid #db2777; }
  .chat-process-stage-3 { border-top: 0.4rem solid #34d399; border-left: 0.4rem solid #34d399; }
  .chat-process-stage-4 { border-top: 0.4rem solid #8b5cf6; border-left: 0.4rem solid #8b5cf6; }
  .autoload { border-top: 0.4rem solid #10b981; border-left: 0.4rem solid #10b981; }
  @keyframes spin {
    0% { transform: rotate(0deg); }
    100% { transform: rotate(360deg); }
  }
</style>
