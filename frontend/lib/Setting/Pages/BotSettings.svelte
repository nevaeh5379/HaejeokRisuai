<script lang="ts">
    import { onDestroy, untrack } from "svelte";
    import { SvelteSet } from "svelte/reactivity";
    import Check from "src/lib/UI/GUI/CheckInput.svelte";
    import * as m from "src/paraglide/messages";
    import Help from "src/lib/Others/Help.svelte";
    import type { PresetUpdate } from "@risuai/protocol/domain/preset.ts";
    import { createPresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { batchStorageNotifications, trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { KeyIcon } from "@lucide/svelte";
    import ModelBrowser from "src/lib/UI/Model/ModelBrowser.svelte";
    import { getModelInfo, LLMFlags, LLMProvider } from "src/ts/model/modellist";
    import { resolveClaudeThinkingType } from "src/ts/model/types";
    import BotSettingsProviderPanel from "./BotSettingsProviderPanel.svelte";
    import BotSettingsParametersSection from "./BotSettingsParametersSection.svelte";
    import BotSettingsOtherSection from "./BotSettingsOtherSection.svelte";
    import BotSettingsPromptSection from "./BotSettingsPromptSection.svelte";
    import {
        ALL_PRESET_READ_KEYS,
        ALL_PRESET_UPDATE_KEYS,
        FEATURE_ROLES,
        botSettingKeys,
        buildPresetUpdatePatch,
        clearNanoGPTSelection,
        collectActiveProviders,
        collectConfiguredModelIds,
        createBotSettingsDefaults,
        findChangedKeys,
        initialNanoGPTInputMode,
        isFeatureProviderRole,
        normalizePresetSettings,
        type BotPresetSettings,
        type BotSettingKey,
        type BotSettings,
        type NanoGPTInputMode,
        type PresetSnapshot,
        type ProviderRole,
    } from "./BotSettingsHelpers";

    async function updateActivePreset(patch: PresetUpdate) {
        if (Object.keys(patch).length === 0) return;
        const sql = await getSqlStorage();
        let active = await sql.preset.active.get();
        if (!active) {
            const first = await sql.preset.list({ offset: 0, limit: 1 });
            if (first.length === 0) {
                active = await sql.preset.create(activePresetMeta.name || "Default");
            } else {
                active = sql.preset.ref(first[0].id);
            }
            await sql.preset.active.set(active.id);
            activePresetMeta = { ...activePresetMeta, id: active.id };
        }
        await active.update(patch);
    }

    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(botSettingKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(botSettingKeys);
        },
    });
    let appSettings = $state<BotSettings>(createBotSettingsDefaults());
    let settingsInitialized = $state(false);
    let lastSettingsSnapshot: BotSettings | null = null;
    let settingsSaveTimer: ReturnType<typeof setTimeout> | null = null;
    const pendingSettingKeys = new SvelteSet<BotSettingKey>();

    $effect(() => {
        if (settingsInitialized || settingsQuery.data == null) return;
        const values = settingsQuery.data;
        const normalized: BotSettings = {
            ...createBotSettingsDefaults(),
            ...values,
            mistralKey: values.mistralKey ?? "",
            echoMessage: values.echoMessage ?? "",
            echoDelay: values.echoDelay ?? 0,
        };
        appSettings = normalized;
        lastSettingsSnapshot = $state.snapshot(normalized);
        settingsInitialized = true;
    });

    /**
     * Immediately persists all pending bot setting changes and clears any scheduled debounce timer.
     * 대기 중인 모든 봇 설정 변경 사항을 즉시 저장하고 예약된 디바운스 타이머를 정리합니다.
     */
    function flushSettingsSave() {
        if (settingsSaveTimer) {
            clearTimeout(settingsSaveTimer);
            settingsSaveTimer = null;
        }
        if (pendingSettingKeys.size === 0) return;
        const keys = [...pendingSettingKeys];
        pendingSettingKeys.clear();
        const toSave = $state.snapshot(appSettings);
        void (async () => {
            const sql = await getSqlStorage();
            await batchStorageNotifications(async () => {
                for (const key of keys) {
                    await sql.setting.set(key, toSave[key]);
                }
            });
        })();
    }

    $effect(() => {
        if (!settingsInitialized) return;
        const previous = lastSettingsSnapshot;
        if (previous === null) return;
        const changed = findChangedKeys(previous, appSettings, botSettingKeys);
        if (changed.length === 0) return;
        lastSettingsSnapshot = $state.snapshot(appSettings);
        for (const key of changed) {
            pendingSettingKeys.add(key);
        }
        if (settingsSaveTimer) clearTimeout(settingsSaveTimer);
        settingsSaveTimer = setTimeout(flushSettingsSave, 150);
    });

    const activePresetQuery = createSqlQuery({
        domains: ["preset"],
        query: async () => {
            const sql = await getSqlStorage();
            const active = await sql.preset.active.get();
            let targetId: string | null = active?.id ?? null;
            if (!targetId) {
                const first = await sql.preset.list({ offset: 0, limit: 1 });
                targetId = first[0]?.id ?? null;
            }
            if (!targetId) {
                return {
                    id: null,
                    name: "",
                    image: "",
                    settings: createPresetSettings(),
                };
            }
            const raw = await sql.preset.read(targetId, ...ALL_PRESET_READ_KEYS);
            return {
                id: targetId,
                name: raw.name,
                image: raw.image ?? "",
                settings: createPresetSettings(raw),
            };
        },
    });
    let activePreset = $state<BotPresetSettings>(normalizePresetSettings(createPresetSettings()));
    let activePresetMeta = $state<{ id: string | null; name: string; image: string }>({
        id: null,
        name: "",
        image: "",
    });
    const presetMeta = $derived({
        activeImage: activePresetMeta.image,
        activeName: activePresetMeta.name,
    });
    let presetInitialized = $state(false);
    let lastPresetSnapshot: PresetSnapshot | null = null;
    let presetSaveTimer: ReturnType<typeof setTimeout> | null = null;
    const pendingPresetKeys = new SvelteSet<keyof PresetUpdate>();

    $effect(() => {
        if (presetInitialized) return;
        const data = activePresetQuery.data;
        if (!data) return;
        const normalized = normalizePresetSettings(data.settings);
        activePreset = normalized;
        activePresetMeta = { id: data.id, name: data.name, image: data.image };
        lastPresetSnapshot = {
            ...$state.snapshot(normalized),
            name: data.name,
            image: data.image,
        };
        presetInitialized = true;
    });

    /**
     * Immediately persists all pending active preset changes and clears any scheduled debounce timer.
     * 대기 중인 모든 활성 프리셋 변경 사항을 즉시 저장하고 예약된 디바운스 타이머를 정리합니다.
     */
    function flushPresetSave() {
        if (presetSaveTimer) {
            clearTimeout(presetSaveTimer);
            presetSaveTimer = null;
        }
        if (pendingPresetKeys.size === 0) return;
        const keys = [...pendingPresetKeys];
        pendingPresetKeys.clear();
        const current: PresetSnapshot = {
            ...$state.snapshot(activePreset),
            name: activePresetMeta.name,
            image: activePresetMeta.image,
        };
        const patch = buildPresetUpdatePatch(current, keys);
        if (Object.keys(patch).length === 0) return;
        void updateActivePreset(patch);
    }

    $effect(() => {
        if (!presetInitialized) return;
        const previous = lastPresetSnapshot;
        if (previous === null) return;
        const snapshot = $state.snapshot(activePreset);
        const currentPatch: PresetSnapshot = {
            ...snapshot,
            name: activePresetMeta.name,
            image: activePresetMeta.image,
        };
        const changed = findChangedKeys(previous, currentPatch, ALL_PRESET_UPDATE_KEYS);
        if (changed.length === 0) return;
        lastPresetSnapshot = currentPatch;
        for (const key of changed) {
            pendingPresetKeys.add(key);
        }
        if (presetSaveTimer) clearTimeout(presetSaveTimer);
        presetSaveTimer = setTimeout(flushPresetSave, 150);
    });

    /**
     * Records a saved preset icon in local state and resets the preset snapshot.
     * 저장된 프리셋 아이콘을 로컬 상태에 기록하고 프리셋 스냅샷을 재설정합니다.
     *
     * @param data - Data URL of the resized icon. 조정된 아이콘의 데이터 URL입니다.
     */
    function handlePresetIconSaved(data: string): void {
        activePresetMeta = { ...activePresetMeta, image: data };
        lastPresetSnapshot = {
            ...$state.snapshot(activePreset),
            name: activePresetMeta.name,
            image: data,
        };
    }

    onDestroy(() => {
        flushSettingsSave();
        flushPresetSave();
    });

    let modelTab = $state<'main' | 'sub' | 'provider'>('main');
    let providerModelRole = $state<ProviderRole>('main');
    let auxSubTab = $state<'memory' | 'translate' | 'emotion' | 'otherAx'>('memory');
    let openProviders = $state<Record<string, boolean>>({});

    let isFeatureRole = $derived(isFeatureProviderRole(providerModelRole));

    $effect(() => {
        if (activePreset.seperateModelsForAxModels) {
            if (providerModelRole === 'sub') providerModelRole = auxSubTab
        } else if (isFeatureRole) {
            providerModelRole = 'sub'
        }
    })

    let nanogptInputModes = $state<Record<ProviderRole, NanoGPTInputMode>>(untrack(() => ({
        main: initialNanoGPTInputMode(appSettings, activePreset, 'main'),
        sub: initialNanoGPTInputMode(appSettings, activePreset, 'sub'),
        memory: initialNanoGPTInputMode(appSettings, activePreset, 'memory'),
        translate: initialNanoGPTInputMode(appSettings, activePreset, 'translate'),
        emotion: initialNanoGPTInputMode(appSettings, activePreset, 'emotion'),
        otherAx: initialNanoGPTInputMode(appSettings, activePreset, 'otherAx'),
    })))
    let nanogptInputModesInitialized = $state(false)
    $effect(() => {
        if (nanogptInputModesInitialized || !settingsInitialized || !presetInitialized) return
        nanogptInputModesInitialized = true
        nanogptInputModes = {
            main: initialNanoGPTInputMode(appSettings, activePreset, 'main'),
            sub: initialNanoGPTInputMode(appSettings, activePreset, 'sub'),
            memory: initialNanoGPTInputMode(appSettings, activePreset, 'memory'),
            translate: initialNanoGPTInputMode(appSettings, activePreset, 'translate'),
            emotion: initialNanoGPTInputMode(appSettings, activePreset, 'emotion'),
            otherAx: initialNanoGPTInputMode(appSettings, activePreset, 'otherAx'),
        }
    })

    let previousNanoGPTSubscriptionMode = $state(untrack(() => ({
        main: appSettings.nanogptUseSubscriptionEndpoint,
        sub: appSettings.nanogptSubUseSubscriptionEndpoint,
    })))
    let nanoGPTSubscriptionModeInitialized = $state(false)
    $effect(() => {
        if (!nanoGPTSubscriptionModeInitialized) {
            if (!settingsInitialized) return
            nanoGPTSubscriptionModeInitialized = true
            previousNanoGPTSubscriptionMode = {
                main: appSettings.nanogptUseSubscriptionEndpoint,
                sub: appSettings.nanogptSubUseSubscriptionEndpoint,
            }
            return
        }
        const main = appSettings.nanogptUseSubscriptionEndpoint
        if (main !== previousNanoGPTSubscriptionMode.main) {
            previousNanoGPTSubscriptionMode.main = main
            clearNanoGPTSelection(appSettings, activePreset, 'main')
        }
        const sub = appSettings.nanogptSubUseSubscriptionEndpoint
        if (sub !== previousNanoGPTSubscriptionMode.sub) {
            previousNanoGPTSubscriptionMode.sub = sub
            clearNanoGPTSelection(appSettings, activePreset, 'sub')
            for (const role of FEATURE_ROLES) {
                if (activePreset.providerModelOverrides[role].nanogptUseSubscriptionEndpoint === undefined) {
                    clearNanoGPTSelection(appSettings, activePreset, role)
                }
            }
        }
    })

    let previousNanoGPTKey = $state(untrack(() => appSettings.nanogptKey))
    $effect(() => {
        const key = appSettings.nanogptKey
        if (previousNanoGPTKey && !key) {
            appSettings.nanogptUseSubscriptionEndpoint = false
            appSettings.nanogptSubUseSubscriptionEndpoint = false
            appSettings.nanogptSubscriptionState = ''
            clearNanoGPTSelection(appSettings, activePreset, 'main')
            clearNanoGPTSelection(appSettings, activePreset, 'sub')
            for (const role of FEATURE_ROLES) {
                delete activePreset.providerModelOverrides[role].nanogptUseSubscriptionEndpoint
                clearNanoGPTSelection(appSettings, activePreset, role)
            }
        }
        previousNanoGPTKey = key
    })

    let tokens = $state({
        mainPrompt: 0,
        jailbreak: 0,
        globalNote: 0,
    })

    interface Props {
        goPromptTemplate?: () => void;
        targetSubmenu?: number;
        targetModelTab?: 'main' | 'sub' | 'provider';
        hideTabs?: boolean;
    }

    let { goPromptTemplate = () => {}, targetSubmenu, targetModelTab, hideTabs = false }: Props = $props();

    $effect.pre(() => {
        if(activePreset.aiModel === 'textgen_webui' || activePreset.subModel === 'mancer'){
            appSettings.useStreaming = activePreset.textgenWebUIStreamURL.startsWith("wss://")
        }
    });

    function clearVertexToken() {
        appSettings.vertexAccessToken = '';
        appSettings.vertexAccessTokenExpires = 0;
        console.log('Vertex AI token cleared');
    }

    let submenu = $state(0)
    let submenuInitialized = $state(false)
    $effect(() => {
        if (submenuInitialized || !settingsInitialized) return
        submenuInitialized = true
        submenu = appSettings.useLegacyGUI ? -1 : (targetSubmenu ?? 0)
    })
    $effect(() => {
        if (targetSubmenu !== undefined && !appSettings.useLegacyGUI) {
            submenu = targetSubmenu
        }
        if (targetModelTab !== undefined) {
            modelTab = targetModelTab
            if (targetModelTab !== 'provider') providerModelRole = targetModelTab
        }
    })
    let modelInfo = $derived(getModelInfo(activePreset.aiModel))
    let subModelInfo = $derived(getModelInfo(activePreset.subModel))
    let configuredModelIds = $derived(collectConfiguredModelIds(
        activePreset.aiModel,
        activePreset.subModel,
        activePreset.seperateModelsForAxModels,
        activePreset.seperateModels,
    ))

    let usesOllamaLocal = $derived(configuredModelIds.includes('ollama-hosted'))
    let usesOllamaCloud = $derived(configuredModelIds.includes('ollama-cloud'))

    let activeProviders = $derived(collectActiveProviders(
        modelInfo,
        subModelInfo,
        configuredModelIds,
        getModelInfo,
    ));

    let isProviderActive = (provider: LLMProvider) => activeProviders.has(provider);
    let usesGoogle = $derived(isProviderActive(LLMProvider.GoogleCloud));
    let usesVertex = $derived(isProviderActive(LLMProvider.VertexAI));
    let usesAnthropicOrAWS = $derived(isProviderActive(LLMProvider.Anthropic) || isProviderActive(LLMProvider.AWS));
    let usesOpenAI = $derived(isProviderActive(LLMProvider.OpenAI));
    let usesMistral = $derived(isProviderActive(LLMProvider.Mistral));
    let usesNovelAI = $derived(isProviderActive(LLMProvider.NovelAI));
    let usesNovelList = $derived(isProviderActive(LLMProvider.NovelList));
    let usesCohere = $derived(isProviderActive(LLMProvider.Cohere));
    let usesMancer = $derived(configuredModelIds.some((modelId) => modelId.startsWith('mancer')));
    let usesOpenRouter = $derived(configuredModelIds.includes('openrouter'));
    let usesNanoGPT = $derived(configuredModelIds.includes('nanogpt'));
    let usesReverseProxy = $derived(configuredModelIds.includes('reverse_proxy'));
    let usesHorde = $derived(configuredModelIds.some((modelId) => modelId.startsWith('horde')));
    let usesKobold = $derived(configuredModelIds.includes('kobold'));
    let usesTextGen = $derived(configuredModelIds.includes('textgen_webui'));
    let usesOoba = $derived(configuredModelIds.includes('ooba'));
    let usesCustomPlugin = $derived(activePreset.aiModel === 'custom' || activePreset.subModel === 'custom');
    let usesEcho = $derived(configuredModelIds.includes('echo_model'));

    function isProviderOpen(key: string, inUse: boolean): boolean {
        return openProviders[key] ?? inUse;
    }

    function toggleProvider(key: string, inUse: boolean) {
        const current = isProviderOpen(key, inUse);
        openProviders[key] = !current;
    }

    function toggleAllProviders() {
        const providers: Array<{ key: string; inUse: boolean }> = [
            { key: 'google', inUse: usesGoogle },
            { key: 'vertex', inUse: usesVertex },
            { key: 'openai', inUse: usesOpenAI },
            { key: 'anthropic', inUse: usesAnthropicOrAWS },
            { key: 'openrouter', inUse: usesOpenRouter },
            { key: 'nanogpt', inUse: usesNanoGPT },
            { key: 'ollama', inUse: usesOllamaLocal || usesOllamaCloud },
            { key: 'proxy', inUse: usesReverseProxy },
            { key: 'mistral', inUse: usesMistral },
            { key: 'cohere', inUse: usesCohere },
            { key: 'novelai', inUse: usesNovelAI },
            { key: 'novellist', inUse: usesNovelList },
            { key: 'mancer', inUse: usesMancer },
            { key: 'horde', inUse: usesHorde },
            { key: 'kobold', inUse: usesKobold },
            { key: 'textgen', inUse: usesTextGen },
            { key: 'ooba', inUse: usesOoba },
            { key: 'plugin', inUse: usesCustomPlugin },
            { key: 'echo', inUse: usesEcho },
        ];
        const allOpen = providers.every(p => isProviderOpen(p.key, p.inUse));
        for (const p of providers) {
            openProviders[p.key] = !allOpen;
        }
    }

    /**
     * Returns the section title for a top-level submenu.
     * 최상위 서브메뉴에 대한 섹션 제목을 반환합니다.
     *
     * @param submenuValue - Top-level submenu index. 최상위 서브메뉴 인덱스입니다.
     * @returns Section title, or an empty string for model submenus. 섹션 제목, 모델 서브메뉴이면 빈 문자열입니다.
     */
    function sectionTitleForSubmenu(submenuValue: number): string {
        if (submenuValue === 1) return m.parameters();
        if (submenuValue === 2) return m.prompt();
        if (submenuValue === 3) return m.others();
        return '';
    }

    /**
     * Returns the section title for a model tab.
     * 모델 탭에 대한 섹션 제목을 반환합니다.
     *
     * @param tab - Model tab to title. 제목을 붙일 모델 탭입니다.
     * @returns Section title for the tab. 탭의 섹션 제목입니다.
     */
    function sectionTitleForModelTab(tab: 'main' | 'sub' | 'provider'): string {
        if (tab === 'main') {
            const title = m.mainModelCardTitle();
            return title.length > 0 ? title : m.model();
        }
        if (tab === 'sub') {
            const title = m.subModelCardTitle();
            return title.length > 0 ? title : m.submodel();
        }
        return m.providerSettings();
    }

    let currentSectionTitle = $derived.by(() => {
        if (submenu === 0 || submenu === -1) return sectionTitleForModelTab(modelTab);
        return sectionTitleForSubmenu(submenu);
    });
    $effect(() => {
        const resolved = resolveClaudeThinkingType(modelInfo.flags, activePreset.thinkingType)
        if (resolved !== activePreset.thinkingType) {
            activePreset.thinkingType = resolved
        }
    });

