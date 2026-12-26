<script lang="ts">
  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import { getHordeModels } from "src/ts/horde/getModels";
  import * as m from "src/paraglide/messages";
  import CheckInput from "../GUI/CheckInput.svelte";
  import { LLMFormat, LLMFlags, LLMProvider, LLMTokenizer, ProviderNames, getModelList, type LLMModel } from 'src/ts/model/modellist';
  import { modelFavoritesStore } from 'src/ts/model/modelFavorites.svelte';
  import { 
    SearchIcon, 
    XIcon, 
    StarIcon, 
    SparkleIcon, 
    EyeIcon, 
    BrainIcon, 
    ZapIcon, 
    BotIcon, 
    CheckIcon,
    LayersIcon,
    RotateCcwIcon,
    ChevronDownIcon
  } from "@lucide/svelte";
  import { isLight } from 'src/ts/gui/colorscheme';
  import { SvelteMap, SvelteSet } from "svelte/reactivity";

  interface Props {
    value?: string;
    onChange?: (v: string) => void;
    blankable?: boolean;
    excludesPrefix?: string;
  }

  let { 
    value = $bindable(""), 
    onChange = () => {}, 
    blankable = false, 
    excludesPrefix
  }: Props = $props();

  let searchQuery = $state('');
  let activeCategory = $state<'all' | 'recommended' | 'favorites' | 'recent' | string>('all');
  let activeTag = $state<'all' | 'vision' | 'thinking' | 'custom'>('all');
  let selectedProvider = $state<string>('all');
  let showUnrecommended = $state(false);

  const settingsKeys = ["customModels"] as const;
  const settingsDefaults = { customModels: [] };
  const settingsQuery = createSqlQuery({
    query: async () => {
      trackSettingKeys(settingsKeys);
      const sql = await getSqlStorage();
      return sql.setting.getMany(settingsKeys);
    },
  });
  const settings = $derived({
    ...settingsDefaults,
    ...(settingsQuery.data ?? {}),
  });
  const customModels = $derived(settings.customModels);

  function selectModel(modelId: string) {
    value = modelId;
    if (modelId) {
      modelFavoritesStore.addRecent(modelId);
    }
    onChange(modelId);
  }

  // Raw models list
  let allRawModels = $derived.by(() => {
    const list = getModelList({ recommendedOnly: false, groupedByProvider: false });
    let models: LLMModel[] = [...list];
    
    // Append custom models
    if (customModels.length > 0) {
      for (const cm of customModels) {
        models.push({
          id: cm.id,
          name: cm.name || "Custom Model",
          fullName: `Custom: ${cm.name || cm.id}`,
          provider: LLMProvider.AsIs,
          flags: [],
          format: LLMFormat.OpenAICompatible,
          parameters: [],
          tokenizer: LLMTokenizer.Unknown,
          recommended: true
        });
      }
    }

    // Deduplicate models by id
    const seen = new SvelteSet<string>();
    return models.filter(m => {
      if (seen.has(m.id)) return false;
      seen.add(m.id);
      return true;
    });
  });

  // Providers list
  let providerGroups = $derived.by(() => {
    return getModelList({ recommendedOnly: false, groupedByProvider: true });
  });

  function hasVision(model: LLMModel): boolean {
    return model.flags.includes(LLMFlags.hasImageInput);
  }

  function hasThinking(model: LLMModel): boolean {
    return model.flags.includes(LLMFlags.claudeThinking) ||
      model.flags.includes(LLMFlags.geminiThinking) ||
      model.flags.includes(LLMFlags.deepSeekThinkingInput) ||
      model.flags.includes(LLMFlags.deepSeekThinkingOutput) ||
      model.flags.includes(LLMFlags.deepSeekThinkingToggle);
  }

  function hasStreaming(model: LLMModel): boolean {
    return model.flags.includes(LLMFlags.hasStreaming);
  }

  function isCustomOrPlugin(model: LLMModel): boolean {
    return model.id.startsWith('custom') || model.id.startsWith('plugin') || model.provider === LLMProvider.AsIs;
  }

  /**
   * Checks whether a model matches the lowercased search query.
   * 모델이 소문자로 변환된 검색어와 일치하는지 확인함.
   *
   * @param model - Model to inspect. 검사할 모델.
   * @param query - Lowercased search query. 소문자로 변환된 검색어.
   * @returns `true` when the model matches the query. 검색어 일치 시 `true`.
   */
  function matchesSearchQuery(model: LLMModel, query: string): boolean {
    const providerName = (ProviderNames.get(model.provider) || '').toLowerCase();
    return model.name.toLowerCase().includes(query) ||
      (model.fullName?.toLowerCase().includes(query) ?? false) ||
      model.id.toLowerCase().includes(query) ||
      providerName.includes(query);
  }

  /**
   * Filters models by the selected provider or special provider bucket.
   * 선택한 공급자 또는 특수 공급자 버킷으로 모델을 필터링함.
   *
   * @param models - Models to filter. 필터링할 모델 목록.
   * @param provider - Selected provider filter value. 선택한 공급자 필터 값.
   * @returns Models matching the provider filter. 공급자 필터와 일치하는 모델 목록.
   */
  function filterByProvider(models: LLMModel[], provider: string): LLMModel[] {
    if (provider === 'all') return models;
    if (provider === 'custom') return models.filter(m => m.id.startsWith('xcustom:::'));
    if (provider === 'Plugins') {
      return models.filter(m => m.id.startsWith('plugin') || ProviderNames.get(m.provider) === provider);
    }
    return models.filter(m => (ProviderNames.get(m.provider) || 'Unknown') === provider);
  }

  /**
   * Filters models by the active category and preserves recent-model order.
   * 활성 카테고리로 모델을 필터링하고 최근 모델 순서를 유지함.
   *
   * @param models - Models to filter. 필터링할 모델 목록.
   * @param category - Active category filter. 활성 카테고리 필터.
   * @returns Models matching the category. 카테고리와 일치하는 모델 목록.
   */
  function filterByCategory(models: LLMModel[], category: string): LLMModel[] {
    if (category === 'favorites') {
      return models.filter(m => modelFavoritesStore.isFavorite(m.id));
    }
    if (category === 'recent') {
      const recentIds = modelFavoritesStore.recent;
      return models
        .filter(m => recentIds.includes(m.id))
        .sort((a, b) => recentIds.indexOf(a.id) - recentIds.indexOf(b.id));
    }
    if (category === 'recommended') {
      return models.filter(m => m.recommended === true);
    }
    return models;
  }

  /**
   * Filters models by the active capability tag.
   * 활성 기능 태그로 모델을 필터링함.
   *
   * @param models - Models to filter. 필터링할 모델 목록.
   * @param tag - Active tag filter. 활성 태그 필터.
   * @returns Models matching the tag. 태그와 일치하는 모델 목록.
   */
  function filterByTag(models: LLMModel[], tag: string): LLMModel[] {
    if (tag === 'vision') return models.filter(hasVision);
    if (tag === 'thinking') return models.filter(hasThinking);
    if (tag === 'custom') return models.filter(isCustomOrPlugin);
    return models;
  }

  // Filtered models
  let displayedFilterResult = $derived.by(() => {
    let list = allRawModels.filter(m => !excludesPrefix || !m.id.startsWith(excludesPrefix));

    const query = searchQuery.trim().toLowerCase();
    if (query) {
      list = list.filter(m => matchesSearchQuery(m, query));
    }

    list = filterByCategory(list, activeCategory);
    list = filterByProvider(list, selectedProvider);
    list = filterByTag(list, activeTag);

    if (!showUnrecommended && !query && activeCategory === 'all' && activeTag === 'all' && selectedProvider === 'all') {
      list = list.filter(m => m.recommended === true || m.id.startsWith('pluginmodel:::'));
    }

    // Custom models and plugin models are separated out of the regular provider flow
    const customModelsDisplayed = (selectedProvider === 'all' || selectedProvider === 'custom')
      ? list.filter(m => m.id.startsWith('xcustom:::'))
      : [];
    const pluginModelsDisplayed = (selectedProvider === 'all' || selectedProvider === 'Plugins')
      ? list.filter(m => m.id.startsWith('plugin'))
      : [];
    list = list.filter(m => !m.id.startsWith('xcustom:::') && !m.id.startsWith('plugin'));

    return { main: list, custom: customModelsDisplayed, plugin: pluginModelsDisplayed };
  });

  let displayedCustomModels = $derived(displayedFilterResult.custom);
  let displayedPluginModels = $derived(displayedFilterResult.plugin);
  // Custom models and plugin models form their own sections, listed ahead of other providers
  let displayedModels = $derived([...displayedCustomModels, ...displayedPluginModels, ...displayedFilterResult.main]);

  function getProviderDisplayName(model: LLMModel): string {
    if (model.id.startsWith('plugin')) return 'Plugin';
    if (model.id.startsWith('horde:::')) return 'Horde';
    if (model.id.startsWith('xcustom:::')) return m.customModels() || "Custom Models";
    return ProviderNames.get(model.provider) || 'AI';
  }

  let displayedModelGroups = $derived.by(() => {
    const groups = new SvelteMap<string, LLMModel[]>();
    for (const model of displayedModels) {
      const provider = getProviderDisplayName(model);
      const models = groups.get(provider);
      if (models) models.push(model);
      else groups.set(provider, [model]);
    }
    return [...groups].map(([provider, models]) => ({ provider, models }));
  });
