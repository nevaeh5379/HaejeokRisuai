<script lang="ts">
  import { BotIcon, PencilIcon, RefreshCcwIcon, ScissorsIcon } from "@lucide/svelte";
  import { getModelInfo } from "src/ts/model/modellist";
  import { getChatScreenContext } from "./chatScreenContext.svelte";
  import { capitalize } from "src/ts/util/util";
  import * as m from "src/paraglide/messages";
  import type { MessageGenerationInfo } from "@risuai/protocol/domain/database.ts";
  import { alertRequestData } from "../../ts/gui/alert";

  interface Props {
    hideButtons: boolean;
    renderedGenerationInfo: MessageGenerationInfo | null | undefined;
    showRequestInfo: boolean;
    idx: number;
    translatorType: string;
    translated: boolean;
    editTranslationMode: boolean;
    translationEditControlDisabled: boolean;
    onRequestRetranslation: () => void;
    onSaveTranslationEdit: () => void | Promise<void>;
    onLoadTranslationForEdit: () => void | Promise<void>;
  }

  let {
    hideButtons,
    renderedGenerationInfo,
    showRequestInfo,
    idx,
    translatorType,
    translated,
    editTranslationMode,
    translationEditControlDisabled,
    onRequestRetranslation,
    onSaveTranslationEdit,
    onLoadTranslationForEdit,
  }: Props = $props();

  const sharedChatScreen = getChatScreenContext();

  let modelShortName = $derived(
    renderedGenerationInfo
      ? capitalize(
          getModelInfo(renderedGenerationInfo.model ?? "", {
            customModels: sharedChatScreen?.chatSettings.customModels,
          }).shortName ?? "",
        )
      : "",
  );

  /**
   * Opens generation details for the current message.
   * 현재 메시지의 생성 정보를 엶.
   */
  function handleRequestInfo(): void {
    if (!renderedGenerationInfo) return;
    alertRequestData({
      genInfo: renderedGenerationInfo,
      idx,
    });
  }

  /**
   * Saves or loads the translation editor depending on the current mode.
   * 현재 모드에 따라 번역 편집기를 저장하거나 불러옴.
   */
  function handleTranslationEdit(): void {
    if (editTranslationMode) {
      void onSaveTranslationEdit();
    } else {
      void onLoadTranslationForEdit();
    }
  }

  /**
   * Returns button styling for the translation editor toggle.
   * 번역 편집기 토글의 버튼 스타일을 반환함.
   */
  function translationEditClass(): string {
    if (editTranslationMode) {
      return "text-blue-400 hover:ring-darkbutton hover:ring-3 hover:text-textcolor";
    }
    if (translationEditControlDisabled) {
      return "text-textcolor2 opacity-50 cursor-not-allowed";
    }
    return "text-textcolor2 hover:ring-darkbutton hover:ring-3 hover:text-textcolor";
  }
</script>

{#if !hideButtons}
  <div class="flex flex-col items-end">
    {#if renderedGenerationInfo?.truncated}
      <div
        class="text-sm p-1 text-draculared border-darkborderc float-end mr-2 my-1 rounded-md flex justify-center items-center"
        title={m.truncatedMessage()}
      >
        <ScissorsIcon size={20} />
        <span class="ml-1">{m.truncated()}</span>
      </div>
    {/if}
    {#if renderedGenerationInfo && showRequestInfo}
      <button
        class="text-sm p-1 text-textcolor2 border-darkborderc float-end mr-2 my-1
                    hover:ring-darkbutton hover:ring-3 rounded-md hover:text-textcolor transition-all flex justify-center items-center"
        onclick={handleRequestInfo}
      >
        <BotIcon size={20} />
        <span class="ml-1">{modelShortName}</span>
      </button>
    {/if}
    {#if translatorType === "llm" && translated}
      <button
        class="text-sm p-1 text-textcolor2 border-darkborderc float-end mr-2 my-1
                            hover:ring-darkbutton hover:ring-3 rounded-md hover:text-textcolor transition-all flex justify-center items-center"
        onclick={onRequestRetranslation}
      >
        <RefreshCcwIcon size={20} />
        <span class="ml-1">{m.retranslate()}</span>
      </button>
      <button
        class={"text-sm p-1 border-darkborderc float-end mr-2 my-1 rounded-md transition-all flex justify-center items-center " +
          translationEditClass()}
        disabled={translationEditControlDisabled}
        onclick={handleTranslationEdit}
      >
        <PencilIcon size={20} />
        <span class="ml-1">
          {editTranslationMode ? m.editTranslationSave() : m.editTranslation()}
        </span>
      </button>
    {/if}
  </div>
{/if}
