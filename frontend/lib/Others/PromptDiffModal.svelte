<script lang="ts">
  import { XIcon } from "@lucide/svelte";
  import type { PromptDiffPrefs } from "@risuai/protocol/domain/database.ts";
  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
  import { getPromptCards, renderRaw } from "./PromptDiffModalCards";
  import {
    handlePromptDiffCheckboxChange,
    handlePromptDiffRangeInput,
  } from "./PromptDiffModalEvents";
  import { computeCardViewDiff, computeDiffFlat } from "./PromptDiffModalDiff";
  import {
    cardStatusClass,
    cardStatusLabel,
    isHeaderLine,
    isNameLine,
    lineAddClass,
    lineClassOf,
    lineModifyClass,
    lineRemoveClass,
    lineTextOf,
    modifyRightRole,
    modifyRightText,
    modifySideText,
    nameHeaderTagClass,
    nonModifyLineRole,
    nonModifyTextClass,
    pillActive,
    pillBase,
    pillInactive,
    splitEmptyLineClass,
    splitTokenPack,
    tagText,
    tokenClassOf,
    tokenPackIntraline,
    tokenPackLineAdd,
    tokenPackLineRemove,
  } from "./PromptDiffModalStyles";
  import type {
    CardBodyDiff,
    CardDiffResult,
    DiffCounts,
    DiffPart,
    DiffResult,
    DiffSegment,
    DiffStyle,
    ExpandedRange,
    FormatStyle,
    ModifyPart,
    NonModifyPart,
    PromptCard,
    Side,
    SimpleDiff,
    SplitCell,
    TokenClassPack,
    ViewStyle,
    WordToken,
  } from "./PromptDiffModalTypes";
  import {
    buildLines,
    buildSegments,
    toSplitRows,
  } from "./PromptDiffModalView";

  interface Props {
    firstPresetId: number;
    secondPresetId: number;
    onClose?: () => void;
  }

  let { firstPresetId, secondPresetId, onClose = () => {} }: Props = $props();

  const DEFAULT_PROMPT_DIFF_PREFS: PromptDiffPrefs = {
    diffStyle: 'intraline',
    formatStyle: 'raw',
    viewStyle: 'unified',
    isGrouped: false,
    showOnlyChanges: false,
    contextRadius: 3,
  };

  const promptDiffPrefsKeys = ["promptDiffPrefs"] as const;
  const prefsQuery = createSqlQuery({
    query: async () => {
      trackSettingKeys(promptDiffPrefsKeys);
      const sql = await getSqlStorage();
      return sql.setting.getMany(promptDiffPrefsKeys);
    },
  });
  const prefsValues = $derived({
    promptDiffPrefs: DEFAULT_PROMPT_DIFF_PREFS,
    ...(prefsQuery.data ?? {}),
  });

  let diffStyle = $state<DiffStyle>(DEFAULT_PROMPT_DIFF_PREFS.diffStyle);
  let formatStyle = $state<FormatStyle>(DEFAULT_PROMPT_DIFF_PREFS.formatStyle);
  let viewStyle = $state<ViewStyle>(DEFAULT_PROMPT_DIFF_PREFS.viewStyle);
  let isFlatText = $state(false);
  let isGrouped = $state(DEFAULT_PROMPT_DIFF_PREFS.isGrouped);
  let showOnlyChanges = $state(DEFAULT_PROMPT_DIFF_PREFS.showOnlyChanges);
  let contextRadius = $state(DEFAULT_PROMPT_DIFF_PREFS.contextRadius); let prefsHydrated = false;

  $effect(() => {
    if (prefsHydrated || prefsQuery.data == null) return;
    prefsHydrated = true;
    const prefs = {
      ...DEFAULT_PROMPT_DIFF_PREFS,
      ...prefsValues.promptDiffPrefs,
    };
    diffStyle = prefs.diffStyle;
    formatStyle = prefs.formatStyle;
    viewStyle = prefs.viewStyle;
    isGrouped = prefs.isGrouped;
    showOnlyChanges = prefs.showOnlyChanges;
    contextRadius = prefs.contextRadius;
  });

  let diffResult = $state<DiffResult | null>(null); let cardDiffResult = $state<CardDiffResult | null>(null);
  let expandedRanges = $state<ExpandedRange[]>([]); const newlineText = "\n";

  async function savePrefsToDB() {
    const sql = await getSqlStorage();
    await sql.setting.set("promptDiffPrefs", {
      ...DEFAULT_PROMPT_DIFF_PREFS,
      diffStyle,
      formatStyle,
      viewStyle,
      isGrouped,
      showOnlyChanges,
      contextRadius,
    });
  }

  async function handleClose() {
    await savePrefsToDB();
    onClose();
  }

  function handleCloseClick() {
    void handleClose();
  }

  function setDiffStyleValue(value: string) {
    if (value === 'line' || value === 'intraline') {
      diffStyle = value;
    }
  }

  function setFormatStyleValue(value: string) {
    if (value === 'raw' || value === 'card') {
      formatStyle = value;
    }
  }

  function setViewStyleValue(value: string) {
    if (value === 'unified' || value === 'split') {
      viewStyle = value;
    }
  }

  const cardlineFlatResult = $derived.by<DiffResult | null>(() => {
    if (!cardDiffResult) return null;
    const parts: DiffPart[] = [];
    for (const cardPart of cardDiffResult.parts) {
      parts.push(...cardPart.bodyLines.parts);
    }
    return {
      parts,
      counts: cardDiffResult.counts,
    };
  });

  const currentFlatResult = $derived.by<DiffResult | null>(() => {
    if (!isFlatText && formatStyle === 'raw') return cardlineFlatResult;
    if (isFlatText) return diffResult;
    return null;
  });

  const visibleCardParts = $derived.by<CardBodyDiff[]>(() => {
    if (!cardDiffResult) return [];
    if (!showOnlyChanges) return cardDiffResult.parts;
    return cardDiffResult.parts.filter((p) => {
      const c = p.bodyLines.counts;
      return c.modifiedCount + c.addedCount + c.removedCount > 0;
    });
  });

  const diffOptions = [
    { value: 'line', label: 'Line' },
    { value: 'intraline', label: 'Intraline' },
  ] as const;

  const formatOptions = [
    { value: 'raw', label: 'Raw' },
    { value: 'card', label: 'Card' },
  ] as const;

  const viewOptions = [
    { value: 'unified', label: 'Unified' },
    { value: 'split', label: 'Split' },
  ] as const;

  const promptCardsQuery = createSqlQuery({
    domains: ["preset"],
    query: async () => {
      const firstIndex = firstPresetId;
      const secondIndex = secondPresetId;
      const sql = await getSqlStorage();
      const total = await sql.preset.count();
      const summaries = total > 0
        ? await sql.preset.list(
          { offset: 0, limit: total },
          "name",
          "image",
          "apiType",
          "aiModel",
        )
        : [];
      const firstId = summaries[firstIndex]?.id;
      const secondId = summaries[secondIndex]?.id;
      const [firstPreset, secondPreset] = await Promise.all([
        firstId ? sql.preset.read(firstId, "promptTemplate") : Promise.resolve(null),
        secondId ? sql.preset.read(secondId, "promptTemplate") : Promise.resolve(null),
      ]);
      return {
        first: getPromptCards(firstPreset?.promptTemplate ?? []),
        second: getPromptCards(secondPreset?.promptTemplate ?? []),
      };
    },
  });
  const firstCards = $derived(promptCardsQuery.data?.first ?? []);
  const secondCards = $derived(promptCardsQuery.data?.second ?? []);

  $effect(() => {
    if (diffStyle !== 'line' && isGrouped) {
      isGrouped = false;
    }
  });

  $effect(() => {
    void diffStyle;
    void isFlatText;
    expandedRanges = [];
    void recomputeDiff(firstCards, secondCards);
  });

  $effect(() => {
    void showOnlyChanges;
    void contextRadius;
    expandedRanges = [];
  });

  let diffRunId = 0;

  async function recomputeDiff(firstCards: PromptCard[], secondCards: PromptCard[]) {
    const runId = ++diffRunId;
    if (isFlatText) {
      const r = await computeDiffFlat(
        renderRaw(firstCards),
        renderRaw(secondCards),
        diffStyle,
      );
      if (runId !== diffRunId) return;
      diffResult = r;
      cardDiffResult = null;
      return;
    }
    const cr = await computeCardViewDiff(firstCards, secondCards, diffStyle);
    if (runId !== diffRunId) return;
    cardDiffResult = cr;
    diffResult = null;
  }

  function expandRange(scope: string, from: number, to: number) {
    if (from > to) return;
    if (expandedRanges.some((r) => r.scope === scope && r.from === from && r.to === to)) return;
    expandedRanges = [...expandedRanges, { scope, from, to }];
  }
