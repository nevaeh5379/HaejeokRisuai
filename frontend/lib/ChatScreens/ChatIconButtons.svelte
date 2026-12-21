<script lang="ts">
  import {
    ArrowLeft,
    ArrowRight,
    BookmarkIcon,
    CopyIcon,
    DownloadIcon,
    FileText,
    GitBranch,
    LanguagesIcon,
    PencilIcon,
    PowerOff,
    RefreshCcwIcon,
    Scissors,
    SplitIcon,
    TrashIcon,
    Volume2Icon,
  } from "@lucide/svelte";
  import { longpress } from "src/ts/gui/longtouch";
  import { ConnectionOpenStore } from "src/ts/sync/multiuserState";
  import { openLogExporterFrom, openLogExporterSingle } from "src/ts/logexporter/index";
  import { sleep } from "src/ts/util/util";
  import * as m from "src/paraglide/messages";
  import PopupButton from "../UI/PopupButton.svelte";
  import { isGroupCharacterLike } from "./chatHelpers";

  type CharacterPreview = {
    readonly type?: unknown;
    readonly ttsMode?: string;
  };

  interface Props {
    hideButtons: boolean;
    isComment: boolean;
    statusMessage: string;
    translator: string;
    blankMessage: boolean;
    isOptimizedStreamingMessage: boolean;
    renderRawStreaming: boolean;
    translated: boolean;
    translating: boolean;
    translationViewControlsDisabled: boolean;
    editMode: boolean;
    originalEditControlDisabled: boolean;
    useChatCopy: boolean;
    enableBookmark: boolean;
    swipe: boolean;
    showFirstMessagePages: boolean;
    activeCharacter: CharacterPreview | null;
    isBookmarked: boolean;
    rerollIcon: boolean | "dynamic";
    altGreeting: boolean;
    firstMessage: boolean;
    currentPage: number;
    totalPages: number;
    idx: number;
    ttsText: string;
    applyTextColors?: boolean;
    onRemove: (event: MouseEvent, recursive?: boolean) => void | Promise<void>;
    onCopy: () => Promise<void>;
    onToggleTranslation: () => void;
    onToggleOriginalEdit: () => void;
    onEditBranch: () => void;
    onReroll: (direction: "previous" | "next") => void | Promise<void>;
    onToggleBookmark: () => Promise<void>;
    onBranch: () => Promise<void>;
    onToggleDisabled: () => Promise<void>;
    onToggleAboveDisabled: () => Promise<void>;
  }

  let {
    hideButtons,
    isComment,
    statusMessage,
    translator,
    blankMessage,
    isOptimizedStreamingMessage,
    renderRawStreaming,
    translated,
    translating,
    translationViewControlsDisabled,
    editMode,
    originalEditControlDisabled,
    useChatCopy,
    enableBookmark,
    swipe,
    showFirstMessagePages,
    activeCharacter,
    isBookmarked,
    rerollIcon,
    altGreeting,
    firstMessage,
    currentPage,
    totalPages,
    idx,
    ttsText,
    applyTextColors = true,
    onRemove,
    onCopy,
    onToggleTranslation,
    onToggleOriginalEdit,
    onEditBranch,
    onReroll,
    onToggleBookmark,
    onBranch,
    onToggleDisabled,
    onToggleAboveDisabled,
  }: Props = $props();

  /**
   * Copies the current message after a short delay.
   * 짧은 지연 후 현재 메시지를 복사합니다.
   */
  async function handleCopyClick(): Promise<void> {
    await onCopy();
  }

  /**
   * Adds a bookmark after a short delay.
   * 짧은 지연 후 북마크를 추가합니다.
   */
  async function handleBookmarkClick(): Promise<void> {
    await sleep(1);
    await onToggleBookmark();
  }

  /**
   * Creates a branch after a short delay.
   * 짧은 지연 후 브랜치를 생성합니다.
   */
  async function handleBranchClick(): Promise<void> {
    await sleep(1);
    await onBranch();
  }

  /**
   * Toggles message disabled state after a short delay.
   * 짧은 지연 후 메시지 비활성화 상태를 토글합니다.
   */
  async function handleDisableClick(): Promise<void> {
    await sleep(1);
    await onToggleDisabled();
  }

  /**
   * Toggles all-above disabled state after a short delay.
   * 짧은 지연 후 위쪽 전체 비활성화 상태를 토글합니다.
   */
  async function handleDisableAboveClick(): Promise<void> {
    await sleep(1);
    await onToggleAboveDisabled();
  }

  /**
   * Speaks the current message through the selected TTS provider.
   * 선택한 TTS 제공자를 통해 현재 메시지를 읽습니다.
   */
  async function handleTtsClick(): Promise<void> {
    const { sayTTS } = await import("src/ts/process/tts/tts");
    await sayTTS(null, ttsText);
  }

  /**
   * Exports logs starting from the current message.
   * 현재 메시지부터 로그 내보내기를 실행합니다.
   */
  function handleExportFrom(): void {
    openLogExporterFrom(idx);
  }

  /**
   * Exports only the current message.
   * 현재 메시지만 내보냅니다.
   */
  function handleExportSingle(): void {
    openLogExporterSingle(idx);
  }

  /**
   * Returns whether the character can use TTS.
   * 캐릭터가 TTS를 사용할 수 있는지 반환합니다.
   */
  function canUseTts(): boolean {
    if (!activeCharacter || isGroupCharacterLike(activeCharacter)) return false;
    return Boolean(
      activeCharacter.ttsMode && activeCharacter.ttsMode !== "none",
    );
  }
