<script lang="ts">
import { getCurrentHypaV3Preset } from "src/ts/process/memory/hypav3";
  import type { SerializableHypaV3Data } from "@risuai/protocol/domain/hypaV3Data.ts";
import type { Message } from "@risuai/protocol/domain/database.ts";
  import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import { loadChatMessages } from "src/ts/storage/sql/messagePersistence";
  import * as m from "src/paraglide/messages";
  import { getFirstMessage, processRegexScript } from "./utils";

  interface Props {
    hypaV3Data: SerializableHypaV3Data;
  }

  let { hypaV3Data }: Props = $props();

  const messagesQuery = createSqlQuery({
    domains: ["message", "chat"],
    query: async () => {
      const chatId = activeSelection.chatId;
      if (!chatId) return [];
      const sql = await getSqlStorage();
      return loadChatMessages(sql, chatId);
    },
  });
  const messages = $derived(messagesQuery.data ?? []);

  /**
   * Applies regex processing to a candidate message when enabled.
   * 정규식 처리가 활성화된 경우 후보 메시지에 정규식 처리를 적용함.
   *
   * @param message - Candidate message, or null when none exists. 후보 메시지, 없을 때 null.
   * @param messageIndex - Index of the message used by regex processing. 정규식 처리에 사용할 메시지 인덱스.
   * @param shouldProcess - Whether regex processing is enabled. 정규식 처리 활성화 여부.
   * @returns Processed message or null. 처리된 메시지 또는 null.
   */
  async function processTargetIfNeeded(
    message: Message | null,
    messageIndex: number,
    shouldProcess: boolean,
  ): Promise<Message | null> {
    if (!message) return null;
    return shouldProcess
      ? await processRegexScript(message, messageIndex)
      : message;
  }

  /**
   * Finds the message immediately after the last summarized chat memo.
   * 마지막으로 요약된 채팅 메모 바로 다음 메시지를 찾음.
   *
   * @param summaries - Summaries in the current HypaV3 data. 현재 HypaV3 데이터의 요약 목록.
   * @param messages - Messages in the active chat. 활성 채팅의 메시지 목록.
   * @returns Next target and index, or null when the anchor cannot be resolved. 다음 대상과 인덱스, 기준 메시지를 찾을 수 없으면 null.
   */
  function findMessageAfterLastSummary(
    summaries: SerializableHypaV3Data["summaries"],
    messages: Message[],
  ): { message: Message | null; index: number } | null {
    const lastSummary = summaries.at(-1);
    if (!lastSummary) return null;
    const lastMessageIndex = messages.findIndex(
      (message) => message.chatId === lastSummary.chatMemos.at(-1),
    );
    if (lastMessageIndex === -1) return null;
    return {
      message: messages.at(lastMessageIndex + 1) ?? null,
      index: lastMessageIndex + 1,
    };
  }

  /**
   * Returns the display label for the next summarization target's chat id.
   * 다음 요약 대상의 채팅 ID 표시 라벨을 반환함.
   *
   * @param message - Target message to derive the label from. 라벨을 계산할 대상 메시지.
   * @returns Display label for the chat id. 채팅 ID 표시 라벨.
   */
  function getTargetChatIdLabel(message: Message): string {
    if (message.chatId === "first") {
      return m.hypaV3Modal_nextSummarizationFirstMessageLabel();
    }
    if (!message.chatId) {
      return m.hypaV3Modal_nextSummarizationNoMessageIdLabel();
    }
    return message.chatId;
  }

  async function getNextSummarizationTarget(): Promise<Message | null> {
    const shouldProcess = (await getCurrentHypaV3Preset()).settings
      .processRegexScript;

    const summaryTarget = findMessageAfterLastSummary(
      hypaV3Data.summaries,
      messages,
    );
    if (summaryTarget) {
      return processTargetIfNeeded(
        summaryTarget.message,
        summaryTarget.index,
        shouldProcess,
      );
    }

    // When no summaries exist OR couldn't find last connected message,
    // check if first message is available
    const firstMessage = await getFirstMessage();

    if (!firstMessage) {
      return processTargetIfNeeded(messages.at(0) ?? null, 0, shouldProcess);
    }

    // Will summarize first message
    const next: Message = {
      illustrations: [],
      role: "char",
      chatId: "first",
      data: firstMessage,
      saying: "",
      time: 0,
      generationInfo: {},
      promptInfo: {},
      name: "",
      otherUser: false,
      disabled: false,
      isComment: false,
    };

    return shouldProcess ? await processRegexScript(next) : next;
  }
</script>

<!-- Next Summarization Target -->
<div class="mt-2 sm:mt-4">
  {#await getNextSummarizationTarget() then nextMessage}
    {#if nextMessage}
      {@const chatId = getTargetChatIdLabel(nextMessage)}
      <div class="mb-2 text-sm sm:mb-4 text-zinc-400">
        {m.hypaV3Modal_nextSummarizationLabel().replace("{0}", chatId)}
      </div>

      <textarea
        class="w-full p-2 overflow-y-auto transition-colors border rounded-sm resize-none sm:p-4 min-h-40 sm:min-h-56 border-zinc-700 focus:outline-hidden text-zinc-200 bg-zinc-900"
        readonly
        value={nextMessage.data}
      ></textarea>
    {:else}
      <span class="text-sm text-red-400"
        >{m.hypaV3Modal_nextSummarizationNoMessagesFoundLabel()}</span
      >
    {/if}
  {:catch error}
    <span class="text-sm text-red-400"
      >{m.hypaV3Modal_nextSummarizationLoadingError().replace(
        "{0}",
        error instanceof Error ? error.message : String(error),
      )}</span
    >
  {/await}
</div>

<div class="mt-2 sm:mt-4">
  <div class="mb-2 text-sm sm:mb-4 text-zinc-400">
    {m.hypaV3Modal_summarizationConditionLabel()}
  </div>

  <!-- No First Message -->
  {#await getFirstMessage() then firstMessage}
    {#if !firstMessage}
      <span class="text-sm text-red-400"
        >{m.hypaV3Modal_emptySelectedFirstMessageLabel()}</span
      >
    {/if}
  {:catch}
    <span class="text-sm text-red-400"
      >{m.hypaV3Modal_emptySelectedFirstMessageLabel()}</span
    >
  {/await}
</div>
