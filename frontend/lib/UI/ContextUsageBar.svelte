<script lang="ts">
  import { GaugeIcon, RefreshCwIcon } from "@lucide/svelte";
  import type { ContextTokenBreakdown } from "@risuai/protocol/domain/database.ts";
  import * as m from "src/paraglide/messages";
  import {
    buildContextUsageSegments,
    formatCompactTokenCount,
    getContextBreakdownTotal,
    type ContextCategoryKey,
  } from "src/ts/process/chat/contextUsage";

  interface Props {
    breakdown?: ContextTokenBreakdown | null;
    maxContext: number;
    fallbackInputTokens?: number;
    outputTokens?: number;
    compact?: boolean;
    loading?: boolean;
    onRefresh?: () => void;
  }

  let {
    breakdown = null,
    maxContext,
    fallbackInputTokens = 0,
    outputTokens,
    compact = false,
    loading = false,
    onRefresh,
  }: Props = $props();

  const getCategoryLabel = (key: ContextCategoryKey): string => {
    switch (key) {
      case "prompt":
        return m.contextUsagePrompt();
      case "persona":
        return m.contextUsagePersona();
      case "description":
        return m.contextUsageDescription();
      case "lorebook":
        return m.contextUsageLorebook();
      case "memory":
        return m.contextUsageMemory();
      case "chat":
        return m.contextUsageChat();
    }
  };

  let safeMaxContext = $derived(Math.max(1, Math.round(maxContext || 0)));
  let segments = $derived(
    breakdown ? buildContextUsageSegments(breakdown, safeMaxContext) : [],
  );
  let usedTokens = $derived(
    breakdown
      ? getContextBreakdownTotal(breakdown)
      : Math.max(0, Math.round(fallbackInputTokens || 0)),
  );
  let safeOutputTokens = $derived(
    outputTokens !== undefined && outputTokens > 0
      ? Math.round(outputTokens)
      : 0,
  );
  let remainingTokens = $derived(Math.max(0, safeMaxContext - usedTokens));
  let isOverLimit = $derived(usedTokens > safeMaxContext);

  let legacyInputPct = $derived(
    Math.min(
      100,
      (usedTokens / Math.max(safeMaxContext, usedTokens + safeOutputTokens, 1)) *
        100,
    ),
  );
  let legacyOutputPct = $derived(
    Math.min(
      100 - legacyInputPct,
      (safeOutputTokens /
        Math.max(safeMaxContext, usedTokens + safeOutputTokens, 1)) *
        100,
    ),
  );
</script>

