<script lang="ts">
  import { GaugeIcon, RefreshCwIcon } from "@lucide/svelte";
  import type { ContextTokenBreakdown } from "@risuai/protocol/domain/database.ts";
  import { getLocale } from "src/lang";
  import {
    buildContextUsageSegments,
    formatCompactTokenCount,
    getContextBreakdownTotal,
    type ContextCategoryKey,
  } from "src/ts/process/chat/contextUsage";

  interface ContextUsageLabels {
    title: string;
    prompt: string;
    persona: string;
    description: string;
    lorebook: string;
    memory: string;
    chat: string;
    remaining: string;
    refresh: string;
    inputTokens: string;
    outputTokens: string;
  }

  const LABELS: Record<string, ContextUsageLabels> = {
    en: {
      title: "Context Usage",
      prompt: "Prompt",
      persona: "Persona",
      description: "Character Desc",
      lorebook: "Lorebook",
      memory: "Long-term Memory",
      chat: "Chat",
      remaining: "Remaining",
      refresh: "Refresh context usage",
      inputTokens: "Input Tokens",
      outputTokens: "Output Tokens",
    },
    ko: {
      title: "컨텍스트 사용량",
      prompt: "프롬프트",
      persona: "페르소나",
      description: "캐릭터 설명",
      lorebook: "로어북",
      memory: "장기 기억",
      chat: "챗",
      remaining: "남은 용량",
      refresh: "컨텍스트 사용량 새로고침",
      inputTokens: "입력 토큰",
      outputTokens: "출력 토큰",
    },
    de: {
      title: "Kontextnutzung",
      prompt: "Prompt",
      persona: "Persona",
      description: "Charakterbeschreibung",
      lorebook: "Lorebook",
      memory: "Langzeitgedächtnis",
      chat: "Chat",
      remaining: "Verbleibend",
      refresh: "Kontextnutzung aktualisieren",
      inputTokens: "Input Tokens",
      outputTokens: "Output Tokens",
    },
    es: {
      title: "Uso de contexto",
      prompt: "Prompt",
      persona: "Persona",
      description: "Descripción",
      lorebook: "Lorebook",
      memory: "Memoria a largo plazo",
      chat: "Chat",
      remaining: "Restante",
      refresh: "Actualizar uso de contexto",
      inputTokens: "Input Tokens",
      outputTokens: "Output Tokens",
    },
    vi: {
      title: "Mức dùng ngữ cảnh",
      prompt: "Prompt",
      persona: "Persona",
      description: "Mô tả nhân vật",
      lorebook: "Lorebook",
      memory: "Ký ức dài hạn",
      chat: "Trò chuyện",
      remaining: "Còn lại",
      refresh: "Làm mới mức dùng ngữ cảnh",
      inputTokens: "Input Tokens",
      outputTokens: "Output Tokens",
    },
    "zh-Hans": {
      title: "上下文使用量",
      prompt: "提示词",
      persona: "人设",
      description: "角色描述",
      lorebook: "世界书",
      memory: "长期记忆",
      chat: "聊天",
      remaining: "剩余容量",
      refresh: "刷新上下文使用量",
      inputTokens: "输入令牌",
      outputTokens: "输出令牌",
    },
    "zh-Hant": {
      title: "上下文使用量",
      prompt: "提示詞",
      persona: "人設",
      description: "角色描述",
      lorebook: "世界書",
      memory: "長期記憶",
      chat: "聊天",
      remaining: "剩餘容量",
      refresh: "重新整理上下文使用量",
      inputTokens: "輸入權杖",
      outputTokens: "輸出權杖",
    },
  };

  let labels = $derived(LABELS[getLocale()] ?? LABELS.en);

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
        return labels.prompt;
      case "persona":
        return labels.persona;
      case "description":
        return labels.description;
      case "lorebook":
        return labels.lorebook;
      case "memory":
        return labels.memory;
      case "chat":
        return labels.chat;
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
        {labels.title}
      </span>
      {#if onRefresh}
        <button
          type="button"
          class="text-textcolor2 hover:text-textcolor transition-colors p-0.5 rounded cursor-pointer"
          title={labels.refresh}
          aria-label={labels.refresh}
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
    aria-label={`${labels.title} ${usedTokens.toLocaleString()}/${safeMaxContext.toLocaleString()}`}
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
          title={`${labels.inputTokens}: ${usedTokens.toLocaleString()}`}
        ></div>
      {/if}
      {#if legacyOutputPct > 0}
        <div
          class="h-full transition-[width] duration-300"
          style:width={`${legacyOutputPct}%`}
          style:background-color="#4ce07a"
          title={`${labels.outputTokens}: ${safeOutputTokens.toLocaleString()}`}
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
          <span class="text-textcolor2">{labels.remaining}</span>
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
            <span class="text-textcolor2">{labels.outputTokens}</span>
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
          <span class="text-textcolor2">{labels.inputTokens}</span>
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
            <span class="text-textcolor2">{labels.outputTokens}</span>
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
          <span class="text-textcolor2">{labels.remaining}</span>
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