</script>

<div class="mb-3 flex items-center justify-between">
    <div class="flex items-baseline gap-2.5">
        <h2 class="text-2xl font-bold">{m.chatBot()}</h2>
        {#if hideTabs && currentSectionTitle}
            <span class="text-base font-medium text-textcolor2">/ {currentSectionTitle}</span>
        {/if}
    </div>
</div>

{#if !hideTabs && submenu !== -1}
    <div class="flex w-full rounded-xl border border-darkborderc overflow-hidden bg-darkbg/40 p-1 gap-1 mb-4">
        <button onclick={() => {
            submenu = 0
        }} class="py-2 px-3 flex-1 rounded-lg text-xs sm:text-sm font-bold transition-colors flex items-center justify-center {submenu === 0 ? 'bg-darkbutton text-textcolor shadow-sm' : 'text-textcolor2 hover:text-textcolor'}">
            <span>{m.model()}</span>
        </button>
        <button onclick={() => {
            submenu = 1
        }} class="py-2 px-3 flex-1 rounded-lg text-xs sm:text-sm font-bold transition-colors flex items-center justify-center {submenu === 1 ? 'bg-darkbutton text-textcolor shadow-sm' : 'text-textcolor2 hover:text-textcolor'}">
            <span>{m.parameters()}</span>
        </button>
        <button onclick={() => {
            submenu = 2
        }} class="py-2 px-3 flex-1 rounded-lg text-xs sm:text-sm font-bold transition-colors flex items-center justify-center {submenu === 2 ? 'bg-darkbutton text-textcolor shadow-sm' : 'text-textcolor2 hover:text-textcolor'}">
            <span>{m.prompt()}</span>
        </button>
        <button onclick={() => {
            submenu = 3
        }} class="py-2 px-3 flex-1 rounded-lg text-xs sm:text-sm font-bold transition-colors flex items-center justify-center {submenu === 3 ? 'bg-darkbutton text-textcolor shadow-sm' : 'text-textcolor2 hover:text-textcolor'}">
            <span>{m.others()}</span>
        </button>
    </div>
{/if}

{#if submenu === 0 || submenu === -1}
    <div class="flex flex-col gap-4 mt-2">
        {#if !hideTabs}
            <div class="flex w-full rounded-xl border border-darkborderc overflow-hidden bg-darkbg/40 p-1 gap-1">
                <button
                    onclick={() => { modelTab = 'main'; providerModelRole = 'main'; }}
                    class="py-1.5 px-3 flex-1 rounded-lg text-xs sm:text-sm font-bold transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap {modelTab === 'main' ? 'bg-darkbutton text-textcolor shadow-sm' : 'text-textcolor2 hover:text-textcolor'}"
                >
                    <span>{m.mainModelCardTitle() || m.model()}</span>
                    <Help key="model" />
                </button>
                <button
                    onclick={() => { modelTab = 'sub'; providerModelRole = 'sub'; }}
                    class="py-1.5 px-3 flex-1 rounded-lg text-xs sm:text-sm font-bold transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap {modelTab === 'sub' ? 'bg-darkbutton text-textcolor shadow-sm' : 'text-textcolor2 hover:text-textcolor'}"
                >
                    <span>{m.subModelCardTitle() || m.submodel()}</span>
                    <Help key="submodel" />
                </button>
                <button
                    onclick={() => { modelTab = 'provider'; }}
                    class="py-1.5 px-3 flex-1 rounded-lg text-xs sm:text-sm font-bold transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap {modelTab === 'provider' ? 'bg-darkbutton text-textcolor shadow-sm' : 'text-textcolor2 hover:text-textcolor'}"
                >
                    <KeyIcon size={14} />
                    <span>{m.providerSettings()}</span>
                </button>
            </div>
        {/if}

        {#if modelTab === 'main'}
            <div class="flex flex-col gap-3">
                <ModelBrowser bind:value={activePreset.aiModel} />

                <div class="flex flex-col gap-2.5 pt-3 border-t border-darkborderc/60">
                    {#if !usesOllamaCloud && (modelInfo.flags.includes(LLMFlags.hasStreaming) || subModelInfo.flags.includes(LLMFlags.hasStreaming))}
                        <Check bind:check={appSettings.useStreaming} name={`Response ${m.streaming()}`} />

                        {#if appSettings.useStreaming && (modelInfo.flags.includes(LLMFlags.geminiThinking) || subModelInfo.flags.includes(LLMFlags.geminiThinking))}
                            <Check bind:check={appSettings.streamGeminiThoughts} name="Stream Gemini Thoughts" />
                        {/if}
                    {/if}

                    {#if activePreset.aiModel === 'reverse_proxy' || activePreset.subModel === 'reverse_proxy'}
                        <Check bind:check={appSettings.reverseProxyOobaMode} name={m.reverseProxyOobaMode()} />
                    {/if}

                    {#if modelInfo.provider === LLMProvider.NovelAI || subModelInfo.provider === LLMProvider.NovelAI}
                        <Check bind:check={activePreset.NAIadventure} name={m.textAdventureNAI()} />
                        <Check bind:check={activePreset.NAIappendName} name={m.appendNameNAI()} />
                    {/if}
                </div>
            </div>

        {:else if modelTab === 'sub'}
            <div class="flex flex-col gap-3">
                <div class="flex items-center justify-between pb-1">
                    <Check bind:check={activePreset.seperateModelsForAxModels} name={m.seperateModelsForAxModels()} />
                </div>

                {#if !activePreset.seperateModelsForAxModels}
                    <ModelBrowser bind:value={activePreset.subModel} blankable />
                {:else}
                    <div class="flex items-center mb-1">
                        <Check bind:check={appSettings.doNotChangeSeperateModels} name={m.doNotChangeSeperateModels()} />
                    </div>

                    <div class="flex w-full rounded-xl border border-darkborderc overflow-hidden bg-darkbg/40 p-1 gap-1">
                        <button
                            onclick={() => { auxSubTab = 'memory'; }}
                            class="py-1.5 px-3 flex-1 rounded-lg text-xs font-bold transition-colors flex items-center justify-center gap-1 {auxSubTab === 'memory' ? 'bg-darkbutton text-textcolor shadow-xs' : 'text-textcolor2 hover:text-textcolor'}"
                        >
                            <span>Memory</span>
                        </button>
                        <button
                            onclick={() => { auxSubTab = 'translate'; }}
                            class="py-1.5 px-3 flex-1 rounded-lg text-xs font-bold transition-colors flex items-center justify-center gap-1 {auxSubTab === 'translate' ? 'bg-darkbutton text-textcolor shadow-xs' : 'text-textcolor2 hover:text-textcolor'}"
                        >
                            <span>Translations</span>
                        </button>
                        <button
                            onclick={() => { auxSubTab = 'emotion'; }}
                            class="py-1.5 px-3 flex-1 rounded-lg text-xs font-bold transition-colors flex items-center justify-center gap-1 {auxSubTab === 'emotion' ? 'bg-darkbutton text-textcolor shadow-xs' : 'text-textcolor2 hover:text-textcolor'}"
                        >
                            <span>Emotion</span>
                        </button>
                        <button
                            onclick={() => { auxSubTab = 'otherAx'; }}
                            class="py-1.5 px-3 flex-1 rounded-lg text-xs font-bold transition-colors flex items-center justify-center gap-1 {auxSubTab === 'otherAx' ? 'bg-darkbutton text-textcolor shadow-xs' : 'text-textcolor2 hover:text-textcolor'}"
                        >
                            <span>OtherAux</span>
                        </button>
                    </div>

                    {#if auxSubTab === 'memory'}
                        <ModelBrowser bind:value={activePreset.seperateModels.memory} blankable />
                    {:else if auxSubTab === 'translate'}
                        <ModelBrowser bind:value={activePreset.seperateModels.translate} blankable />
                    {:else if auxSubTab === 'emotion'}
                        <ModelBrowser bind:value={activePreset.seperateModels.emotion} blankable />
                    {:else}
                        <ModelBrowser bind:value={activePreset.seperateModels.otherAx} blankable />
                    {/if}
                {/if}
            </div>

        {:else}
            <BotSettingsProviderPanel
                bind:appSettings
                bind:activePreset
                bind:providerModelRole
                bind:nanogptInputModes
                {isProviderOpen}
                {toggleProvider}
                {toggleAllProviders}
                {clearVertexToken}
                usesGoogle={usesGoogle}
                usesVertex={usesVertex}
                usesOpenAI={usesOpenAI}
                usesAnthropicOrAWS={usesAnthropicOrAWS}
                usesOpenRouter={usesOpenRouter}
                usesNanoGPT={usesNanoGPT}
                usesOllamaLocal={usesOllamaLocal}
                usesOllamaCloud={usesOllamaCloud}
                usesReverseProxy={usesReverseProxy}
                usesMistral={usesMistral}
                usesCohere={usesCohere}
                usesNovelAI={usesNovelAI}
                usesNovelList={usesNovelList}
                usesMancer={usesMancer}
                usesHorde={usesHorde}
                usesKobold={usesKobold}
                usesTextGen={usesTextGen}
                usesOoba={usesOoba}
                usesCustomPlugin={usesCustomPlugin}
                usesEcho={usesEcho}
            />
        {/if}
    </div>
{/if}

{#if submenu === 1 || submenu === -1}
    <BotSettingsParametersSection bind:appSettings bind:activePreset {modelInfo} {subModelInfo} />
{/if}

{#if submenu === 3 || submenu === -1}
    <BotSettingsOtherSection
        bind:appSettings
        bind:activePreset
        {submenu}
        {presetMeta}
        {updateActivePreset}
        onIconSaved={handlePresetIconSaved}
    />
{/if}

<BotSettingsPromptSection bind:activePreset bind:tokens {submenu} {goPromptTemplate} />
