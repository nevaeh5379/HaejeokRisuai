<script lang="ts">
  import { GitBranch } from "@lucide/svelte";
  import { changeChatTo, foldChatToMessage } from "src/ts/core/globalApi.svelte";
  import { getModelInfo } from "src/ts/model/modellist";
  import { ColorSchemeTypeStore } from "src/ts/gui/colorscheme";
  import { displayController } from "src/ts/chatRender";
  import type { ChatExecutionTarget } from "src/ts/process/request/requestContracts";
  import type { CharacterRuntimeFields } from "../../ts/character/characterParseFields";
  import type {
    Message,
    MessageGenerationInfo,
  } from "@risuai/protocol/domain/database.ts";
  import * as m from "src/paraglide/messages";
  import AutoresizeArea from "../UI/GUI/TextAreaResizable.svelte";
  import ChatBody from "./ChatBody.svelte";
  import PartialEditController from "./PartialEditController.svelte";
  import type { ChatAppSettings } from "./chatHelpers";

  interface PartialEditDetail {
    newData: string;
    target: "original" | "translation";
    translationKey?: string;
  }

  interface Props {
    message: string;
    name: string;
    character: CharacterRuntimeFields | string | null;
    firstMessage: boolean;
    scriptIdx: number;
    idx: number;
    totalLength: number;
    msgDisplay: string;
    role: string | null;
    isComment: boolean;
    blankMessage: boolean;
    hideButtons: boolean;
    editMode: boolean;
    editTranslationMode: boolean;
    editTranslationText: string;
    isOptimizedStreamingMessage: boolean;
    renderRawStreaming: boolean;
    rawStreamingText: string;
    sourceMessage?: Message;
    effectiveChatTarget?: ChatExecutionTarget;
    renderedGenerationInfo: MessageGenerationInfo | null | undefined;
    settings: ChatAppSettings;
    partialEditEnabled: boolean;
    chatBodyRevision: number;
    translated: boolean;
    translating: boolean;
    retranslate: boolean;
    onStartOriginalEdit: () => void;
    onSaveTranslationEdit: () => void | Promise<void>;
    onPartialEditSave: (event: CustomEvent<PartialEditDetail>) => void | Promise<void>;
    getTranslationEditContext: () => Promise<{ key: string; data: string } | null>;
  }

  let {
    message = $bindable(""),
    name,
    character,
    firstMessage,
    scriptIdx,
    idx,
    totalLength,
    msgDisplay,
    role,
    isComment,
    blankMessage,
    hideButtons,
    editMode = $bindable<boolean>(false),
    editTranslationMode,
    editTranslationText = $bindable(""),
    isOptimizedStreamingMessage,
    renderRawStreaming,
    rawStreamingText,
    sourceMessage,
    effectiveChatTarget,
    renderedGenerationInfo,
    settings,
    partialEditEnabled,
    chatBodyRevision,
    translated = $bindable(false),
    translating = $bindable(false),
    retranslate = $bindable(false),
    onStartOriginalEdit,
    onSaveTranslationEdit,
    onPartialEditSave,
    getTranslationEditContext,
  }: Props = $props();

  let bodyRoot: HTMLElement | null = $state(null);

  let modelShortName = $derived(
    renderedGenerationInfo
      ? (getModelInfo(renderedGenerationInfo.model ?? "", {
          customModels: settings.customModels,
        }).shortName ?? "")
      : "",
  );

  /**
   * Saves translation edits from the long-press handler.
   * 길게 누르기 핸들러에서 번역 편집을 저장함.
   */
  function handleTranslationLongPress(): void {
    void onSaveTranslationEdit();
  }

  /**
   * Exits original edit mode from the long-press handler.
   * 길게 누르기 핸들러에서 원문 편집 모드를 종료함.
   */
  function handleEditLongPress(): void {
    editMode = false;
  }

  /**
   * Navigates to the source chat of a branched-from comment.
   * 분기 출처 주석의 원본 채팅으로 이동함.
   *
   * @param parts - Split comment tokens. 분할된 주석 토큰.
   */
  function followBranchedFrom(parts: string[]): void {
    void changeChatTo(parts[2] ?? "");
    void foldChatToMessage(parts[4]);
  }

  /**
   * Starts editing when the message body is clicked in click-to-edit mode.
   * 클릭 편집 모드에서 메시지 본문을 클릭하면 편집을 시작함.
   */
  function handleBodyClick(): void {
    if (
      !hideButtons &&
      settings.clickToEdit &&
      idx > -1 &&
      !isOptimizedStreamingMessage
    ) {
      onStartOriginalEdit();
    }
  }
</script>



{#if editTranslationMode}
  <AutoresizeArea
    bind:value={editTranslationText}
    handleLongPress={handleTranslationLongPress}
  />
{/if}
{#if editMode}
  <AutoresizeArea
    bind:value={message}
    handleLongPress={handleEditLongPress}
  />
{:else if isComment}
  <div class="w-full flex justify-center text-textcolor2 italic mb-12">
    {#if msgDisplay.startsWith("{{specialcomment")}
      {@const parts = msgDisplay.split("::")}
      {@const type = parts[1]}
      {#if type === "branchedfrom"}
        {#if hideButtons}
          <span class="text-blue-500">
            <GitBranch size={20} class="inline-block mr-1" />
            {m.branchedText().replace("{}", parts[3] ?? "")}
          </span>
        {:else}
          <button
            class="text-blue-500 hover:underline"
            onclick={() => {
              followBranchedFrom(parts);
            }}
          >
            <GitBranch size={20} class="inline-block mr-1" />
            {m.branchedText().replace("{}", parts[3] ?? "")}
          </button>
        {/if}
      {/if}
    {:else}
      {msgDisplay}
    {/if}
  </div>
{:else if blankMessage}
  <div class="w-full flex justify-center text-textcolor2 italic mb-12">
    {m.noMessage()}
  </div>
{:else}
  {@const chatReloadPointer = displayController.revision}
  {@const totalLengthPointer = idx > totalLength - 6 ? totalLength : 0}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <span
    class="text chat-width chattext prose minw-0"
    class:hidden={editTranslationMode}
    class:prose-invert={$ColorSchemeTypeStore === "dark"}
    bind:this={bodyRoot}
    onclick={handleBodyClick}
    style:font-size="{0.875 * (settings.zoomsize / 100)}rem"
    style:line-height="{settings.lineHeight *
      (settings.zoomsize / 100)}rem"
  >
    <ChatBody
      {character}
      {firstMessage}
      idx={scriptIdx}
      {msgDisplay}
      {name}
      {bodyRoot}
      renderRevision={chatBodyRevision}
      reloadKey={`${totalLengthPointer}|${chatReloadPointer}`}
      {modelShortName}
      {role}
      bind:translated
      bind:translating
      bind:retranslate
      {renderRawStreaming}
      {rawStreamingText}
      {sourceMessage}
      chatTarget={effectiveChatTarget}
    />
  </span>
  {#if !hideButtons && idx >= 0 && !editTranslationMode && !isOptimizedStreamingMessage && partialEditEnabled && (settings.enableBlockPartialEdit || settings.enableDragPartialEdit)}
    <PartialEditController
      messageData={message}
      {bodyRoot}
      blockEditEnabled={settings.enableBlockPartialEdit}
      dragEditEnabled={settings.enableDragPartialEdit}
      translatedView={translated}
      zoomsize={settings.zoomsize}
      lineHeight={settings.lineHeight}
      getTranslationEditContext={getTranslationEditContext}
      on:save={onPartialEditSave}
    />
  {/if}
{/if}