</script>

{#snippet pillRadioGroup(label: string, name: string, options: readonly { value: string; label: string }[], value: string, setValue: (v: string) => void, disabled = false)}
  <div class="flex items-center gap-2">
    <span class="text-xs text-textcolor2">{label}</span>
    <div class="flex rounded-md border border-darkborderc overflow-hidden">
      {#each options as opt (opt.value)}
        <label
          class={`${pillBase} ${value === opt.value ? pillActive : pillInactive} ${
                  disabled ? 'opacity-50 cursor-not-allowed pointer-events-none' : ''
          }`}
        >
          <input
            class="hidden"
            type="radio"
            {name}
            value={opt.value}
            {disabled}
            checked={value === opt.value}
            onchange={() => {
                if (disabled) return
                setValue(opt.value)}
            }
          />
          {opt.label}
        </label>
      {/each}
    </div>
  </div>
{/snippet}

{#snippet checkboxToggle(label: string, checked: boolean, setChecked: (v: boolean) => void, disabled = false, dimWhenDisabled = false)}
  <div class="flex items-center gap-2">
    <label
      class={`flex items-center gap-1 text-xs cursor-pointer select-none ${
        disabled && dimWhenDisabled ? 'text-textcolor2/50' : 'text-textcolor2'
      }`}
    >
      <input
        type="checkbox"
        class="accent-green-500"
        {disabled}
        checked={checked}
        onchange={(e: Event) => handlePromptDiffCheckboxChange(e, setChecked)}
      />
      {label}
    </label>
  </div>
{/snippet}

{#snippet rangeControl(label: string, value: number, setValue: (v: number) => void, min = 0, max = 5, disabled = false)}
  <div class="flex items-center gap-2">
    <span class={`text-xs ${disabled ? 'text-textcolor2/50' : 'text-textcolor2'}`}>
      {label}
    </span>
    <input
      type="range"
      min={min}
      max={max}
      step="1"
      value={value}
      class="w-24 accent-green-500 disabled:opacity-40"
      {disabled}
      oninput={(e: Event) => handlePromptDiffRangeInput(e, disabled, setValue)}
    />
    <span
      class={`text-[11px] w-4 text-right ${
        disabled ? 'text-textcolor2/40' : 'text-textcolor2/80'
      }`}
    >
      {value}
    </span>
  </div>
{/snippet}

{#snippet renderCounts(counts: DiffCounts)}
  <div class="flex flex-wrap gap-3 text-xs text-textcolor2 mb-3">
    <span class="inline-flex items-center gap-2">
      <span class="inline-block w-1 h-4 rounded-sm bg-blue-500"></span>
      {counts.modifiedCount}
    </span>
    <span class="inline-flex items-center gap-2">
      <span class="inline-block w-1 h-4 rounded-sm bg-green-500"></span>
      {counts.addedCount}
    </span>
    <span class="inline-flex items-center gap-2">
      <span class="inline-block w-1 h-4 rounded-sm bg-red-500"></span>
      {counts.removedCount}
    </span>
  </div>
{/snippet}

{#snippet renderSimpleLine(part: NonModifyPart)}
  {@const role = nonModifyLineRole(part)}
  <div
    class={lineClassOf(part)}
    class:mt-5={isNameLine(part)}
    class:mb-5={isHeaderLine(part)}
  >
    {#if role === 'body' && lineTextOf(part) === ''}
      <br />
    {:else}
      {lineTextOf(part)}{#if role === 'name' || role === 'header'}
        <span class={nameHeaderTagClass}>
          {role === 'name' ? 'NAME' : 'TYPE'}
        </span>
      {/if}
    {/if}
  </div>
{/snippet}

{#snippet renderTokens(tokens: WordToken[], skip: SimpleDiff | null, pack: TokenClassPack)}
  {#each tokens as tok, j (j)}
    {#if skip === null || tok.t !== skip}
      <span class={tokenClassOf(tok.t, pack)}>
        {tok.v}
      </span>
    {/if}
  {/each}
{/snippet}

{#snippet renderModify(part: ModifyPart, idx: number)}
  {@const tag = tagText(part)}
  {#if diffStyle === 'line'}
    <!-- line diff -->
    <div
      class={`whitespace-pre-wrap ${lineRemoveClass}`}
      class:mt-5={modifyRightRole(part) === 'name' && idx > 0}
    >
      {@render renderTokens(part.tokens, 'add', tokenPackLineRemove)}{#if tag}<span class={nameHeaderTagClass}>{tag}</span>{/if}
    </div>

    <div
      class={`whitespace-pre-wrap ${lineAddClass}`}
      class:mb-5={modifyRightRole(part) === 'header'}
    >
      {#if modifyRightText(part) === ''}
        <span class="text-textcolor2/60 italic">[empty line]</span>
      {:else}
        {@render renderTokens(part.tokens, 'remove', tokenPackLineAdd)}{#if tag}<span class={nameHeaderTagClass}>{tag}</span>{/if}
      {/if}
    </div>

  {:else} <!-- intraline diff -->
    <div
      class={`whitespace-pre-wrap ${lineModifyClass}`}
      class:mt-5={modifyRightRole(part) === 'name' && idx > 0}
      class:mb-5={modifyRightRole(part) === 'header'}
    >
      {@render renderTokens(part.tokens, null, tokenPackIntraline)}{#if tag}<span class={nameHeaderTagClass}>{tag}</span>{/if}
    </div>
  {/if}
{/snippet}

{#snippet renderModifyGroup(parts: ModifyPart[])}
  {#if diffStyle === 'line'}
    <!-- grouped + line diff -->
    <div class={`whitespace-pre-wrap ${lineRemoveClass}`}>
    {#each parts as part, i (i)}
      {@render renderTokens(part.tokens, 'add', tokenPackLineRemove)}{#if tagText(part)}<span class={nameHeaderTagClass}>{tagText(part)}</span>{/if}

      {#if i < parts.length - 1}
        {newlineText}
      {/if}
    {/each}
    </div>

    <div class={`whitespace-pre-wrap ${lineAddClass}`}>
    {#each parts as part, i (i)}
      {#if modifyRightText(part) === ''}
        <span class="text-textcolor2/60 italic">[empty line]</span>
      {:else}
        {@render renderTokens(part.tokens, 'remove', tokenPackLineAdd)}{#if tagText(part)}<span class={nameHeaderTagClass}>{tagText(part)}</span>{/if}
      {/if}

      {#if i < parts.length - 1}
        {newlineText}
      {/if}
    {/each}
    </div>
  {/if}
{/snippet}

{#snippet renderCardMeta(part: DiffPart | null | undefined, type: string, side: Side | null)}
  <div class="flex flex-col gap-1">
    <span class="text-[10px] uppercase tracking-wide text-textcolor2">{type}</span>

    {#if part && part.src === 'linebyline'}
      {#if part.k === 'modify'}
        {#if diffStyle === 'line'}
          <!-- line diff -->
          {#if side === null}
            <!-- unified -->
            <div class="whitespace-pre-wrap text-red-400">
              {@render renderTokens(part.tokens, 'add', tokenPackLineRemove)}
            </div>
            <div class="whitespace-pre-wrap text-green-400">
              {@render renderTokens(part.tokens, 'remove', tokenPackLineAdd)}
            </div>
          {:else} <!-- split -->
            <div class={`whitespace-pre-wrap ${side === 'left' ? 'text-red-400' : 'text-green-400'}`}>
              {@render renderTokens(
                part.tokens,
                side === 'left' ? 'add' : 'remove',
                side === 'left' ? tokenPackLineRemove : tokenPackLineAdd
              )}
            </div>
          {/if}

        {:else}
          <!-- intraline diff -->
          {#if side === null}
            <!-- unified intraline -->
            <div class="whitespace-pre-wrap">
              {@render renderTokens(part.tokens, null, tokenPackIntraline)}
            </div>
          {:else}
            <!-- split intraline: -->
            <div class={`whitespace-pre-wrap ${side === 'left' ? 'text-red-300' : 'text-green-300'}`}>
              {@render renderTokens(
                part.tokens,
                side === 'left' ? 'add' : 'remove',
                tokenPackIntraline
              )}
            </div>
          {/if}
        {/if}

      {:else}
        <!-- same/add/remove -->
        <div class={`whitespace-pre-wrap ${nonModifyTextClass(part.k)}`}>
          {part.line.text}
        </div>
      {/if}
    {:else}
      <div class="text-xs text-textcolor2 italic">No {type}</div>
    {/if}
  </div>
{/snippet}

{#snippet renderDivider(d: Extract<DiffSegment, { kind: 'divider' }>, scope: string)}
  <div class="my-3 flex items-center gap-3 text-xs text-textcolor2/70">
    <div class="h-px flex-1 bg-white/10"></div>
    <button
      type="button"
      class={`px-2 py-0.5 rounded-sm border border-darkborderc bg-darkbg shadow-md
        ${d.omitted > 0 ? 'hover:border-white/40 hover:text-textcolor hover:shadow-lg cursor-pointer' : 'text-textcolor2/50 cursor-default'}`}
      disabled={d.omitted === 0}
      onclick={() => expandRange(scope, d.from, d.to)}
      title={d.omitted > 0 ? 'Click to expand hidden lines' : ''}
    >
      {#if d.pos === 'start'}
        {#if d.omitted > 0}
          … {d.omitted} lines above not shown (click to expand) …
        {:else}
          BOF
        {/if}

      {:else if d.pos === 'between'}
        … {d.omitted} lines skipped (click to expand) …

      {:else} <!-- end -->
        {#if d.omitted > 0}
          … {d.omitted} lines below not shown (click to expand) …
        {:else}
          EOF
        {/if}
      {/if}
    </button>

    <div class="h-px flex-1 bg-white/10"></div>
  </div>
{/snippet}

{#snippet renderSplitCell(cell: SplitCell, idx: number)}
  {@const role = cell.role}
    {#if cell.kind === 'empty'}
      <div
        class={splitEmptyLineClass}
        class:mt-5={role === 'name' && idx > 0}
        class:mb-5={role === 'header'}
      >
        &nbsp;
      </div>

  {:else}
    {@const part = cell.part}
    {@const side = cell.side}
    {@const isLeft = side === 'left'}

    {#if part.k !== 'modify'}
      {@render renderSimpleLine(part)}

    {:else}
      {@const tag = tagText(part)}
      {@const sideText = modifySideText(part, isLeft)}

      <div
        class={`whitespace-pre-wrap ${isLeft ? lineRemoveClass : lineAddClass}`}
        class:mt-5={role === 'name' && idx > 0}
        class:mb-5={role === 'header'}
      >
        {#if sideText === ''}
          <span class="text-textcolor2/60 italic">[empty line]</span>
        {:else}
          {@render renderTokens(part.tokens, isLeft ? 'add' : 'remove', splitTokenPack(isLeft, diffStyle))}
        {/if}

        {#if tag}
          <span class={nameHeaderTagClass}>{tag}</span>
        {/if}
      </div>
    {/if}
  {/if}
{/snippet}

{#snippet renderCardStatus(cardPart: CardBodyDiff)}
  {@const c = cardPart.bodyLines.counts}
  {@const cardChangeCount = c.modifiedCount + c.addedCount + c.removedCount}
  {@const statusLabel = cardStatusLabel(cardPart.k)}
  {@const statusClass = cardStatusClass(cardPart.k)}

  <div class="flex flex-col items-end gap-1 shrink-0">
    <span class={`text-[11px] px-2 py-0.5 rounded-full border ${statusClass}`}>
      {statusLabel}
    </span>
    <span class="text-[11px] text-textcolor2">
      {cardChangeCount} change{cardChangeCount === 1 ? '' : 's'}
    </span>
    <span class="text-[11px] text-textcolor2">
      ~{c.modifiedCount} / +{c.addedCount} / -{c.removedCount}
    </span>
  </div>
{/snippet}


<div class="absolute inset-0 z-[930] bg-black bg-black/60 flex justify-center items-center p-4">
  <div class="bg-darkbg rounded-md w-full max-w-4xl max-h-full overflow-hidden flex flex-col">
    
    <div class="flex items-center justify-between px-4 py-3 border-b border-darkborderc">
      <div class="flex items-center gap-4 flex-wrap">
        {@render pillRadioGroup('Diff', 'diffStyle', diffOptions, diffStyle, (v) => setDiffStyleValue(v))}
        {@render pillRadioGroup('Format', 'formatStyle', formatOptions, formatStyle, (v) => setFormatStyleValue(v), isFlatText)}
        {@render pillRadioGroup('View', 'viewStyle', viewOptions, viewStyle, (v) => setViewStyleValue(v), isFlatText)}        
        {@render checkboxToggle('Legacy', isFlatText, (v) => (isFlatText = v))}
        {@render checkboxToggle( 'Grouped', isGrouped, (v) => (isGrouped = v), isFlatText || diffStyle !== 'line' || viewStyle === 'split', true)}
        {@render checkboxToggle('Only changes', showOnlyChanges, (v) => (showOnlyChanges = v), isFlatText, true)}
        {#if !isFlatText && showOnlyChanges}
          {@render rangeControl('Context', contextRadius, (v) => (contextRadius = v), 0, 5)}
        {/if}
      </div>

      <button class="text-textcolor2 hover:text-green-500" onclick={handleCloseClick}>
        <XIcon size={20}/>
      </button>
    </div>

    <div class="p-4 overflow-y-auto">
      <!-- card view -->
      {#if !isFlatText && formatStyle === 'card'}
        {#if cardDiffResult}
          {@const cardChangedTotal = cardDiffResult.cardCounts.modifiedCount + cardDiffResult.cardCounts.addedCount + cardDiffResult.cardCounts.removedCount}

          <div class="flex items-center justify-between mb-3 text-xs text-textcolor2">
            {@render renderCounts(cardDiffResult.counts)}
            <div class="text-xs text-textcolor2 flex items-center gap-2 flex-wrap">
              <span class="text-textcolor2">Cards changed:</span>
              <span class="text-textcolor">{cardChangedTotal}</span>
              <span class="text-textcolor2/60">/</span>
              <span class="text-textcolor2">compared {cardDiffResult.parts.length}</span>
              <span class="text-textcolor2/60">·</span>
              <span class="text-textcolor2">total {firstCards.length} → {secondCards.length}</span>
              <span class="text-textcolor2/60">·</span>
              <span class="inline-flex items-center gap-1 text-blue-300">
                ~{cardDiffResult.cardCounts.modifiedCount}
              </span>
              <span class="text-textcolor2/60">/</span>
              <span class="inline-flex items-center gap-1 text-green-300">
                +{cardDiffResult.cardCounts.addedCount}
              </span>
              <span class="text-textcolor2/60">/</span>
              <span class="inline-flex items-center gap-1 text-red-300">
                -{cardDiffResult.cardCounts.removedCount}
              </span>
            </div>
          </div>

          <div class="grid gap-3">
            {#each visibleCardParts as cardPart, idx (idx)}
              {#if viewStyle === 'unified'}
              {@const lines = cardPart.bodyLines.parts}
              {@const namePart = lines[0]}
              {@const headerPart = lines[1]}
              {@const bodyParts = lines.slice(2)}

              <div class="prompt-diff-hover bg-black/40 border border-darkborderc rounded-xl p-3 flex flex-col gap-2">
                <!-- name / header / card diff -->
                <div class="flex items-start justify-between gap-2">
                  <div class="flex flex-col gap-2 min-w-0">
                    {@render renderCardMeta(namePart, 'name', null)}
                    {@render renderCardMeta(headerPart, 'type', null)}
                  </div>

                  <!-- card diff -->
                  {@render renderCardStatus(cardPart)}
                </div>

                <!-- body -->
                <div class="mt-2 border-t border-darkborderc pt-2 font-mono text-sm leading-5">
                  {#if bodyParts.length === 0}
                    <div class="text-textcolor2 italic">No body content</div>
                  {:else}
                    {@const segments = buildSegments(bodyParts, { showOnlyChanges, contextRadius, scope: `card-${idx}`, expandedRanges })}
                    {#each segments as seg, sIdx (sIdx)}
                      {#if seg.kind === 'divider'}
                        {@render renderDivider(seg, `card-${idx}`)}
                      {:else if seg.kind === 'context'}
                        {#each seg.parts as part, idx (idx)}
                          {#if part.k !== 'modify'}
                            {@render renderSimpleLine(part)}
                          {/if}
                        {/each}
                      {:else} <!-- change segment -->
                        {@const lines = buildLines(seg.parts, isGrouped)}
                        {#each lines as line, idx (idx)}
                          {#if line.kind === 'simple'}
                          {@const part = line.part}
                            {#if part.k !== 'modify'}
                              {@render renderSimpleLine(part)}
                            {:else} <!-- modify -->
                              {@render renderModify(part, idx)}
                            {/if}
                          {:else} <!-- modifyGroup -->
                            {@render renderModifyGroup(line.parts)}
                          {/if}
                        {/each}
                      {/if}
                    {/each}
                  {/if}
                </div>
              </div>
              {:else} <!-- split view -->
                {@const scope = `card-${idx}`}
                {@const lines = cardPart.bodyLines.parts}
                {@const namePart = lines.at(0) ?? null}
                {@const headerPart = lines.at(1) ?? null}
                {@const bodyParts = lines.slice(2)}

                {@const leftExists = cardPart.k !== 'add'}
                {@const rightExists = cardPart.k !== 'remove'}

                {@const segments = buildSegments(bodyParts, { showOnlyChanges, contextRadius, scope, expandedRanges })}
                {@const rows = toSplitRows(segments, scope)}

                <div class="relative">
                  <div class="absolute inset-0 grid grid-cols-2 gap-x-3 pointer-events-none">
                    <div class="bg-black/40 border border-darkborderc rounded-xl"></div>
                    <div class="bg-black/40 border border-darkborderc rounded-xl"></div>
                  </div>

                  <div class="relative z-10 grid grid-cols-2 gap-x-3 p-px">
                    <!-- left header -->
                    <div class="p-3">
                      {#if leftExists && namePart && headerPart}
                        <div class="flex items-start justify-between gap-2">
                          <div class="flex flex-col gap-2 min-w-0">
                            {@render renderCardMeta(namePart, 'name', 'left')}
                            {@render renderCardMeta(headerPart, 'type', 'left')}
                          </div>
                          {@render renderCardStatus(cardPart)}
                        </div>
                      {:else}
                        <div class="h-[70px] rounded-lg border border-dashed border-white/10 bg-black/10 flex items-center justify-center">
                          <span class="text-textcolor2/60 italic text-xs select-none">-</span>
                        </div>
                      {/if}
                    </div>

                    <!-- right header -->
                    <div class="p-3">
                      {#if rightExists && namePart && headerPart}
                        <div class="flex items-start justify-between gap-2">
                          <div class="flex flex-col gap-2 min-w-0">
                            {@render renderCardMeta(namePart, 'name', 'right')}
                            {@render renderCardMeta(headerPart, 'type', 'right')}
                          </div>
                          {@render renderCardStatus(cardPart)}
                        </div>
                      {:else}
                        <div class="h-[70px] rounded-lg border border-dashed border-white/10 bg-black/10 flex items-center justify-center">
                          <span class="text-textcolor2/60 italic text-xs select-none">-</span>
                        </div>
                      {/if}
                    </div>

                    <div class="h-px bg-white/10 mx-3"></div>
                    <div class="h-px bg-white/10 mx-3"></div>

                    <!-- body rows -->
                    {#each rows as r, rIdx (r.key)}
                      {#if r.kind === 'divider'}
                        <div class="col-span-2 px-2">
                          {@render renderDivider(r.seg, r.scope)}
                        </div>
                      {:else}
                        <div class="contents group">
                        <div class="px-3 py-0.5 font-mono text-sm leading-5 group-hover:bg-white/10 group-hover:outline group-hover:outline-1 group-hover:outline-white/15">
                          {@render renderSplitCell(leftExists ? r.left : { kind: 'empty', role: r.left.role }, rIdx)}
                        </div>
                        <div class="px-3 py-0.5 font-mono text-sm leading-5 group-hover:bg-white/10 group-hover:outline group-hover:outline-1 group-hover:outline-white/15">
                          {@render renderSplitCell(rightExists ? r.right : { kind: 'empty', role: r.right.role }, rIdx)}
                        </div>
                        </div>
                      {/if}
                    {/each}
                  </div>
                </div>
              {/if}
            {/each}
          </div>
        {:else}
          <div class="text-textcolor2 text-sm">No diff computed yet.</div>
        {/if}
      {:else}<!-- raw view -->
        {#if currentFlatResult}
          {@const segments = buildSegments(currentFlatResult.parts, { showOnlyChanges, contextRadius, scope: 'raw', expandedRanges })}
          {@render renderCounts(currentFlatResult.counts)}

          {#if showOnlyChanges && segments.length === 0}
            <div class="flex items-center justify-center py-10">
              <div class="flex items-center gap-2 px-3 py-2 rounded-lg border border-darkborderc bg-black/30 text-textcolor2">
                <span class="inline-block w-2 h-2 rounded-full bg-green-500/70"></span>
                <span class="text-sm">No changes</span>
              </div>
            </div>
          {:else if viewStyle === 'unified' || isFlatText}
          <div class="font-mono text-sm leading-5">
            {#each segments as seg, sIdx (sIdx)}
              {#if seg.kind === 'divider'}
                {@render renderDivider(seg, 'raw')}
              {:else if seg.kind === 'context'}
                {#each seg.parts as part, idx (idx)}
                  {#if part.k !== 'modify'}
                    {@render renderSimpleLine(part)}
                  {/if}
                {/each}
              {:else} <!-- change segment -->
                {@const lines = buildLines(seg.parts, isGrouped)}
                {#each lines as line, idx (idx)}
                  {#if line.kind === 'simple'}
                    {@const part = line.part}
                    {#if part.k !== 'modify'}
                      {@render renderSimpleLine(part)}
                    {:else} <!-- modify -->
                      {@render renderModify(part, idx)}
                    {/if}
                  {:else} <!-- modifyGroup -->
                    {@render renderModifyGroup(line.parts)}
                  {/if}
                {/each}
              {/if}
            {/each}
          </div>
          {:else} <!-- split view -->
            {@const rows = toSplitRows(segments, 'raw')}
            <div class="rounded-xl border border-darkborderc bg-black/30 overflow-hidden">
              <div class="grid grid-cols-[1fr_auto_1fr] gap-0 font-mono text-sm leading-5">
                {#each rows as r, idx (r.key)}
                  {#if r.kind === 'divider'}
                    <div class="col-span-3 px-2">
                      {@render renderDivider(r.seg, r.scope)}
                    </div>
                  {:else}
                    <div class="contents group">
                    <div class="px-3 py-0.5 bg-black/10 group-hover:bg-white/10 group-hover:outline group-hover:outline-1 group-hover:outline-white/15">
                      {@render renderSplitCell(r.left, idx)}
                    </div>
                    <div class="w-px bg-white/10"></div>
                    <div class="px-3 py-0.5 bg-black/10 group-hover:bg-white/10 group-hover:outline group-hover:outline-1 group-hover:outline-white/15">
                      {@render renderSplitCell(r.right, idx)}
                    </div>
                    </div>
                  {/if}
                {/each}
              </div>
            </div>
          {/if}
        {:else}
          <div class="text-textcolor2 text-sm">No diff computed yet.</div>
        {/if}
      {/if}
    </div>

  </div>
</div>