</script>

{#snippet translationButton(showNames = false)}
  {#if translator !== "" && !blankMessage && !isOptimizedStreamingMessage}
    <button
      class={"flex items-center cursor-pointer hover:text-blue-500 transition-colors button-icon-translate " +
        (translated ? "text-blue-400" : "")}
      class:translating
      disabled={translationViewControlsDisabled}
      onclick={onToggleTranslation}
    >
      <LanguagesIcon />
      {#if showNames}
        <span class="ml-1">{m.translate()}</span>
      {/if}
    </button>
  {/if}
  {#if idx > -1 && !isOptimizedStreamingMessage}
    <button
      title={m.edit()}
      class={"flex items-center hover:text-blue-500 transition-colors button-icon-edit " +
        (editMode ? "text-blue-400" : "")}
      disabled={originalEditControlDisabled}
      onclick={onToggleOriginalEdit}
    >
      <PencilIcon size={20} />
      {#if showNames}
        <span class="ml-1">{m.edit()}</span>
      {/if}
    </button>
    {#if editMode}
      <button
        title={`${m.edit()} (${m.branch()})`}
        class="flex items-center hover:text-blue-500 transition-colors button-icon-edit-branch"
        onclick={onEditBranch}
      >
        <GitBranch size={20} />
        {#if showNames}
          <span class="ml-1">{m.edit()} ({m.branch()})</span>
        {/if}
      </button>
    {/if}
  {/if}
{/snippet}

{#snippet majorIconButtonsBody(showNames: boolean)}
  {#if useChatCopy && !blankMessage}
    <button
      class="flex items-center hover:text-blue-500 transition-colors button-icon-copy"
      onclick={handleCopyClick}
    >
      <CopyIcon size={20} />
      {#if showNames}
        <span class="ml-1">{m.copy()}</span>
      {/if}
    </button>
  {/if}
  {#if (idx > -1 || (firstMessage && !blankMessage)) && !renderRawStreaming}
    <button
      class="flex items-center hover:text-blue-500 transition-colors button-icon-export-from"
      onclick={handleExportFrom}
      title="이 메시지부터 로그 내보내기"
    >
      <DownloadIcon size={20} />
      {#if showNames}
        <span class="ml-1">여기서부터</span>
      {/if}
    </button>
    <button
      class="flex items-center hover:text-blue-500 transition-colors button-icon-export-single"
      onclick={handleExportSingle}
      title="이 메시지만 내보내기"
    >
      <FileText size={20} />
      {#if showNames}
        <span class="ml-1">이 메시지만</span>
      {/if}
    </button>
  {/if}
  {#if idx > -1}
    {#if canUseTts()}
      <button
        class="flex items-center hover:text-blue-500 transition-colors button-icon-tts"
        onclick={() => {
          void handleTtsClick();
        }}
      >
        <Volume2Icon size={20} />
        {#if showNames}
          <span class="ml-1">TTS</span>
        {/if}
      </button>
    {/if}
    {#if !$ConnectionOpenStore}
      <button
        class="flex items-center hover:text-blue-500 transition-colors button-icon-remove"
        onclick={(event) => {
          void onRemove(event, false);
        }}
        use:longpress={(event) => {
          void onRemove(event, true);
        }}
      >
        <TrashIcon size={20} />
        {#if showNames}
          <span class="ml-1">{m.remove()}</span>
        {/if}
      </button>
    {/if}
  {/if}
{/snippet}

{#snippet rerolls()}
  {#if rerollIcon || altGreeting}
    {#if swipe || altGreeting}
      <button
        class="flex items-center hover:text-blue-500 transition-colors button-icon-unreroll"
        class:dyna-icon={rerollIcon === "dynamic"}
        onclick={() => {
          void onReroll("previous");
        }}
      >
        <ArrowLeft size={22} />
      </button>
      {#if firstMessage && swipe && showFirstMessagePages}
        <span class="flex items-center text-xs text-textcolor2">
          {currentPage}/{totalPages}
        </span>
      {/if}
      <button
        class="flex items-center hover:text-blue-500 transition-colors button-icon-reroll"
        class:dyna-icon={rerollIcon === "dynamic"}
        onclick={() => {
          void onReroll("next");
        }}
      >
        <ArrowRight size={22} />
      </button>
    {:else}
      <button
        class="flex items-center hover:text-blue-500 transition-colors button-icon-reroll"
        class:dyna-icon={rerollIcon === "dynamic"}
        onclick={() => {
          void onReroll("next");
        }}
      >
        <RefreshCcwIcon size={20} />
      </button>
    {/if}
  {/if}
{/snippet}

{#snippet minorIconButtonsBody(showNames: boolean)}
  {#if enableBookmark}
    <button
      class="flex items-center hover:text-blue-500 transition-colors button-icon-bookmark {isBookmarked
        ? 'text-yellow-400'
        : ''}"
      onclick={handleBookmarkClick}
    >
      <BookmarkIcon size={20} />
      {#if showNames}
        <span class="ml-1">{m.bookmark()}</span>
      {/if}
    </button>
  {/if}
  <button
    class="flex items-center hover:text-blue-500 transition-colors"
    onclick={handleBranchClick}
  >
    <SplitIcon size={20} />
    {#if showNames}
      <span class="ml-1">{m.branch()}</span>
    {/if}
  </button>
  <button
    class="flex items-center hover:text-blue-500 transition-colors"
    onclick={handleDisableClick}
  >
    <PowerOff size={20} />
    {#if showNames}
      <span class="ml-1">{m.disableMessage()}</span>
    {/if}
  </button>
  <button
    class="flex items-center hover:text-blue-500 transition-colors"
    onclick={handleDisableAboveClick}
  >
    <Scissors size={20} />
    {#if showNames}
      <span class="ml-1">{m.disableAbove()}</span>
    {/if}
  </button>
{/snippet}

{#if !hideButtons}
  <div
    class="grow flex items-center justify-end"
    class:text-textcolor2={applyTextColors}
  >
    {#if isComment}
      <button
        class="flex items-center hover:text-blue-500 transition-colors button-icon-remove"
        onclick={(event) => {
          void onRemove(event, true);
        }}
      >
        <TrashIcon size={20} />
      </button>
    {:else}
      <span class="text-xs">{statusMessage}</span>
      <div class="flex items-center ml-2 gap-2">
        {@render translationButton()}
        {#if window.innerWidth >= 640}
          {@render majorIconButtonsBody(false)}
          {#if activeCharacter}
            <PopupButton>
              {@render minorIconButtonsBody(true)}
            </PopupButton>
          {/if}
        {:else}
          {#if activeCharacter}
            <PopupButton>
              {@render majorIconButtonsBody(true)}
              {@render minorIconButtonsBody(true)}
            </PopupButton>
          {:else}
            {@render majorIconButtonsBody(false)}
          {/if}
        {/if}
        {@render rerolls()}
      </div>
    {/if}
  </div>
{/if}
