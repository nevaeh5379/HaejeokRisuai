<script lang="ts">
  import type {
    ContextTokenBreakdown,
    Message,
  } from "@risuai/protocol/domain/database.ts";
  import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
  import { alertGenerationInfoStore } from "src/ts/gui/alert";
  import { alertStore } from "src/ts/core/stores.svelte";
  import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
  import { estimateLiveContextUsage } from "src/ts/process/chat/contextUsage";
  import { aiLawApplies, getFetchData } from "src/ts/core/globalApi.svelte";
  import { getModelInfo } from "src/ts/model/modellist";
  import { createSettingsQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { tokenize } from "src/ts/tokenizer/tokenizer";
  import * as m from "src/paraglide/messages";
  import Button from "../UI/GUI/Button.svelte";
  import TextAreaInput from "../UI/GUI/TextAreaInput.svelte";
  import ContextUsageBar from "../UI/ContextUsageBar.svelte";
  import { beautifyJSON } from "./AlertCompUtils";

  interface Props {
    generationInfoMenuIndex: number;
    activeMessages: Message[];
    activeChatData: Partial<Pick<ChatFields, "hypaV2Data">> | null | undefined;
  }

  let {
    generationInfoMenuIndex = $bindable(),
    activeMessages,
    activeChatData,
  }: Props = $props();

  let estimatedBreakdown = $state<ContextTokenBreakdown | null>(null);
  let estimatingBreakdown = $state(false);
  const customModelsQuery = createSettingsQuery(["customModels"]);

  $effect(() => {
    const isOpen = $alertStore.type === "requestdata";
    const genStore = $alertGenerationInfoStore;
    const savedBreakdown = genStore?.genInfo.contextBreakdown ?? null;
    const chaId = activeSelection.chaId;
    const chatId = activeSelection.chatId;

    if (
      !isOpen ||
      generationInfoMenuIndex !== 0 ||
      savedBreakdown !== null ||
      !chaId ||
      !chatId ||
      chaId === "§playground"
    ) {
      estimatedBreakdown = null;
      estimatingBreakdown = false;
      return;
    }

    const controller = new AbortController();
    estimatingBreakdown = true;
    void estimateLiveContextUsage(chaId, chatId, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        estimatedBreakdown = result?.breakdown ?? null;
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        estimatedBreakdown = null;
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          estimatingBreakdown = false;
        }
      });

    return () => {
      controller.abort();
    };
  });
</script>

