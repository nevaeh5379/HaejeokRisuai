<script lang="ts">
  import { onDestroy } from "svelte";
  import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
  import { storageVersion } from "src/ts/storage/sql/storageEvents.svelte";
  import {
    estimateLiveContextUsage,
    type LiveContextUsageResult,
  } from "src/ts/process/chat/contextUsage";
  import ContextUsageBar from "../UI/ContextUsageBar.svelte";

  let usage = $state<LiveContextUsageResult | null>(null);
  let loading = $state(false);
  let refreshNonce = $state(0);

  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let activeController: AbortController | null = null;

  function cancelPending() {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
  }

  $effect(() => {
    const chaId = activeSelection.chaId;
    const chatId = activeSelection.chatId;
    // Subscribe to relevant SQL storage domain revisions so context usage updates automatically.
    void storageVersion.chat;
    void storageVersion.message;
    void storageVersion.character;
    void storageVersion.preset;
    void storageVersion.persona;
    void storageVersion.lorebook;
    void storageVersion.setting;
    void refreshNonce;

    cancelPending();

    if (!chaId || !chatId || chaId === "§playground") {
      usage = null;
      loading = false;
      return;
    }

    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      const controller = new AbortController();
      activeController = controller;
      loading = true;

      void (async () => {
        try {
          const result = await estimateLiveContextUsage(
            chaId,
            chatId,
            controller.signal,
          );
          if (controller.signal.aborted) return;
          usage = result;
        } catch (error) {
          if (controller.signal.aborted) return;
          console.error(
            "[SideChatContextUsage] Failed to estimate context usage:",
            error,
          );
        } finally {
          if (activeController === controller) {
            activeController = null;
            loading = false;
          }
        }
      })();
    }, 350);

    return () => {
      cancelPending();
    };
  });

  onDestroy(() => {
    cancelPending();
  });

  function handleRefresh() {
    refreshNonce += 1;
  }
</script>

{#if usage}
  <div
    class="rounded-lg border border-darkborderc/50 bg-darkbg/40 px-2.5 py-2 shrink-0"
  >
    <ContextUsageBar
      breakdown={usage.breakdown}
      maxContext={usage.maxContext}
      reservedOutputTokens={usage.reservedOutputTokens}
      compact
      {loading}
      onRefresh={handleRefresh}
    />
  </div>
{/if}