</script>

<div class="w-full flex flex-col gap-3">
  <!-- Controls & Smart Filters Bar (Top Bar Integration) -->
  <div class="rs-model-browser-controls flex flex-col gap-2.5 pb-2.5 border-b border-darkborderc/60">
    <!-- Search Bar -->
    <div class="relative w-full">
      <div class="absolute inset-y-0 left-3 flex items-center pointer-events-none text-textcolor2">
        <SearchIcon size={16} />
      </div>
      <input 
        type="text"
        bind:value={searchQuery}
        placeholder={m.searchModelPlaceholder() || "Search models (name, ID, provider)..."}
        class="w-full pl-9 pr-8 py-2 rounded-xl border border-darkborderc bg-darkbutton/80 text-textcolor placeholder-textcolor2/60 text-sm focus:outline-none focus:ring-1 focus:ring-textcolor/30 transition-all"
      />
      {#if searchQuery}
        <button 
          class="absolute inset-y-0 right-3 flex items-center text-textcolor2 hover:text-textcolor"
          onclick={() => { searchQuery = ''; }}
          title={m.clearSearch() || "Clear"}
        >
          <XIcon size={14} />
        </button>
      {/if}
    </div>

    <!-- Filter Buttons & Provider Select Dropdown (All on Top) -->
    <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
      <!-- Left Category & Tag Chips (Horizontal scroll on mobile, flex-wrap on desktop) -->
      <div class="rs-model-filters flex min-w-0 items-center gap-1.5 overflow-x-auto no-scrollbar flex-nowrap sm:flex-wrap -mx-4 -my-4 px-4 pt-4 pb-5 sm:m-0 sm:p-0 sm:overflow-visible">
        <button 
          aria-pressed={activeCategory === 'all' && selectedProvider === 'all'}
          class="px-2.5 py-1.5 rounded-lg transition-colors flex items-center gap-1 font-medium shrink-0 whitespace-nowrap {activeCategory === 'all' && selectedProvider === 'all' ? 'bg-darkbutton text-textcolor font-bold border border-darkborderc shadow-xs' : 'text-textcolor2 hover:bg-darkbutton/50 hover:text-textcolor'}"
          onclick={() => { activeCategory = 'all'; selectedProvider = 'all'; }}
        >
          <BotIcon size={13} /> {m.filterAll() || "All"}
        </button>

        <button 
          aria-pressed={activeCategory === 'recommended'}
          class="px-2.5 py-1.5 rounded-lg transition-colors flex items-center gap-1 font-medium shrink-0 whitespace-nowrap {activeCategory === 'recommended' ? 'bg-darkbutton text-textcolor font-bold border border-darkborderc shadow-xs' : 'text-textcolor2 hover:bg-darkbutton/50 hover:text-textcolor'}"
          onclick={() => { activeCategory = activeCategory === 'recommended' ? 'all' : 'recommended'; }}
        >
          <SparkleIcon size={13} /> {m.filterRecommended() || "Recommended"}
        </button>

        <button 
          aria-pressed={activeCategory === 'favorites'}
          class="px-2.5 py-1.5 rounded-lg transition-colors flex items-center gap-1 font-medium shrink-0 whitespace-nowrap {activeCategory === 'favorites' ? 'bg-darkbutton text-textcolor font-bold border border-darkborderc shadow-xs' : 'text-textcolor2 hover:bg-darkbutton/50 hover:text-textcolor'}"
          onclick={() => { activeCategory = activeCategory === 'favorites' ? 'all' : 'favorites'; }}
        >
          <StarIcon size={13} class={modelFavoritesStore.favorites.length > 0 ? "fill-current" : ""} />
          <span>{m.filterFavorites() || "Favorites"}</span>
          {#if modelFavoritesStore.favorites.length > 0}
            <span class="px-1 py-0.2 rounded-full text-[9px] bg-textcolor/10 text-textcolor font-bold">{modelFavoritesStore.favorites.length}</span>
          {/if}
        </button>

        <button 
          aria-pressed={activeCategory === 'recent'}
          class="px-2.5 py-1.5 rounded-lg transition-colors flex items-center gap-1 font-medium shrink-0 whitespace-nowrap {activeCategory === 'recent' ? 'bg-darkbutton text-textcolor font-bold border border-darkborderc shadow-xs' : 'text-textcolor2 hover:bg-darkbutton/50 hover:text-textcolor'}"
          onclick={() => { activeCategory = activeCategory === 'recent' ? 'all' : 'recent'; }}
        >
          <RotateCcwIcon size={13} /> {m.filterRecent() || "Recent"}
        </button>

        <!-- Provider Select Dropdown -->
        <div class="relative inline-flex items-center shrink-0">
          <select 
            bind:value={selectedProvider}
            data-selected={selectedProvider !== 'all'}
            class="appearance-none pl-2.5 pr-6 py-1.5 rounded-lg border border-darkborderc bg-darkbutton/70 text-textcolor text-xs font-medium focus:outline-none cursor-pointer"
          >
            <option value="all">{m.providerNames() || "All Providers"}</option>
            {#each providerGroups as group, index (group.providerName + "-" + index)}
              {#if group.providerName !== '@as-is'}
                <option value={group.providerName}>{group.providerName} ({group.models.length})</option>
              {/if}
            {/each}
            <option value="custom">{m.customModels() || "Custom Models"}{customModels.length ? ` (${customModels.length})` : ''}</option>
            <option value="Horde">Horde</option>
          </select>
          <div class="pointer-events-none absolute right-2 text-textcolor2">
            <ChevronDownIcon size={12} />
          </div>
        </div>

        <div class="h-4 w-px bg-darkborderc/60 mx-1 hidden sm:block shrink-0"></div>

        <!-- Capability Tags -->
        <button 
          aria-pressed={activeTag === 'vision'}
          class="px-2 py-1 rounded-md transition-colors flex items-center gap-1 text-[11px] shrink-0 whitespace-nowrap {activeTag === 'vision' ? 'bg-selected text-textcolor font-bold' : 'text-textcolor2 hover:bg-darkbutton/50 hover:text-textcolor'}"
          onclick={() => { activeTag = activeTag === 'vision' ? 'all' : 'vision'; }}
        >
          <EyeIcon size={11} /> Vision
        </button>
        <button 
          aria-pressed={activeTag === 'thinking'}
          class="px-2 py-1 rounded-md transition-colors flex items-center gap-1 text-[11px] shrink-0 whitespace-nowrap {activeTag === 'thinking' ? 'bg-selected text-textcolor font-bold' : 'text-textcolor2 hover:bg-darkbutton/50 hover:text-textcolor'}"
          onclick={() => { activeTag = activeTag === 'thinking' ? 'all' : 'thinking'; }}
        >
          <BrainIcon size={11} /> Thinking
        </button>
      </div>

      <!-- Unrecommended toggle -->
      <div class="text-xs text-textcolor2 flex items-center shrink-0">
        <CheckInput name={m.showUnrecommended()} grayText bind:check={showUnrecommended} />
      </div>
    </div>
  </div>

  <!-- Models Area: Full Width 2-Column Balanced Grid (No Sidebar, No Dead Space) -->
  <div class="w-full">
    {#if selectedProvider === 'Horde'}
      <!-- Horde Async Models -->
      <div class="flex flex-col gap-3">
        <h4 class="font-bold text-sm text-textcolor flex items-center gap-1.5">
          <BotIcon size={16} /> AI Horde Models
        </h4>
        {#await getHordeModels()}
          <div class="py-16 flex flex-col items-center justify-center gap-3 text-textcolor2">
            <div class="h-7 w-7 rounded-full border-2 border-textcolor/30 border-t-textcolor animate-spin"></div>
            <span class="text-xs">Fetching Horde models...</span>
          </div>
        {:then hordeModels}
          <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 min-[2200px]:grid-cols-5 gap-2.5">
            <button 
              class="w-full p-2.5 rounded-xl border text-left transition-all flex flex-col justify-between gap-1.5 {value === 'horde:::auto' ? 'border-selected bg-selected/20 ring-1 ring-selected/70 shadow-xs' : 'border-darkborderc/60 bg-darkbg/30 hover:bg-darkbutton hover:border-textcolor/30'}"
              onclick={() => { selectModel('horde:::auto'); }}
            >
              <div class="flex items-center justify-between gap-2">
                <div class="flex items-center gap-1.5 min-w-0">
                  <span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-textcolor/10 text-textcolor shrink-0">Horde</span>
                  <span class="font-bold text-sm text-textcolor truncate">Auto Model</span>
                </div>
                <span class="text-[10px] text-textcolor2 shrink-0">Auto Selection</span>
              </div>
              <div class="flex items-center justify-between text-[11px] text-textcolor2/70 pt-1.5 border-t border-darkborderc/30 mt-auto">
                <span class="truncate">Automatic best worker</span>
                {#if value === 'horde:::auto'}
                  <span class="text-textcolor font-bold flex items-center gap-1 text-[10px] shrink-0">
                    <CheckIcon size={11} /> Selected
                  </span>
                {/if}
              </div>
            </button>

            {#each hordeModels as hm (hm.name)}
              <button 
                class="w-full p-2.5 rounded-xl border text-left transition-all flex flex-col justify-between gap-1.5 {value === 'horde:::' + hm.name ? 'border-selected bg-selected/20 ring-1 ring-selected/70 shadow-xs' : 'border-darkborderc/60 bg-darkbg/30 hover:bg-darkbutton hover:border-textcolor/30'}"
                onclick={() => { selectModel('horde:::' + hm.name); }}
              >
                <div class="flex items-center justify-between gap-2">
                  <div class="flex items-center gap-1.5 min-w-0">
                    <span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-textcolor/10 text-textcolor shrink-0">Horde</span>
                    <span class="font-bold text-sm text-textcolor truncate">{hm.name}</span>
                  </div>
                </div>
                <div class="flex items-center justify-between text-[10px] text-textcolor2/70 pt-1.5 border-t border-darkborderc/30 mt-auto">
                  <span class="truncate">Workers: {hm.count} | Perf: {hm.performance.toFixed(1)}</span>
                  {#if value === 'horde:::' + hm.name}
                    <span class="text-textcolor font-bold flex items-center gap-1 text-[10px] shrink-0">
                      <CheckIcon size={11} /> Selected
                    </span>
                  {/if}
                </div>
              </button>
            {/each}
          </div>
        {/await}
      </div>

    {:else}
      <!-- Regular Models Responsive Multi-Column Grid -->
      {#if blankable}
        <div class="mb-2.5">
          <button 
            class="w-full p-2.5 rounded-xl border border-dashed border-darkborderc hover:border-selected hover:bg-selected/10 transition-all flex items-center justify-between text-left {value === '' ? 'border-selected bg-selected/20' : 'text-textcolor2'}"
            onclick={() => { selectModel(''); }}
          >
            <div class="flex items-center gap-2">
              <span class="font-semibold text-sm text-textcolor">{m.none() || "None"}</span>
              <span class="text-xs text-textcolor2">({m.unselect() || "Clear selection"})</span>
            </div>
            {#if value === ''}
              <CheckIcon size={15} class="text-textcolor" />
            {/if}
          </button>
        </div>
      {/if}

      {#if displayedModels.length === 0}
        <div class="py-16 flex flex-col items-center justify-center text-center gap-3">
          <div class="p-4 rounded-full bg-darkbutton text-textcolor2">
            <SearchIcon size={28} />
          </div>
          <div>
            <h4 class="font-bold text-base text-textcolor">{m.noModelsFound() || "No models found"}</h4>
            <p class="text-xs text-textcolor2 mt-1">
              {#if activeCategory === 'favorites'}
                {m.noFavoriteModelsDesc() || "No favorites yet. Star a model to access it quickly!"}
              {:else if activeCategory === 'recent'}
                {m.noRecentModelsDesc() || "No recently used models yet."}
              {:else}
                Try adjusting your search query or provider filter.
              {/if}
            </p>
          </div>
        </div>
      {:else}
        <!-- Desktop: group by provider and keep each model row intentionally compact. -->
        <div class="hidden md:flex flex-col gap-4">
          {#each displayedModelGroups as group (group.provider)}
            <section class="min-w-0">
              <div class="mb-1.5 flex items-center gap-2 px-0.5">
                {#if group.provider === (m.customModels() || "Custom Models")}
                  <span class="text-xs font-bold text-textcolor flex items-center gap-1">
                    <LayersIcon size={12} /> {group.provider}
                  </span>
                {:else}
                  <span class="text-xs font-bold text-textcolor2">{group.provider}</span>
                {/if}
                <span class="rounded-full bg-textcolor/8 px-1.5 py-0.5 text-[9px] font-bold text-textcolor2/80">{group.models.length}</span>
                <div class="h-px min-w-4 flex-1 bg-darkborderc/40"></div>
              </div>

              <div class="grid grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-1.5">
                {#each group.models as model (model.id)}
                  {@const isSelected = value === model.id}
                  {@const isFav = modelFavoritesStore.isFavorite(model.id)}
                  <div
                    class="group w-full min-h-11 rounded-lg border px-2.5 py-2 transition-all cursor-pointer flex items-center justify-between gap-2 {isSelected ? 'border-selected bg-selected/20 ring-1 ring-selected/60' : 'border-darkborderc/50 bg-darkbg/20 hover:bg-darkbutton/80 hover:border-textcolor/25'}"
                    class:border-gray-300={isLight()}
                    role="button"
                    tabindex="0"
                    title={model.id}
                    onclick={() => { selectModel(model.id); }}
                    onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') selectModel(model.id); }}
                  >
                    <div class="min-w-0 flex-1">
                      <div class="flex min-w-0 items-center gap-1.5">
                        <span class="truncate text-[13px] font-semibold leading-tight text-textcolor" title={model.fullName || model.name}>
                          {model.name}
                        </span>
                        {#if model.recommended}
                          <span title="Recommended" class="inline-flex shrink-0 items-center text-textcolor2/70">
                            <SparkleIcon size={11} />
                          </span>
                        {/if}
                      </div>
                    </div>

                    <div class="flex shrink-0 items-center gap-0.5 text-textcolor2/60">
                      {#if hasVision(model)}
                        <span class="inline-flex rounded p-1" title="Vision" aria-label="Vision">
                          <EyeIcon size={11} />
                        </span>
                      {/if}
                      {#if hasThinking(model)}
                        <span class="inline-flex rounded p-1" title="Thinking" aria-label="Thinking">
                          <BrainIcon size={11} />
                        </span>
                      {/if}
                      {#if hasStreaming(model)}
                        <span class="inline-flex rounded p-1" title="Streaming" aria-label="Streaming">
                          <ZapIcon size={11} />
                        </span>
                      {/if}
                      <button
                        class="rounded p-1 text-textcolor2/35 transition-colors hover:text-textcolor"
                        onclick={(e) => {
                          e.stopPropagation();
                          modelFavoritesStore.toggleFavorite(model.id);
                        }}
                        title="Toggle Favorite"
                        aria-label="Toggle Favorite"
                      >
                        <StarIcon size={14} class={isFav ? "fill-textcolor text-textcolor" : ""} />
                      </button>
                      {#if isSelected}
                        <span class="ml-0.5 inline-flex rounded bg-selected p-1 text-textcolor" title="Selected" aria-label="Selected">
                          <CheckIcon size={11} />
                        </span>
                      {/if}
                    </div>
                  </div>
                {/each}
              </div>
            </section>
          {/each}
        </div>

        <!-- Mobile: keep the richer cards where provider labels are still useful context. -->
        <div class="grid grid-cols-1 gap-2 md:hidden">
          {#each displayedModels as model (model.id)}
            {@const isSelected = value === model.id}
            {@const isFav = modelFavoritesStore.isFavorite(model.id)}
            <div
              class="group w-full p-2.5 rounded-xl border transition-all cursor-pointer flex flex-col justify-between gap-2 {isSelected ? 'border-selected bg-selected/20 ring-1 ring-selected/70 shadow-xs' : 'border-darkborderc/60 bg-darkbg/30 hover:bg-darkbutton hover:border-textcolor/30'}"
              role="button"
              tabindex="0"
              onclick={() => { selectModel(model.id); }}
              onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') selectModel(model.id); }}
            >
              <div class="flex items-start justify-between gap-1.5">
                <div class="flex items-center gap-1.5 min-w-0 flex-1 flex-wrap">
                  <span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-textcolor/10 text-textcolor shrink-0">
                    {getProviderDisplayName(model)}
                  </span>
                  <span class="font-bold text-sm text-textcolor line-clamp-2 leading-snug break-words" title={model.fullName || model.name}>
                    {model.fullName || model.name}
                  </span>
                  {#if model.recommended}
                    <span title="Recommended" class="text-textcolor2 shrink-0 inline-flex items-center">
                      <SparkleIcon size={12} />
                    </span>
                  {/if}
                </div>

                <button
                  class="p-1 rounded text-textcolor2/40 hover:text-textcolor transition-colors shrink-0 -mr-1 -mt-1"
                  onclick={(e) => {
                    e.stopPropagation();
                    modelFavoritesStore.toggleFavorite(model.id);
                  }}
                  title="Toggle Favorite"
                >
                  <StarIcon size={15} class={isFav ? "text-textcolor fill-textcolor" : ""} />
                </button>
              </div>

              <div class="flex items-center justify-between gap-1.5 text-[10px] pt-1.5 border-t border-darkborderc/30 mt-auto">
                <span class="text-[11px] text-textcolor2/60 font-mono truncate min-w-0" title={model.id}>{model.id}</span>
                <div class="flex items-center gap-1 shrink-0 flex-wrap justify-end">
                  {#if hasVision(model)}
                    <span class="px-1.5 py-0.5 rounded bg-textcolor/8 text-textcolor2 flex items-center gap-0.5 text-[9px] leading-tight"><EyeIcon size={10} /> Vision</span>
                  {/if}
                  {#if hasThinking(model)}
                    <span class="px-1.5 py-0.5 rounded bg-textcolor/8 text-textcolor2 flex items-center gap-0.5 text-[9px] leading-tight"><BrainIcon size={10} /> Thinking</span>
                  {/if}
                  {#if hasStreaming(model)}
                    <span class="px-1.5 py-0.5 rounded bg-textcolor/8 text-textcolor2 flex items-center gap-0.5 text-[9px] leading-tight"><ZapIcon size={10} /> Stream</span>
                  {/if}
                  {#if isSelected}
                    <span class="px-1.5 py-0.5 rounded bg-selected text-textcolor font-bold flex items-center gap-1 text-[10px] leading-tight"><CheckIcon size={11} /> Selected</span>
                  {/if}
                </div>
              </div>
            </div>
          {/each}
        </div>
      {/if}
    {/if}
  </div>
</div>