{#if $alertStore.type === "requestdata"}
        {#if aiLawApplies()}
          <div>
            {m.generatedByAIDisclaimer()}
          </div>
        {/if}
        <div class="flex flex-wrap gap-2">
          <Button
            selected={generationInfoMenuIndex === 0}
            size="sm"
            onclick={() => {
              generationInfoMenuIndex = 0;
            }}
          >
            {m.tokens()}
          </Button>
          <Button
            selected={generationInfoMenuIndex === 1}
            size="sm"
            onclick={() => {
              generationInfoMenuIndex = 1;
            }}
          >
            {m.metaData()}
          </Button>
          <Button
            selected={generationInfoMenuIndex === 2}
            size="sm"
            onclick={() => {
              generationInfoMenuIndex = 2;
            }}
          >
            {m.log()}
          </Button>
          <Button
            selected={generationInfoMenuIndex === 3}
            size="sm"
            onclick={() => {
              generationInfoMenuIndex = 3;
            }}
          >
            {m.prompt()}
          </Button>
          <button
            class="ml-auto"
            onclick={() => {
              alertStore.set({
                type: "none",
                msg: "",
              });
            }}
          >
            ✖
          </button>
        </div>
        {#if $alertGenerationInfoStore}
          {@const genStore = $alertGenerationInfoStore}
          {@const genMsg = activeMessages.at(genStore.idx)}
          {@const inputTokens = genStore.genInfo.inputTokens ?? 0}
          {@const outputTokens = genStore.genInfo.outputTokens ?? 0}
          {@const maxContext = genStore.genInfo.maxContext || 1}
          {#if generationInfoMenuIndex === 0}
            <div class="mt-4 w-full">
              <ContextUsageBar
                breakdown={genStore.genInfo.contextBreakdown ?? estimatedBreakdown}
                {maxContext}
                fallbackInputTokens={inputTokens}
                {outputTokens}
                loading={estimatingBreakdown}
              />
            </div>
            <span class="text-textcolor2 text-sm mt-3 block">
              {m.tokenWarning()}
            </span>
          {/if}
          {#if generationInfoMenuIndex === 1}
            <div class="grid grid-cols-2 gap-y-2 gap-x-4 mt-4">
              <span class="text-blue-500">Index</span>
              <span class="text-blue-500 justify-self-end">{genStore.idx}</span>
              <span class="text-amber-500">Model</span>
              <span class="text-amber-500 justify-self-end">
                {genStore.genInfo.model
                  ? getModelInfo(genStore.genInfo.model, {
                      customModels: customModelsQuery.data?.customModels,
                    }).fullName || genStore.genInfo.model
                  : ""}
              </span>
              <span class="text-green-500">ID</span>
              <span class="text-green-500 justify-self-end">
                {genMsg?.chatId ?? "None"}
              </span>
              <span class="text-red-500">GenID</span>
              <span class="text-red-500 justify-self-end">
                {genStore.genInfo.generationId}
              </span>
              <span class="text-cyan-500">Saying</span>
              <span class="text-cyan-500 justify-self-end">
                {genMsg?.saying}
              </span>
              <span class="text-purple-500">Size</span>
              <span class="text-purple-500 justify-self-end">
                {JSON.stringify(genMsg ?? {}).length} Bytes
              </span>
              <span class="text-yellow-500">Time</span>
              <span class="text-yellow-500 justify-self-end">
                {new Date(genMsg?.time ?? 0).toLocaleString()}
              </span>
              {#if genStore.genInfo.stageTiming}
                {@const stage1 = parseFloat(
                  ((genStore.genInfo.stageTiming.stage1 ?? 0) / 1000).toFixed(
                    1,
                  ),
                )}
                {@const stage2 = parseFloat(
                  ((genStore.genInfo.stageTiming.stage2 ?? 0) / 1000).toFixed(
                    1,
                  ),
                )}
                {@const stage3 = parseFloat(
                  ((genStore.genInfo.stageTiming.stage3 ?? 0) / 1000).toFixed(
                    1,
                  ),
                )}
                {@const stage4 = parseFloat(
                  ((genStore.genInfo.stageTiming.stage4 ?? 0) / 1000).toFixed(
                    1,
                  ),
                )}
                {@const totalRounded = (
                  stage1 +
                  stage2 +
                  stage3 +
                  stage4
                ).toFixed(1)}
                <span class="text-gray-400">Timing</span>
                <span class="text-gray-400 justify-self-end">
                  <span style="color: #60a5fa;">{stage1}</span> +
                  <span style="color: #db2777;">{stage2}</span> +
                  <span style="color: #34d399;">{stage3}</span> +
                  <span style="color: #8b5cf6;">{stage4}</span> =
                  <span class="text-white font-bold">{totalRounded}s</span>
                </span>
              {/if}

              <span class="text-green-500">Tokens</span>
              {#await tokenize(genMsg?.data ?? "")}
                <span class="text-green-500 justify-self-end">Loading</span>
              {:then tokens}
                <span class="text-green-500 justify-self-end">{tokens}</span>
              {/await}
            </div>
          {/if}
          {#if generationInfoMenuIndex === 2}
            {#await getFetchData($alertStore.msg) then data}
              {#if !data}
                <span class="text-gray-300 text-lg mt-2">
                  {m.errors_requestLogRemoved()}
                </span>
                <span class="text-gray-500">
                  {m.errors_requestLogRemovedDesc()}
                </span>
              {:else}
                <h1 class="text-2xl font-bold my-4">URL</h1>
                <code
                  class="text-gray-300 border border-darkborderc p-2 rounded-md whitespace-pre-wrap"
                >
                  {data.url}
                </code>
                <h1 class="text-2xl font-bold my-4">Request Body</h1>
                <code
                  class="text-gray-300 border border-darkborderc p-2 rounded-md whitespace-pre-wrap"
                >
                  {beautifyJSON(data.body)}
                </code>
                <h1 class="text-2xl font-bold my-4">Response</h1>
                <code
                  class="text-gray-300 border border-darkborderc p-2 rounded-md whitespace-pre-wrap"
                >
                  {beautifyJSON(data.response)}
                </code>
              {/if}
            {/await}
          {/if}
          {#if generationInfoMenuIndex === 3}
            {@const promptInfo = genMsg?.promptInfo}
            {#if !promptInfo || Object.keys(promptInfo).length === 0}
              <div class="text-gray-300 text-lg mt-2">
                {m.promptInfoEmptyMessage()}
              </div>
            {:else}
              <div class="grid grid-cols-2 gap-y-2 gap-x-4 mt-4">
                <span class="text-blue-500">Preset Name</span>
                <span class="text-blue-500 justify-self-end">
                  {promptInfo.promptName}
                </span>
                <span class="text-purple-500">Toggles</span>
                <div
                  class="col-span-2 max-h-32 overflow-y-auto border border-stone-500 rounded-sm p-2 bg-gray-900"
                >
                  {#if !promptInfo.promptToggles || promptInfo.promptToggles.length === 0}
                    <div class="text-gray-500 italic text-center py-4">
                      {m.promptInfoEmptyToggle()}
                    </div>
                  {:else}
                    <div class="grid grid-cols-2 gap-y-2 gap-x-4">
                      {#each promptInfo.promptToggles as toggle (toggle.key)}
                        <span class="text-gray-200 truncate">{toggle.key}</span>
                        <span class="text-gray-200 justify-self-end truncate">
                          {toggle.value}
                        </span>
                      {/each}
                    </div>
                  {/if}
                </div>
                <span class="text-red-500">Prompt Text</span>
                <div
                  class="col-span-2 max-h-80 overflow-y-auto border border-stone-500 rounded-sm p-4 bg-gray-900"
                >
                  {#if !promptInfo.promptText}
                    <div class="text-gray-500 italic text-center py-4">
                      {m.promptInfoEmptyText()}
                    </div>
                  {:else}
                    {#each promptInfo.promptText as block, blockIndex (blockIndex)}
                      <div class="mb-2">
                        <div class="font-bold text-gray-600">{block.role}</div>
                        <pre
                          class="whitespace-pre-wrap text-sm bg-stone-900 p-2 rounded-sm border border-stone-500">{block.content}</pre>
                      </div>
                    {/each}
                  {/if}
                </div>
              </div>
            {/if}
          {/if}
        {/if}
      {:else}
        <div class="flex flex-wrap gap-2 mb-4 max-w-full w-124">
          <Button
            selected={generationInfoMenuIndex === 0}
            size="sm"
            onclick={() => {
              generationInfoMenuIndex = 0;
            }}
          >
            Chunks
          </Button>
          <Button
            selected={generationInfoMenuIndex === 1}
            size="sm"
            onclick={() => {
              generationInfoMenuIndex = 1;
            }}
          >
            Summarized
          </Button>
          <button
            class="ml-auto"
            onclick={() => {
              alertStore.set({
                type: "none",
                msg: "",
              });
            }}
          >
            ✖
          </button>
        </div>
        {#if generationInfoMenuIndex === 0}
          <div class="flex flex-col gap-2 w-full">
            {#each activeChatData?.hypaV2Data?.chunks ?? [] as chunk, chunkIndex (chunkIndex)}
              <TextAreaInput bind:value={chunk.text} />
            {/each}

            <!-- Adding non-bound chunk is not okay, change the user flow to edit existing ones. -->
          </div>
        {:else}
          {#each activeChatData?.hypaV2Data?.mainChunks ?? [] as chunk, i (i)}
            <!-- Summarized should be mainChunks, afaik. Be aware of that chunks are created with mainChunks, however this editing would not change related chunks. -->
            <div class="flex flex-col p-2 rounded-md border-darkborderc border">
              {#if i === 0}
                <span class="text-green-500">Active</span>
              {:else}
                <span>Inactive</span>
              {/if}
              <TextAreaInput bind:value={chunk.text} />
            </div>
          {/each}
        {/if}
{/if}