<div class="flex flex-col {compact ? 'gap-2' : 'gap-3'} w-full">
  <!-- Header -->
  <div class="flex items-center justify-between gap-2">
    <div class="flex items-center gap-1.5 min-w-0">
      <GaugeIcon
        size={compact ? 15 : 18}
        class="shrink-0 text-textcolor"
      />
      <span
        class="font-semibold text-textcolor truncate {compact
          ? 'text-xs'
          : 'text-sm'}"
      >
        {m.contextUsageTitle()}
      </span>
      {#if onRefresh}
        <button
          type="button"
          class="text-textcolor2 hover:text-textcolor transition-colors p-0.5 rounded cursor-pointer"
          title={m.contextUsageRefresh()}
          aria-label={m.contextUsageRefresh()}
          onclick={onRefresh}
        >
          <RefreshCwIcon
            size={compact ? 11 : 13}
            class={loading ? "animate-spin" : ""}
          />
        </button>
      {/if}
    </div>
    <span
      class="shrink-0 tabular-nums {compact ? 'text-[11px]' : 'text-sm'} text-textcolor2"
    >
      <span class={isOverLimit ? "text-draculared font-semibold" : ""}>
        {usedTokens.toLocaleString()}
      </span>/{safeMaxContext.toLocaleString()}
    </span>
  </div>

  <!-- Stacked progress bar -->
  <div
    class="w-full flex overflow-hidden border border-borderc/60 bg-darkbg/80 {compact
      ? 'h-4 rounded-md'
      : 'h-6 rounded-lg'}"
    role="img"
    aria-label={`${m.contextUsageTitle()} ${usedTokens.toLocaleString()}/${safeMaxContext.toLocaleString()}`}
  >
    {#if breakdown}
      {#each segments as seg (seg.key)}
        {#if seg.percent > 0}
          <div
            class="h-full transition-[width] duration-300"
            style:width={`${seg.percent}%`}
            style:background-color={seg.color}
            title={`${getCategoryLabel(seg.key)}: ${seg.tokens.toLocaleString()} (${((seg.tokens / safeMaxContext) * 100).toFixed(1)}%)`}
          ></div>
        {/if}
      {/each}
    {:else}
      {#if legacyInputPct > 0}
        <div
          class="h-full transition-[width] duration-300"
          style:width={`${legacyInputPct}%`}
          style:background-color="#7c8cff"
          title={`${m.inputTokens()}: ${usedTokens.toLocaleString()}`}
        ></div>
      {/if}
      {#if legacyOutputPct > 0}
        <div
          class="h-full transition-[width] duration-300"
          style:width={`${legacyOutputPct}%`}
          style:background-color="#4ce07a"
          title={`${m.outputTokens()}: ${safeOutputTokens.toLocaleString()}`}
        ></div>
      {/if}
    {/if}
  </div>

  <!-- Legend -->
  <div
    class="flex flex-col {compact ? 'gap-1 text-[11px]' : 'gap-1.5 text-xs'}"
  >
    {#if breakdown}
      <div
        class="flex flex-wrap items-center {compact
          ? 'gap-x-2.5 gap-y-1'
          : 'gap-x-3.5 gap-y-1.5'}"
      >
        {#each segments as seg (seg.key)}
          <span class="inline-flex items-center gap-1.5">
            <span
              class="rounded-full shrink-0 {compact
                ? 'w-2 h-2'
                : 'w-2.5 h-2.5'}"
              style:background-color={seg.color}
            ></span>
            <span class="text-textcolor2">{getCategoryLabel(seg.key)}</span>
            <span class="text-textcolor font-medium tabular-nums">
              {seg.tokens.toLocaleString()}
            </span>
          </span>
        {/each}
      </div>
      <div
        class="flex flex-wrap items-center {compact
          ? 'gap-x-2.5 gap-y-1'
          : 'gap-x-3.5 gap-y-1.5'}"
      >
        <span class="inline-flex items-center gap-1.5">
          <span
            class="rounded-full border border-textcolor2/60 shrink-0 {compact
              ? 'w-2 h-2'
              : 'w-2.5 h-2.5'}"
          ></span>
          <span class="text-textcolor2">{m.contextUsageRemaining()}</span>
          <span class="text-textcolor font-medium tabular-nums">
            {formatCompactTokenCount(remainingTokens)}
          </span>
        </span>
        {#if safeOutputTokens > 0}
          <span class="inline-flex items-center gap-1.5">
            <span
              class="rounded-full border border-emerald-400/70 shrink-0 {compact
                ? 'w-2 h-2'
                : 'w-2.5 h-2.5'}"
            ></span>
            <span class="text-textcolor2">{m.outputTokens()}</span>
            <span class="text-textcolor font-medium tabular-nums">
              {safeOutputTokens.toLocaleString()}
            </span>
          </span>
        {/if}
      </div>
    {:else}
      <div
        class="flex flex-wrap items-center {compact
          ? 'gap-x-2.5 gap-y-1'
          : 'gap-x-3.5 gap-y-1.5'}"
      >
        <span class="inline-flex items-center gap-1.5">
          <span
            class="rounded-full shrink-0 {compact ? 'w-2 h-2' : 'w-2.5 h-2.5'}"
            style:background-color="#7c8cff"
          ></span>
          <span class="text-textcolor2">{m.inputTokens()}</span>
          <span class="text-textcolor font-medium tabular-nums">
            {usedTokens.toLocaleString()}
          </span>
        </span>
        {#if safeOutputTokens > 0}
          <span class="inline-flex items-center gap-1.5">
            <span
              class="rounded-full shrink-0 {compact ? 'w-2 h-2' : 'w-2.5 h-2.5'}"
              style:background-color="#4ce07a"
            ></span>
            <span class="text-textcolor2">{m.outputTokens()}</span>
            <span class="text-textcolor font-medium tabular-nums">
              {safeOutputTokens.toLocaleString()}
            </span>
          </span>
        {/if}
        <span class="inline-flex items-center gap-1.5">
          <span
            class="rounded-full border border-textcolor2/60 shrink-0 {compact
              ? 'w-2 h-2'
              : 'w-2.5 h-2.5'}"
          ></span>
          <span class="text-textcolor2">{m.contextUsageRemaining()}</span>
          <span class="text-textcolor font-medium tabular-nums">
            {formatCompactTokenCount(
              Math.max(0, safeMaxContext - usedTokens - safeOutputTokens),
            )}
          </span>
        </span>
      </div>
    {/if}
  </div>
</div>
