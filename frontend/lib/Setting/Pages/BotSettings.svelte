<script lang="ts">

    import { onDestroy } from "svelte";
    import Check from "src/lib/UI/GUI/CheckInput.svelte";
    import { language } from "src/lang";
    import Help from "src/lib/Others/Help.svelte";

    import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
    import type { ProviderModelOverride } from "@risuai/protocol/domain/database.ts";
    import type { PresetFields, PresetUpdate } from "@risuai/protocol/domain/preset.ts";
    import { PRESET_SETTING_KEYS, createPresetSettings, type PresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { batchStorageNotifications, trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { customProviderStore } from "src/ts/plugins/plugins.svelte";
    import { downloadFile } from "src/ts/core/globalApi.svelte";
    import { isTauri } from "src/ts/core/platform"
    import { tokenizeAccurate, tokenizerList } from "src/ts/tokenizer/tokenizer";
    import ModelList from "src/lib/UI/ModelList.svelte";
    import DropList from "src/lib/SideBars/DropList.svelte";
    import { PlusIcon, TrashIcon, HardDriveUploadIcon, DownloadIcon, UploadIcon, KeyIcon, BotIcon, SparkleIcon, SlidersHorizontal, CpuIcon, RadioIcon, LayersIcon, ChevronDownIcon, ChevronUpIcon } from "@lucide/svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import NumberInput from "src/lib/UI/GUI/NumberInput.svelte";
    import SliderInput from "src/lib/UI/GUI/SliderInput.svelte";
    import TextAreaInput from "src/lib/UI/GUI/TextAreaInput.svelte";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import CheckInput from "src/lib/UI/GUI/CheckInput.svelte";
    import SegmentedControl from "src/lib/UI/GUI/SegmentedControl.svelte";
    import { getOpenRouterModels, toModelGridItem as orToGridItem } from "src/ts/model/openrouter";
    import { getNanoGPTModels, getNanoGPTSubscriptionModels, toModelGridItem as ngToGridItem } from "src/ts/model/nanogpt";
    import { getOllamaModels } from "src/ts/model/ollama";
    import ModelGrid from "src/lib/UI/ModelGrid.svelte";
    import NanoGPTDashboard from "src/lib/UI/NanoGPTDashboard.svelte";
    import NanoGPTProviderPicker from "src/lib/UI/NanoGPTProviderPicker.svelte";
    import type { ModelGridPinnedItem } from "src/ts/model/modelGrid";
    import { getMimeType } from "src/ts/media";
    import OobaSettings from "./OobaSettings.svelte";
    import Accordion from "src/lib/UI/Accordion.svelte";
    import OpenrouterSettings from "./OpenrouterSettings.svelte";
    import ChatFormatSettings from "./ChatFormatSettings.svelte";
    import PromptSettings from "./PromptSettings.svelte";
    import { openPresetList } from "src/ts/core/stores.svelte";
    import { selectSingleFile } from "src/ts/util/util";
    import { getModelInfo, LLMFlags, LLMFormat, LLMProvider } from "src/ts/model/modellist";
    import { resolveClaudeThinkingType } from "src/ts/model/types";
    import RegexList from "src/lib/SideBars/Scripts/RegexList.svelte";
    import SettingRenderer from "../SettingRenderer.svelte";
    import { allBasicParameterItems } from "src/ts/setting/botSettingsParamsData";
    import SeparateParametersSection from "./SeparateParametersSection.svelte";
    import AuxModelSelectors from './Model/AuxModelSelectors.svelte'
    import ModelBrowser from "src/lib/UI/Model/ModelBrowser.svelte";
    import GoogleSafetySettings from "./GoogleSafetySettings.svelte";

    const botSettingKeys = [
        "nanogptUseSubscriptionEndpoint",
        "nanogptSubUseSubscriptionEndpoint",
        "nanogptRequestModel",
        "nanogptRequestModelName",
        "nanogptProvider",
        "nanogptSubRequestModel",
        "nanogptSubRequestModelName",
        "nanogptSubProvider",
        "nanogptKey",
        "nanogptSubscriptionState",
        "useStreaming",
        "vertexAccessToken",
        "vertexAccessTokenExpires",
        "useLegacyGUI",
        "streamGeminiThoughts",
        "reverseProxyOobaMode",
        "doNotChangeSeperateModels",
        "hideApiKey",
        "google",
        "vertexClientEmail",
        "vertexPrivateKey",
        "vertexRegion",
        "openAIKey",
        "claudeAPIKey",
        "openrouterKey",
        "customTokenizer",
        "ollamaURL",
        "ollamaModel",
        "ollamaModelSource",
        "ollamaModelName",
        "ollamaSubModel",
        "ollamaSubModelName",
        "ollamaInputMode",
        "ollamaCloudModel",
        "ollamaCloudModelName",
        "ollamaCloudSubModel",
        "ollamaCloudSubModelName",
        "ollamaApiKey",
        "ollamaRequestFormat",
        "ollamaThinkingMode",
        "mistralKey",
        "cohereAPIKey",
        "novelai",
        "novellistAPI",
        "mancerHeader",
        "hordeConfig",
        "echoMessage",
        "echoDelay",
        "additionalParams",
    ] as const satisfies readonly (keyof SettingFields)[];

    type BotSettingKey = typeof botSettingKeys[number];
    type BotSettings = Omit<
        Pick<SettingFields, BotSettingKey>,
        "mistralKey" | "echoMessage" | "echoDelay"
    > & {
        mistralKey: string;
        echoMessage: string;
        echoDelay: number;
    };

    const overrideRoles = ["memory", "emotion", "translate", "otherAx"] as const;
    type OverrideRole = typeof overrideRoles[number];
    type NormalizedProviderOverride = {
        ollamaModel: string;
        ollamaModelName: string;
        ollamaCloudModel: string;
        ollamaCloudModelName: string;
        openrouterRequestModel: string;
        customProxyRequestModel: string;
        nanogptRequestModel: string;
        nanogptRequestModelName: string;
        nanogptProvider: string;
        nanogptUseSubscriptionEndpoint?: boolean;
    };
    type BotPresetSettings = Omit<PresetSettings, "providerModelOverrides"> & {
        providerModelOverrides: Record<OverrideRole, NormalizedProviderOverride>;
    };

    /**
     * Normalizes a provider model override so template bindings always have string values.
     * 템플릿 바인딩이 항상 문자열 값을 갖도록 프로바이더 모델 재정의를 정규화합니다.
     *
     * @param override - Stored override that may omit string fields. 문자열 필드가 생략될 수 있는 저장된 재정의입니다.
     * @returns Override with all bound string fields defined. 바인딩된 모든 문자열 필드가 정의된 재정의입니다.
     */
    function normalizeProviderOverride(override?: ProviderModelOverride): NormalizedProviderOverride {
        return {
            ollamaModel: override?.ollamaModel ?? "",
            ollamaModelName: override?.ollamaModelName ?? "",
            ollamaCloudModel: override?.ollamaCloudModel ?? "",
            ollamaCloudModelName: override?.ollamaCloudModelName ?? "",
            openrouterRequestModel: override?.openrouterRequestModel ?? "",
            customProxyRequestModel: override?.customProxyRequestModel ?? "",
            nanogptRequestModel: override?.nanogptRequestModel ?? "",
            nanogptRequestModelName: override?.nanogptRequestModelName ?? "",
            nanogptProvider: override?.nanogptProvider ?? "",
            nanogptUseSubscriptionEndpoint: override?.nanogptUseSubscriptionEndpoint,
        };
    }

    /**
     * Normalizes loaded preset settings for safe two-way template bindings.
     * 안전한 양방향 템플릿 바인딩을 위해 로드된 프리셋 설정을 정규화합니다.
     *
     * @param settings - Raw preset settings loaded from SQL storage. SQL 저장소에서 로드한 원시 프리셋 설정입니다.
     * @returns Preset settings with normalized provider overrides. 프로바이더 재정의가 정규화된 프리셋 설정입니다.
     */
    function normalizePresetSettings(settings: PresetSettings): BotPresetSettings {
        return {
            ...settings,
            providerModelOverrides: {
                memory: normalizeProviderOverride(settings.providerModelOverrides.memory),
                emotion: normalizeProviderOverride(settings.providerModelOverrides.emotion),
                translate: normalizeProviderOverride(settings.providerModelOverrides.translate),
                otherAx: normalizeProviderOverride(settings.providerModelOverrides.otherAx),
            },
        };
    }

    /**
     * Creates fresh default values for the settings displayed by this page.
     * 이 페이지에 표시되는 설정의 새 기본값을 생성합니다.
     *
     * @returns Default bot settings values. 기본 봇 설정 값입니다.
     */
    function createBotSettingsDefaults(): BotSettings {
        return {
            nanogptUseSubscriptionEndpoint: false,
            nanogptSubUseSubscriptionEndpoint: false,
            nanogptRequestModel: "",
            nanogptRequestModelName: "",
            nanogptProvider: "",
            nanogptSubRequestModel: "",
            nanogptSubRequestModelName: "",
            nanogptSubProvider: "",
            nanogptKey: "",
            nanogptSubscriptionState: "",
            useStreaming: false,
            vertexAccessToken: "",
            vertexAccessTokenExpires: 0,
            useLegacyGUI: false,
            streamGeminiThoughts: false,
            reverseProxyOobaMode: false,
            doNotChangeSeperateModels: false,
            hideApiKey: false,
            google: { accessToken: "", projectId: "" },
            vertexClientEmail: "",
            vertexPrivateKey: "",
            vertexRegion: "",
            openAIKey: "",
            claudeAPIKey: "",
            openrouterKey: "",
            customTokenizer: "",
            ollamaURL: "",
            ollamaModel: "",
            ollamaModelSource: "local",
            ollamaModelName: "",
            ollamaSubModel: "",
            ollamaSubModelName: "",
            ollamaInputMode: "list",
            ollamaCloudModel: "",
            ollamaCloudModelName: "",
            ollamaCloudSubModel: "",
            ollamaCloudSubModelName: "",
            ollamaApiKey: "",
            ollamaRequestFormat: LLMFormat.Ollama,
            ollamaThinkingMode: "auto",
            mistralKey: "",
            cohereAPIKey: "",
            novelai: { token: "", model: "" },
            novellistAPI: "",
            mancerHeader: "",
            hordeConfig: { apiKey: "", model: "", softPrompt: "" },
            echoMessage: "",
            echoDelay: 0,
            additionalParams: [],
        };
    }

    const ALL_PRESET_READ_KEYS: [keyof PresetFields, ...(keyof PresetFields)[]] = [
        "id",
        "position",
        "name",
        "image",
        ...PRESET_SETTING_KEYS,
    ];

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
    let lastSettingsSnapshot = "";
    let settingsSaveTimer: ReturnType<typeof setTimeout> | null = null;
    const pendingSettingKeys = new Set<BotSettingKey>();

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
        lastSettingsSnapshot = JSON.stringify($state.snapshot(normalized));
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
        const serialized = JSON.stringify(appSettings);
        if (serialized === lastSettingsSnapshot) return;
        const previous = JSON.parse(lastSettingsSnapshot) as Record<string, unknown>;
        lastSettingsSnapshot = serialized;
        for (const key of botSettingKeys) {
            if (JSON.stringify(previous[key]) !== JSON.stringify(appSettings[key])) {
                pendingSettingKeys.add(key);
            }
        }
        if (pendingSettingKeys.size === 0) return;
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
                name: raw.name ?? "",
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
    let lastPresetSnapshot = "";
    let presetSaveTimer: ReturnType<typeof setTimeout> | null = null;
    const pendingPresetKeys = new Set<keyof PresetUpdate>();

    $effect(() => {
        if (presetInitialized) return;
        const data = activePresetQuery.data;
        if (!data) return;
        const normalized = normalizePresetSettings(data.settings);
        activePreset = normalized;
        activePresetMeta = { id: data.id, name: data.name, image: data.image };
        lastPresetSnapshot = JSON.stringify({
            ...$state.snapshot(normalized),
            name: data.name,
            image: data.image,
        });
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
        const current = {
            ...$state.snapshot(activePreset),
            name: activePresetMeta.name,
            image: activePresetMeta.image,
        } as Record<string, unknown>;
        const patch: PresetUpdate = {};
        for (const key of keys) {
            Object.assign(patch, { [key]: current[key] });
        }
        void updateActivePreset(patch);
    }

    $effect(() => {
        if (!presetInitialized) return;
        const snapshot = $state.snapshot(activePreset);
        const currentPatch = {
            ...snapshot,
            name: activePresetMeta.name,
            image: activePresetMeta.image,
        };
        const serialized = JSON.stringify(currentPatch);
        if (serialized === lastPresetSnapshot) return;
        const previous = JSON.parse(lastPresetSnapshot) as Record<string, unknown>;
        lastPresetSnapshot = serialized;
        for (const key of Object.keys(currentPatch) as Array<keyof typeof currentPatch>) {
            if (JSON.stringify(previous[key]) !== JSON.stringify(currentPatch[key])) {
                pendingPresetKeys.add(key);
            }
        }
        if (pendingPresetKeys.size === 0) return;
        if (presetSaveTimer) clearTimeout(presetSaveTimer);
        presetSaveTimer = setTimeout(flushPresetSave, 150);
    });

    onDestroy(() => {
        flushSettingsSave();
        flushPresetSave();
    });

    let modelTab = $state<'main' | 'sub' | 'provider'>('main');
    let providerModelRole = $state<'main' | 'sub' | 'memory' | 'translate' | 'emotion' | 'otherAx'>('main');
    let auxSubTab = $state<'memory' | 'translate' | 'emotion' | 'otherAx'>('memory');
    let openProviders = $state<Record<string, boolean>>({});

    const featureRoles = ['memory', 'translate', 'emotion', 'otherAx'] as const;
    type FeatureRole = typeof featureRoles[number];
    let isFeatureRole = $derived(featureRoles.includes(providerModelRole as FeatureRole));
    let currentOverride = $derived(
        isFeatureRole
            ? activePreset.providerModelOverrides[providerModelRole as FeatureRole]
            : undefined
    );

    $effect(() => {
        if (activePreset.seperateModelsForAxModels) {
            if (providerModelRole === 'sub') providerModelRole = auxSubTab
        } else if (isFeatureRole) {
            providerModelRole = 'sub'
        }
    })

    const openrouterPinnedItems: ModelGridPinnedItem[] = [
        { id: 'risu/free',       displayName: 'Free Auto',       providerName: 'Risu'       },
        { id: 'openrouter/auto', displayName: 'OpenRouter Auto', providerName: 'OpenRouter' },
    ]

    type ProviderRole = 'main' | 'sub' | FeatureRole;

    function getEffectiveNanoGPTSubscription(role: ProviderRole): boolean {
        if (role === 'main') return appSettings.nanogptUseSubscriptionEndpoint
        if (role === 'sub') return appSettings.nanogptSubUseSubscriptionEndpoint
        return activePreset.providerModelOverrides[role].nanogptUseSubscriptionEndpoint
            ?? appSettings.nanogptSubUseSubscriptionEndpoint
    }

    function clearNanoGPTSelection(role: ProviderRole) {
        if (role === 'main') {
            appSettings.nanogptRequestModel = ''
            appSettings.nanogptRequestModelName = ''
            appSettings.nanogptProvider = ''
        } else if (role === 'sub') {
            appSettings.nanogptSubRequestModel = ''
            appSettings.nanogptSubRequestModelName = ''
            appSettings.nanogptSubProvider = ''
        } else {
            const override = activePreset.providerModelOverrides[role]
            override.nanogptRequestModel = ''
            override.nanogptRequestModelName = ''
            override.nanogptProvider = ''
        }
    }

    function setFeatureNanoGPTSubscription(role: FeatureRole, enabled: boolean) {
        activePreset.providerModelOverrides[role].nanogptUseSubscriptionEndpoint = enabled
        clearNanoGPTSelection(role)
    }

    function initialNanoGPTInputMode(role: ProviderRole): 'list' | 'manual' {
        const model = role === 'main'
            ? appSettings.nanogptRequestModel
            : role === 'sub'
                ? appSettings.nanogptSubRequestModel
                : activePreset.providerModelOverrides[role].nanogptRequestModel
        const modelName = role === 'main'
            ? appSettings.nanogptRequestModelName
            : role === 'sub'
                ? appSettings.nanogptSubRequestModelName
                : activePreset.providerModelOverrides[role].nanogptRequestModelName
        return model && !modelName ? 'manual' : 'list'
    }

    let nanogptInputModes = $state<Record<ProviderRole, 'list' | 'manual'>>({
        main: initialNanoGPTInputMode('main'),
        sub: initialNanoGPTInputMode('sub'),
        memory: initialNanoGPTInputMode('memory'),
        translate: initialNanoGPTInputMode('translate'),
        emotion: initialNanoGPTInputMode('emotion'),
        otherAx: initialNanoGPTInputMode('otherAx'),
    })
    let nanogptInputModesInitialized = $state(false)
    $effect(() => {
        if (nanogptInputModesInitialized || !settingsInitialized || !presetInitialized) return
        nanogptInputModesInitialized = true
        nanogptInputModes = {
            main: initialNanoGPTInputMode('main'),
            sub: initialNanoGPTInputMode('sub'),
            memory: initialNanoGPTInputMode('memory'),
            translate: initialNanoGPTInputMode('translate'),
            emotion: initialNanoGPTInputMode('emotion'),
            otherAx: initialNanoGPTInputMode('otherAx'),
        }
    })

    function getNanoGPTInputMode(): 'list' | 'manual' {
        return nanogptInputModes[providerModelRole] ?? 'list'
    }

    function changeNanoGPTInputMode(value: string | number) {
        if (value !== 'list' && value !== 'manual') return
        if (value === getNanoGPTInputMode()) return
        nanogptInputModes[providerModelRole] = value
        clearNanoGPTSelection(providerModelRole)
    }

    let previousNanoGPTSubscriptionMode = $state({
        main: appSettings.nanogptUseSubscriptionEndpoint,
        sub: appSettings.nanogptSubUseSubscriptionEndpoint,
    })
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
            clearNanoGPTSelection('main')
        }
        const sub = appSettings.nanogptSubUseSubscriptionEndpoint
        if (sub !== previousNanoGPTSubscriptionMode.sub) {
            previousNanoGPTSubscriptionMode.sub = sub
            clearNanoGPTSelection('sub')
            for (const role of featureRoles) {
                if (activePreset.providerModelOverrides[role].nanogptUseSubscriptionEndpoint === undefined) {
                    clearNanoGPTSelection(role)
                }
            }
        }
    })

    let previousNanoGPTKey = $state(appSettings.nanogptKey)
    $effect(() => {
        const key = appSettings.nanogptKey
        if (previousNanoGPTKey && !key) {
            appSettings.nanogptUseSubscriptionEndpoint = false
            appSettings.nanogptSubUseSubscriptionEndpoint = false
            appSettings.nanogptSubscriptionState = ''
            clearNanoGPTSelection('main')
            clearNanoGPTSelection('sub')
            for (const role of featureRoles) {
                delete activePreset.providerModelOverrides[role].nanogptUseSubscriptionEndpoint
                clearNanoGPTSelection(role)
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

    async function loadTokenize(){
        tokens.mainPrompt = await tokenizeAccurate(activePreset.mainPrompt, true)
        tokens.jailbreak = await tokenizeAccurate(activePreset.jailbreak, true)
        tokens.globalNote = await tokenizeAccurate(activePreset.globalNote, true)
    }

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
    let configuredModelIds = $derived.by(() => {
        const ids = [activePreset.aiModel, activePreset.subModel]
        if (activePreset.seperateModelsForAxModels) {
            for (const key of ['memory', 'translate', 'emotion', 'otherAx'] as const) {
                const modelId = activePreset.seperateModels[key]
                if (modelId) ids.push(modelId)
            }
        }
        return ids
    })

    let usesOllamaLocal = $derived(configuredModelIds.includes('ollama-hosted'))
    let usesOllamaCloud = $derived(configuredModelIds.includes('ollama-cloud'))

    let activeProviders = $derived.by(() => {
        const set = new Set<LLMProvider>();
        if (modelInfo?.provider !== undefined) set.add(modelInfo.provider);
        if (subModelInfo?.provider !== undefined) set.add(subModelInfo.provider);
        if (activePreset.seperateModelsForAxModels) {
            for (const key of ['memory', 'translate', 'emotion', 'otherAx'] as const) {
                const mId = activePreset.seperateModels[key];
                if (mId) {
                    const info = getModelInfo(mId);
                    if (info?.provider !== undefined) set.add(info.provider);
                }
            }
        }
        return set;
    });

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

    let hasAnyProviderSettings = $derived(
        usesGoogle || usesVertex || usesAnthropicOrAWS || usesOpenAI || usesMistral ||
        usesNovelAI || usesNovelList || usesCohere || usesMancer || usesOpenRouter ||
        usesNanoGPT || usesReverseProxy || usesHorde || usesKobold || usesTextGen ||
        usesOoba || usesCustomPlugin || usesEcho || usesOllamaLocal || usesOllamaCloud ||
        !!modelInfo?.keyIdentifier || !!subModelInfo?.keyIdentifier
    );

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
    let currentSectionTitle = $derived.by(() => {
        if (submenu === 1) return language.parameters;
        if (submenu === 2) return language.prompt;
        if (submenu === 3) return language.others;
        if (submenu === 0 || submenu === -1) {
            if (modelTab === 'main') return language.mainModelCardTitle || language.model;
            if (modelTab === 'sub') return language.subModelCardTitle || language.submodel;
            if (modelTab === 'provider') return language.providerSettings || "API & Providers";
        }
        return '';
    });
    $effect(() => {
        const resolved = resolveClaudeThinkingType(modelInfo.flags, activePreset.thinkingType)
        if (resolved !== activePreset.thinkingType) {
            activePreset.thinkingType = resolved
        }
    });

</script>

{#snippet providerRoleSelector(providerName: string)}
    <span class="text-xs text-textcolor2">{providerName} {language.model}</span>
    {#if activePreset.seperateModelsForAxModels}
        <div class="flex flex-wrap gap-1">
            <SegmentedControl
                bind:value={providerModelRole}
                options={[
                    { value: 'main', label: language.mainModelCardTitle || language.model },
                    { value: 'memory', label: 'Memory' },
                    { value: 'translate', label: 'Translate' },
                    { value: 'emotion', label: 'Emotion' },
                    { value: 'otherAx', label: 'OtherAux' },
                ]}
                size="md"
            />
        </div>
    {:else}
        <SegmentedControl
            bind:value={providerModelRole}
            options={[
                { value: 'main', label: language.mainModelCardTitle || language.model },
                { value: 'sub', label: language.subModelCardTitle || language.submodel }
            ]}
            size="md"
        />
    {/if}
{/snippet}

<div class="mb-3 flex items-center justify-between">
    <div class="flex items-baseline gap-2.5">
        <h2 class="text-2xl font-bold">{language.chatBot}</h2>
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
            <span>{language.model}</span>
        </button>
        <button onclick={() => {
            submenu = 1
        }} class="py-2 px-3 flex-1 rounded-lg text-xs sm:text-sm font-bold transition-colors flex items-center justify-center {submenu === 1 ? 'bg-darkbutton text-textcolor shadow-sm' : 'text-textcolor2 hover:text-textcolor'}">
            <span>{language.parameters}</span>
        </button>
        <button onclick={() => {
            submenu = 2
        }} class="py-2 px-3 flex-1 rounded-lg text-xs sm:text-sm font-bold transition-colors flex items-center justify-center {submenu === 2 ? 'bg-darkbutton text-textcolor shadow-sm' : 'text-textcolor2 hover:text-textcolor'}">
            <span>{language.prompt}</span>
        </button>
        <button onclick={() => {
            submenu = 3
        }} class="py-2 px-3 flex-1 rounded-lg text-xs sm:text-sm font-bold transition-colors flex items-center justify-center {submenu === 3 ? 'bg-darkbutton text-textcolor shadow-sm' : 'text-textcolor2 hover:text-textcolor'}">
            <span>{language.others}</span>
        </button>
    </div>
{/if}

{#if submenu === 0 || submenu === -1}
    <div class="flex flex-col gap-4 mt-2">
        {#if !hideTabs}
            <!-- Submenu 0 Tabs: Main Model vs Auxiliary Model vs Provider Credentials (Slim Single Line) -->
            <div class="flex w-full rounded-xl border border-darkborderc overflow-hidden bg-darkbg/40 p-1 gap-1">
                <button
                    onclick={() => { modelTab = 'main'; providerModelRole = 'main'; }}
                    class="py-1.5 px-3 flex-1 rounded-lg text-xs sm:text-sm font-bold transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap {modelTab === 'main' ? 'bg-darkbutton text-textcolor shadow-sm' : 'text-textcolor2 hover:text-textcolor'}"
                >
                    <span>{language.mainModelCardTitle || language.model}</span>
                    <Help key="model" />
                </button>
                <button
                    onclick={() => { modelTab = 'sub'; providerModelRole = 'sub'; }}
                    class="py-1.5 px-3 flex-1 rounded-lg text-xs sm:text-sm font-bold transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap {modelTab === 'sub' ? 'bg-darkbutton text-textcolor shadow-sm' : 'text-textcolor2 hover:text-textcolor'}"
                >
                    <span>{language.subModelCardTitle || language.submodel}</span>
                    <Help key="submodel" />
                </button>
                <button
                    onclick={() => { modelTab = 'provider'; }}
                    class="py-1.5 px-3 flex-1 rounded-lg text-xs sm:text-sm font-bold transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap {modelTab === 'provider' ? 'bg-darkbutton text-textcolor shadow-sm' : 'text-textcolor2 hover:text-textcolor'}"
                >
                    <KeyIcon size={14} />
                    <span>{language.providerSettings || "API & Providers"}</span>
                </button>
            </div>
        {/if}

        {#if modelTab === 'main'}
            <!-- Main Model Inline Browser & Quick Options -->
            <div class="flex flex-col gap-3">
                <ModelBrowser bind:value={activePreset.aiModel} />

                <!-- Main Model Options (Bottom) -->
                <div class="flex flex-col gap-2.5 pt-3 border-t border-darkborderc/60">
                    {#if !usesOllamaCloud && (modelInfo.flags.includes(LLMFlags.hasStreaming) || subModelInfo.flags.includes(LLMFlags.hasStreaming))}
                        <Check bind:check={appSettings.useStreaming} name={`Response ${language.streaming}`} />

                        {#if appSettings.useStreaming && (modelInfo.flags.includes(LLMFlags.geminiThinking) || subModelInfo.flags.includes(LLMFlags.geminiThinking))}
                            <Check bind:check={appSettings.streamGeminiThoughts} name={`Stream Gemini Thoughts`} />
                        {/if}
                    {/if}

                    {#if activePreset.aiModel === 'reverse_proxy' || activePreset.subModel === 'reverse_proxy'}
                        <Check bind:check={appSettings.reverseProxyOobaMode} name={`${language.reverseProxyOobaMode}`} />
                    {/if}

                    {#if modelInfo.provider === LLMProvider.NovelAI || subModelInfo.provider === LLMProvider.NovelAI}
                        <Check bind:check={activePreset.NAIadventure} name={language.textAdventureNAI} />
                        <Check bind:check={activePreset.NAIappendName} name={language.appendNameNAI} />
                    {/if}
                </div>
            </div>

        {:else if modelTab === 'sub'}
            <!-- Auxiliary Model Section -->
            <div class="flex flex-col gap-3">
                <div class="flex items-center justify-between pb-1">
                    <Check bind:check={activePreset.seperateModelsForAxModels} name={language.seperateModelsForAxModels} />
                </div>

                {#if !activePreset.seperateModelsForAxModels}
                    <ModelBrowser bind:value={activePreset.subModel} blankable />
                {:else}
                    <div class="flex items-center mb-1">
                        <Check bind:check={appSettings.doNotChangeSeperateModels} name={language.doNotChangeSeperateModels} />
                    </div>

                    <!-- Aux feature sub-tabs -->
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

                    <!-- Inline Browser for current aux sub-tab -->
                    {#if auxSubTab === 'memory'}
                        <ModelBrowser bind:value={activePreset.seperateModels.memory} blankable />
                    {:else if auxSubTab === 'translate'}
                        <ModelBrowser bind:value={activePreset.seperateModels.translate} blankable />
                    {:else if auxSubTab === 'emotion'}
                        <ModelBrowser bind:value={activePreset.seperateModels.emotion} blankable />
                    {:else if auxSubTab === 'otherAx'}
                        <ModelBrowser bind:value={activePreset.seperateModels.otherAx} blankable />
                    {/if}
                {/if}
            </div>

        {:else if modelTab === 'provider'}
            <!-- Dedicated Provider Credentials & Settings Section (Collapsible Accordions) -->
            <div class="flex flex-col gap-3">
                <!-- Accordion Global Actions -->
                <div class="flex items-center justify-between pb-1 border-b border-darkborderc/60 text-xs">
                    <span class="text-textcolor2 font-medium">Click any provider to configure its API Key & options</span>
                    <div class="flex items-center gap-2">
                        <button
                            class="px-2 py-1 rounded bg-darkbutton hover:bg-darkbutton/80 text-textcolor text-xs font-medium cursor-pointer"
                            onclick={toggleAllProviders}
                        >
                            Toggle All
                        </button>
                    </div>
                </div>

                <div class="grid grid-cols-1 lg:grid-cols-2 gap-3 items-start">
                    <!-- Google AI Studio -->
                    <div class="rounded-xl border border-darkborderc overflow-hidden bg-darkbg/25 transition-all">
                        <button
                            class="w-full px-3.5 py-2.5 flex items-center justify-between hover:bg-darkbutton/40 transition-colors text-left cursor-pointer"
                            onclick={() => toggleProvider('google', usesGoogle)}
                        >
                            <div class="flex items-center gap-2">
                                <span class="font-bold text-sm text-textcolor">Google AI Studio</span>
                                {#if usesGoogle}
                                    <span class="px-1.5 py-0.2 rounded text-[10px] font-bold bg-selected text-textcolor">In Use</span>
                                {/if}
                            </div>
                            <span class="text-textcolor2">
                                {#if isProviderOpen('google', usesGoogle)}<ChevronUpIcon size={16} />{:else}<ChevronDownIcon size={16} />{/if}
                            </span>
                        </button>
                        {#if isProviderOpen('google', usesGoogle)}
                            <div class="px-3.5 pb-3.5 pt-1 border-t border-darkborderc/40 flex flex-col gap-2">
                                <span class="text-xs text-textcolor2">API Key</span>
                                <TextInput marginBottom={false} size={"sm"} placeholder="AIza..." hideText={appSettings.hideApiKey} bind:value={appSettings.google.accessToken} />
                                <GoogleSafetySettings />
                            </div>
                        {/if}
                    </div>

                    <!-- Google Cloud Vertex AI -->
                    <div class="rounded-xl border border-darkborderc overflow-hidden bg-darkbg/25 transition-all">
                        <button
                            class="w-full px-3.5 py-2.5 flex items-center justify-between hover:bg-darkbutton/40 transition-colors text-left cursor-pointer"
                            onclick={() => toggleProvider('vertex', usesVertex)}
                        >
                            <div class="flex items-center gap-2">
                                <span class="font-bold text-sm text-textcolor">Google Cloud Vertex AI</span>
                                {#if usesVertex}
                                    <span class="px-1.5 py-0.2 rounded text-[10px] font-bold bg-selected text-textcolor">In Use</span>
                                {/if}
                            </div>
                            <span class="text-textcolor2">
                                {#if isProviderOpen('vertex', usesVertex)}<ChevronUpIcon size={16} />{:else}<ChevronDownIcon size={16} />{/if}
                            </span>
                        </button>
                        {#if isProviderOpen('vertex', usesVertex)}
                            <div class="px-3.5 pb-3.5 pt-1 border-t border-darkborderc/40 flex flex-col gap-2">
                                <span class="text-xs text-textcolor2">Project ID</span>
                                <TextInput marginBottom={false} size={"sm"} placeholder="..." bind:value={appSettings.google.projectId} oninput={clearVertexToken} />

                                <span class="text-xs text-textcolor2">Vertex Client Email</span>
                                <TextInput marginBottom={false} size={"sm"} placeholder="..." bind:value={appSettings.vertexClientEmail} oninput={clearVertexToken} />

                                <span class="text-xs text-textcolor2">Vertex Private Key</span>
                                <TextInput marginBottom={false} size={"sm"} placeholder="..." hideText={appSettings.hideApiKey} bind:value={appSettings.vertexPrivateKey} oninput={clearVertexToken} />

                                <span class="text-xs text-textcolor2">Region</span>
                                <SelectInput value={appSettings.vertexRegion} onchange={(e) => {
                                    appSettings.vertexRegion = e.currentTarget.value;
                                    clearVertexToken();
                                }}>
                                    <OptionInput value={'global'}>global</OptionInput>
                                    <OptionInput value={'us-central1'}>us-central1</OptionInput>
                                    <OptionInput value={'us-west1'}>us-west1</OptionInput>
                                </SelectInput>
                                <GoogleSafetySettings />
                            </div>
                        {/if}
                    </div>

                    <!-- OpenAI -->
                    <div class="rounded-xl border border-darkborderc overflow-hidden bg-darkbg/25 transition-all">
                        <button
                            class="w-full px-3.5 py-2.5 flex items-center justify-between hover:bg-darkbutton/40 transition-colors text-left cursor-pointer"
                            onclick={() => toggleProvider('openai', usesOpenAI)}
                        >
                            <div class="flex items-center gap-2">
                                <span class="font-bold text-sm text-textcolor">OpenAI</span>
                                {#if usesOpenAI}
                                    <span class="px-1.5 py-0.2 rounded text-[10px] font-bold bg-selected text-textcolor">In Use</span>
                                {/if}
                            </div>
                            <span class="text-textcolor2">
                                {#if isProviderOpen('openai', usesOpenAI)}<ChevronUpIcon size={16} />{:else}<ChevronDownIcon size={16} />{/if}
                            </span>
                        </button>
                        {#if isProviderOpen('openai', usesOpenAI)}
                            <div class="px-3.5 pb-3.5 pt-1 border-t border-darkborderc/40 flex flex-col gap-2">
                                <span class="text-xs text-textcolor2">OpenAI {language.apiKey} <Help key="oaiapikey"/></span>
                                <TextInput hideText={appSettings.hideApiKey} marginBottom={false} size={"sm"} bind:value={appSettings.openAIKey} placeholder="sk-..." />
                            </div>
                        {/if}
                    </div>

                    <!-- Anthropic Claude / AWS Bedrock -->
                    <div class="rounded-xl border border-darkborderc overflow-hidden bg-darkbg/25 transition-all">
                        <button
                            class="w-full px-3.5 py-2.5 flex items-center justify-between hover:bg-darkbutton/40 transition-colors text-left cursor-pointer"
                            onclick={() => toggleProvider('anthropic', usesAnthropicOrAWS)}
                        >
                            <div class="flex items-center gap-2">
                                <span class="font-bold text-sm text-textcolor">Anthropic Claude</span>
                                {#if usesAnthropicOrAWS}
                                    <span class="px-1.5 py-0.2 rounded text-[10px] font-bold bg-selected text-textcolor">In Use</span>
                                {/if}
                            </div>
                            <span class="text-textcolor2">
                                {#if isProviderOpen('anthropic', usesAnthropicOrAWS)}<ChevronUpIcon size={16} />{:else}<ChevronDownIcon size={16} />{/if}
                            </span>
                        </button>
                        {#if isProviderOpen('anthropic', usesAnthropicOrAWS)}
                            <div class="px-3.5 pb-3.5 pt-1 border-t border-darkborderc/40 flex flex-col gap-2">
                                <span class="text-xs text-textcolor2">Claude {language.apiKey}</span>
                                <TextInput hideText={appSettings.hideApiKey} marginBottom={false} size={"sm"} placeholder="sk-ant-..." bind:value={appSettings.claudeAPIKey} />
                            </div>
                        {/if}
                    </div>

                    <!-- OpenRouter -->
                    <div class="rounded-xl border border-darkborderc overflow-hidden bg-darkbg/25 transition-all">
                        <button
                            class="w-full px-3.5 py-2.5 flex items-center justify-between hover:bg-darkbutton/40 transition-colors text-left cursor-pointer"
                            onclick={() => toggleProvider('openrouter', usesOpenRouter)}
                        >
                            <div class="flex items-center gap-2">
                                <span class="font-bold text-sm text-textcolor">OpenRouter</span>
                                {#if usesOpenRouter}
                                    <span class="px-1.5 py-0.2 rounded text-[10px] font-bold bg-selected text-textcolor">In Use</span>
                                {/if}
                            </div>
                            <span class="text-textcolor2">
                                {#if isProviderOpen('openrouter', usesOpenRouter)}<ChevronUpIcon size={16} />{:else}<ChevronDownIcon size={16} />{/if}
                            </span>
                        </button>
                        {#if isProviderOpen('openrouter', usesOpenRouter)}
                            <div class="px-3.5 pb-3.5 pt-1 border-t border-darkborderc/40 flex flex-col gap-2">
                                {@render providerRoleSelector('OpenRouter')}

                                <span class="text-xs text-textcolor2">OpenRouter {language.apiKey}</span>
                                <TextInput hideText={appSettings.hideApiKey} marginBottom={false} size={"sm"} bind:value={appSettings.openrouterKey} />

                                <span class="text-xs text-textcolor2 mt-1">{language.tokenizer}</span>
                                <SelectInput bind:value={appSettings.customTokenizer}>
                                    {#each tokenizerList as entry}
                                        <OptionInput value={entry[0]}>{entry[1]}</OptionInput>
                                    {/each}
                                </SelectInput>

                                <span class="text-xs text-textcolor2 mt-1">OpenRouter {language.model}</span>
                                {#await getOpenRouterModels()}
                                    {#if providerModelRole === 'main'}
                                        <ModelGrid bind:value={activePreset.openrouterRequestModel} pinnedItems={openrouterPinnedItems} loading={true} />
                                    {:else if isFeatureRole && currentOverride}
                                        <ModelGrid bind:value={currentOverride.openrouterRequestModel} pinnedItems={openrouterPinnedItems} loading={true} />
                                    {:else}
                                        <ModelGrid bind:value={activePreset.openrouterSubRequestModel} pinnedItems={openrouterPinnedItems} loading={true} />
                                    {/if}
                                {:then m}
                                    {#if providerModelRole === 'main'}
                                        <ModelGrid bind:value={activePreset.openrouterRequestModel} items={(m ?? []).map(orToGridItem)} pinnedItems={openrouterPinnedItems} />
                                    {:else if isFeatureRole && currentOverride}
                                        <ModelGrid bind:value={currentOverride.openrouterRequestModel} items={(m ?? []).map(orToGridItem)} pinnedItems={openrouterPinnedItems} />
                                    {:else}
                                        <ModelGrid bind:value={activePreset.openrouterSubRequestModel} items={(m ?? []).map(orToGridItem)} pinnedItems={openrouterPinnedItems} />
                                    {/if}
                                {/await}
                            </div>
                        {/if}
                    </div>

                    <!-- NanoGPT -->
                    <div class="rounded-xl border border-darkborderc overflow-hidden bg-darkbg/25 transition-all">
                        <button
                            class="w-full px-3.5 py-2.5 flex items-center justify-between hover:bg-darkbutton/40 transition-colors text-left cursor-pointer"
                            onclick={() => toggleProvider('nanogpt', usesNanoGPT)}
                        >
                            <div class="flex items-center gap-2">
                                <span class="font-bold text-sm text-textcolor">NanoGPT</span>
                                {#if usesNanoGPT}
                                    <span class="px-1.5 py-0.2 rounded text-[10px] font-bold bg-selected text-textcolor">In Use</span>
                                {/if}
                            </div>
                            <span class="text-textcolor2">
                                {#if isProviderOpen('nanogpt', usesNanoGPT)}<ChevronUpIcon size={16} />{:else}<ChevronDownIcon size={16} />{/if}
                            </span>
                        </button>
                        {#if isProviderOpen('nanogpt', usesNanoGPT)}
                            <div class="px-3.5 pb-3.5 pt-1 border-t border-darkborderc/40 flex flex-col gap-2">
                                {@render providerRoleSelector('NanoGPT')}

                                <span class="text-xs text-textcolor2">NanoGPT {language.apiKey}</span>
                                <TextInput hideText={appSettings.hideApiKey} marginBottom={false} size={"sm"} bind:value={appSettings.nanogptKey} />

                                <NanoGPTDashboard apiKey={appSettings.nanogptKey} />

                                {#if appSettings.nanogptSubscriptionState === 'active' || appSettings.nanogptSubscriptionState === 'grace'}
                                    <div class="flex items-center">
                                        {#if providerModelRole === 'main'}
                                            <CheckInput bind:check={appSettings.nanogptUseSubscriptionEndpoint} name={language.nanoGPTUseSubscriptionEndpoint} />
                                        {:else if isFeatureRole && currentOverride}
                                            <CheckInput
                                                check={getEffectiveNanoGPTSubscription(providerModelRole)}
                                                onChange={(check) => setFeatureNanoGPTSubscription(providerModelRole as FeatureRole, check)}
                                                name={language.nanoGPTUseSubscriptionEndpoint}
                                            />
                                        {:else}
                                            <CheckInput bind:check={appSettings.nanogptSubUseSubscriptionEndpoint} name={language.nanoGPTUseSubscriptionEndpoint} />
                                        {/if}
                                    </div>
                                {/if}

                                <span class="text-xs text-textcolor2 mt-1">NanoGPT {language.model}</span>
                                <SegmentedControl
                                    value={getNanoGPTInputMode()}
                                    onchange={changeNanoGPTInputMode}
                                    options={[
                                        { value: 'list', label: language.nanoGPTSelectFromList || 'Select from List' },
                                        { value: 'manual', label: language.nanoGPTManualInput || 'Manual Input' }
                                    ]}
                                    size="md"
                                />

                                {#if getNanoGPTInputMode() === 'manual'}
                                    {#if providerModelRole === 'main'}
                                        <TextInput marginBottom={false} size={"sm"} bind:value={appSettings.nanogptRequestModel} placeholder={language.nanoGPTManualModelSelect || "Manual Model Select"} oninput={() => { appSettings.nanogptRequestModelName = ''; appSettings.nanogptProvider = ''; }}/>
                                    {:else if isFeatureRole && currentOverride}
                                        <TextInput marginBottom={false} size={"sm"} bind:value={currentOverride.nanogptRequestModel} placeholder={language.nanoGPTManualModelSelect || "Manual Model Select"} oninput={() => { currentOverride.nanogptRequestModelName = ''; currentOverride.nanogptProvider = ''; }}/>
                                    {:else}
                                        <TextInput marginBottom={false} size={"sm"} bind:value={appSettings.nanogptSubRequestModel} placeholder={language.nanoGPTManualModelSelect || "Manual Model Select"} oninput={() => { appSettings.nanogptSubRequestModelName = ''; appSettings.nanogptSubProvider = ''; }}/>
                                    {/if}
                                {:else}
                                    {#await Promise.all([getNanoGPTModels(), getNanoGPTSubscriptionModels(appSettings.nanogptKey)])}
                                        {#if providerModelRole === 'main'}
                                            <ModelGrid bind:value={appSettings.nanogptRequestModel} loading={true} />
                                        {:else if isFeatureRole && currentOverride}
                                            <ModelGrid bind:value={currentOverride.nanogptRequestModel} loading={true} showSubBadge={getEffectiveNanoGPTSubscription(providerModelRole)} />
                                        {:else}
                                            <ModelGrid bind:value={appSettings.nanogptSubRequestModel} loading={true} showSubBadge={appSettings.nanogptSubUseSubscriptionEndpoint} />
                                        {/if}
                                    {:then [regular, sub]}
                                        {#if providerModelRole === 'main'}
                                            <ModelGrid
                                                bind:value={appSettings.nanogptRequestModel}
                                                items={appSettings.nanogptUseSubscriptionEndpoint ? (sub ?? []).map(ngToGridItem) : (regular ?? []).map(ngToGridItem)}
                                                showSubBadge={appSettings.nanogptUseSubscriptionEndpoint}
                                                selectedLabelOverride={appSettings.nanogptRequestModel && !appSettings.nanogptRequestModelName ? appSettings.nanogptRequestModel : undefined}
                                                onselect={(_id, name) => { appSettings.nanogptRequestModelName = name; appSettings.nanogptProvider = ''; }}
                                            />
                                            {#if !appSettings.nanogptUseSubscriptionEndpoint}
                                                <NanoGPTProviderPicker
                                                    apiKey={appSettings.nanogptKey}
                                                    modelId={appSettings.nanogptRequestModel}
                                                    bind:value={appSettings.nanogptProvider}
                                                />
                                            {/if}
                                        {:else if isFeatureRole && currentOverride}
                                            <ModelGrid
                                                bind:value={currentOverride.nanogptRequestModel}
                                                items={getEffectiveNanoGPTSubscription(providerModelRole) ? (sub ?? []).map(ngToGridItem) : (regular ?? []).map(ngToGridItem)}
                                                showSubBadge={getEffectiveNanoGPTSubscription(providerModelRole)}
                                                selectedLabelOverride={currentOverride.nanogptRequestModel && !currentOverride.nanogptRequestModelName ? currentOverride.nanogptRequestModel : undefined}
                                                onselect={(_id, name) => { currentOverride.nanogptRequestModelName = name; currentOverride.nanogptProvider = ''; }}
                                            />
                                            {#if !getEffectiveNanoGPTSubscription(providerModelRole)}
                                                <NanoGPTProviderPicker
                                                    apiKey={appSettings.nanogptKey}
                                                    modelId={currentOverride.nanogptRequestModel}
                                                    bind:value={currentOverride.nanogptProvider}
                                                />
                                            {/if}
                                        {:else}
                                            <ModelGrid
                                                bind:value={appSettings.nanogptSubRequestModel}
                                                items={appSettings.nanogptSubUseSubscriptionEndpoint ? (sub ?? []).map(ngToGridItem) : (regular ?? []).map(ngToGridItem)}
                                                showSubBadge={appSettings.nanogptSubUseSubscriptionEndpoint}
                                                selectedLabelOverride={appSettings.nanogptSubRequestModel && !appSettings.nanogptSubRequestModelName ? appSettings.nanogptSubRequestModel : undefined}
                                                onselect={(_id, name) => { appSettings.nanogptSubRequestModelName = name; appSettings.nanogptSubProvider = ''; }}
                                            />
                                            {#if !appSettings.nanogptSubUseSubscriptionEndpoint}
                                                <NanoGPTProviderPicker
                                                    apiKey={appSettings.nanogptKey}
                                                    modelId={appSettings.nanogptSubRequestModel}
                                                    bind:value={appSettings.nanogptSubProvider}
                                                />
                                            {/if}
                                        {/if}
                                    {/await}
                                {/if}
                            </div>
                        {/if}
                    </div>

                    <!-- Ollama -->
                    <div class="rounded-xl border border-darkborderc overflow-hidden bg-darkbg/25 transition-all">
                        <button
                            class="w-full px-3.5 py-2.5 flex items-center justify-between hover:bg-darkbutton/40 transition-colors text-left cursor-pointer"
                            onclick={() => toggleProvider('ollama', usesOllamaLocal || usesOllamaCloud)}
                        >
                            <div class="flex items-center gap-2">
                                <span class="font-bold text-sm text-textcolor">Ollama</span>
                                {#if usesOllamaLocal || usesOllamaCloud}
                                    <span class="px-1.5 py-0.2 rounded text-[10px] font-bold bg-selected text-textcolor">In Use</span>
                                {/if}
                            </div>
                            <span class="text-textcolor2">
                                {#if isProviderOpen('ollama', usesOllamaLocal || usesOllamaCloud)}<ChevronUpIcon size={16} />{:else}<ChevronDownIcon size={16} />{/if}
                            </span>
                        </button>
                        {#if isProviderOpen('ollama', usesOllamaLocal || usesOllamaCloud)}
                            <div class="px-3.5 pb-3.5 pt-1 border-t border-darkborderc/40 flex flex-col gap-2">
                                {@render providerRoleSelector('Ollama')}

                                <span class="text-xs text-textcolor2">Ollama URL</span>
                                <TextInput marginBottom={false} size={"sm"} bind:value={appSettings.ollamaURL} />

                                <span class="text-xs text-textcolor2 mt-1">Ollama Local</span>
                                {#if providerModelRole === 'main'}
                                    <TextInput marginBottom={false} size={"sm"} bind:value={appSettings.ollamaModel} placeholder="Model" oninput={() => { appSettings.ollamaModelSource = 'local'; appSettings.ollamaModelName = '' }} />
                                {:else if isFeatureRole && currentOverride}
                                    <TextInput marginBottom={false} size={"sm"} bind:value={currentOverride.ollamaModel} placeholder="Model (override)" oninput={() => { currentOverride.ollamaModelName = '' }} />
                                {:else}
                                    <TextInput marginBottom={false} size={"sm"} bind:value={appSettings.ollamaSubModel} placeholder="Model" oninput={() => { appSettings.ollamaModelSource = 'local'; appSettings.ollamaSubModelName = '' }} />
                                {/if}

                                <span class="text-xs text-textcolor2 mt-1">Ollama Cloud / Remote</span>
                                <SegmentedControl
                                    bind:value={appSettings.ollamaInputMode}
                                    options={[
                                        { value: 'list', label: language.nanoGPTSelectFromList || 'Select from List' },
                                        { value: 'manual', label: language.nanoGPTManualInput || 'Manual Input' }
                                    ]}
                                    size="md"
                                />

                                {#if appSettings.ollamaInputMode === 'manual'}
                                    {#if providerModelRole === 'main'}
                                        <TextInput marginBottom={false} size={"sm"} bind:value={appSettings.ollamaCloudModel} placeholder="Model" oninput={() => appSettings.ollamaCloudModelName = ''} />
                                    {:else if isFeatureRole && currentOverride}
                                        <TextInput marginBottom={false} size={"sm"} bind:value={currentOverride.ollamaCloudModel} placeholder="Model (override)" oninput={() => { currentOverride.ollamaCloudModelName = '' }} />
                                    {:else}
                                        <TextInput marginBottom={false} size={"sm"} bind:value={appSettings.ollamaCloudSubModel} placeholder="Model" oninput={() => appSettings.ollamaCloudSubModelName = ''} />
                                    {/if}
                                {:else}
                                    {#await getOllamaModels(appSettings.ollamaURL, 'cloud', appSettings.ollamaApiKey)}
                                        {#if providerModelRole === 'main'}
                                            <ModelGrid bind:value={appSettings.ollamaCloudModel} loading={true} />
                                        {:else if isFeatureRole && currentOverride}
                                            <ModelGrid bind:value={currentOverride.ollamaCloudModel} loading={true} />
                                        {:else}
                                            <ModelGrid bind:value={appSettings.ollamaCloudSubModel} loading={true} />
                                        {/if}
                                    {:then cloudModels}
                                        {#if providerModelRole === 'main'}
                                            <ModelGrid
                                                bind:value={appSettings.ollamaCloudModel}
                                                items={cloudModels ?? []}
                                                selectedLabelOverride={appSettings.ollamaCloudModel ? `Cloud / ${appSettings.ollamaCloudModelName || appSettings.ollamaCloudModel}` : undefined}
                                                onselect={(_id, name) => {
                                                    appSettings.ollamaModelSource = 'cloud'
                                                    appSettings.ollamaCloudModelName = name
                                                }}
                                            />
                                        {:else if isFeatureRole && currentOverride}
                                            <ModelGrid
                                                bind:value={currentOverride.ollamaCloudModel}
                                                items={cloudModels ?? []}
                                                selectedLabelOverride={currentOverride.ollamaCloudModel ? `Cloud / ${currentOverride.ollamaCloudModelName || currentOverride.ollamaCloudModel}` : undefined}
                                                onselect={(_id, name) => {
                                                    currentOverride.ollamaCloudModelName = name
                                                }}
                                            />
                                        {:else}
                                            <ModelGrid
                                                bind:value={appSettings.ollamaCloudSubModel}
                                                items={cloudModels ?? []}
                                                selectedLabelOverride={appSettings.ollamaCloudSubModel ? `Cloud / ${appSettings.ollamaCloudSubModelName || appSettings.ollamaCloudSubModel}` : undefined}
                                                onselect={(_id, name) => {
                                                    appSettings.ollamaModelSource = 'cloud'
                                                    appSettings.ollamaCloudSubModelName = name
                                                }}
                                            />
                                        {/if}
                                    {/await}
                                {/if}

                                <span class="text-xs text-textcolor2 mt-1">Ollama {language.apiKey}</span>
                                <TextInput hideText={appSettings.hideApiKey} marginBottom={false} size={"sm"} bind:value={appSettings.ollamaApiKey} />

                                <span class="text-xs text-textcolor2 mt-1">Ollama {language.format}</span>
                                <SelectInput value={appSettings.ollamaRequestFormat.toString()} onchange={(e) => {
                                    appSettings.ollamaRequestFormat = parseInt(e.currentTarget.value) as LLMFormat
                                }}>
                                    <OptionInput value={LLMFormat.Ollama.toString()}>Ollama SDK</OptionInput>
                                    <OptionInput value={LLMFormat.OpenAICompatible.toString()}>OpenAI Compatible</OptionInput>
                                    <OptionInput value={LLMFormat.OpenAIResponseAPI.toString()}>OpenAI Response API</OptionInput>
                                    <OptionInput value={LLMFormat.Anthropic.toString()}>Anthropic Claude</OptionInput>
                                </SelectInput>

                                <span class="text-xs text-textcolor2 mt-1">Ollama Thinking</span>
                                <SelectInput bind:value={appSettings.ollamaThinkingMode}>
                                    <OptionInput value="auto">Auto</OptionInput>
                                    <OptionInput value="off">Off</OptionInput>
                                    <OptionInput value="on">On</OptionInput>
                                    <OptionInput value="low">Low</OptionInput>
                                    <OptionInput value="medium">Medium</OptionInput>
                                    <OptionInput value="high">High</OptionInput>
                                </SelectInput>
                            </div>
                        {/if}
                    </div>

                    <!-- Reverse Proxy -->
                    <div class="rounded-xl border border-darkborderc overflow-hidden bg-darkbg/25 transition-all">
                        <button
                            class="w-full px-3.5 py-2.5 flex items-center justify-between hover:bg-darkbutton/40 transition-colors text-left cursor-pointer"
                            onclick={() => toggleProvider('proxy', usesReverseProxy)}
                        >
                            <div class="flex items-center gap-2">
                                <span class="font-bold text-sm text-textcolor">Reverse Proxy</span>
                                {#if usesReverseProxy}
                                    <span class="px-1.5 py-0.2 rounded text-[10px] font-bold bg-selected text-textcolor">In Use</span>
                                {/if}
                            </div>
                            <span class="text-textcolor2">
                                {#if isProviderOpen('proxy', usesReverseProxy)}<ChevronUpIcon size={16} />{:else}<ChevronDownIcon size={16} />{/if}
                            </span>
                        </button>
                        {#if isProviderOpen('proxy', usesReverseProxy)}
                            <div class="px-3.5 pb-3.5 pt-1 border-t border-darkborderc/40 flex flex-col gap-2">
                                {@render providerRoleSelector('Reverse Proxy')}

                                <span class="text-xs text-textcolor2">URL <Help key="forceUrl"/></span>
                                <TextInput marginBottom={false} size={"sm"} bind:value={activePreset.forceReplaceUrl} placeholder="https://..." />

                                <span class="text-xs text-textcolor2 mt-1">{language.proxyAPIKey}</span>
                                <TextInput hideText={appSettings.hideApiKey} marginBottom={false} size={"sm"} placeholder="leave blank if none" bind:value={activePreset.proxyKey} />

                                <span class="text-xs text-textcolor2 mt-1">{language.proxyRequestModel}</span>
                                {#if providerModelRole === 'main'}
                                    <TextInput marginBottom={false} size={"sm"} bind:value={activePreset.customProxyRequestModel} placeholder="Model Name" />
                                {:else if isFeatureRole && currentOverride}
                                    <TextInput marginBottom={false} size={"sm"} bind:value={currentOverride.customProxyRequestModel} placeholder="Model Name (override)" />
                                {:else}
                                    <TextInput marginBottom={false} size={"sm"} bind:value={activePreset.customProxySubRequestModel} placeholder="Model Name" />
                                {/if}

                                <span class="text-xs text-textcolor2 mt-1">{language.format}</span>
                                <SelectInput value={activePreset.customAPIFormat.toString()} onchange={(e) => {
                                    activePreset.customAPIFormat = parseInt(e.currentTarget.value) as LLMFormat
                                }}>
                                    <OptionInput value={LLMFormat.OpenAICompatible.toString()}>OpenAI Compatible</OptionInput>
                                    <OptionInput value={LLMFormat.OpenAIResponseAPI.toString()}>OpenAI Response API</OptionInput>
                                    <OptionInput value={LLMFormat.Anthropic.toString()}>Anthropic Claude</OptionInput>
                                    <OptionInput value={LLMFormat.Mistral.toString()}>Mistral</OptionInput>
                                    <OptionInput value={LLMFormat.GoogleCloud.toString()}>Google Cloud</OptionInput>
                                    <OptionInput value={LLMFormat.Cohere.toString()}>Cohere</OptionInput>
                                </SelectInput>

                                <span class="text-xs text-textcolor2 mt-1">{language.tokenizer}</span>
                                <SelectInput bind:value={appSettings.customTokenizer}>
                                    {#each tokenizerList as entry}
                                        <OptionInput value={entry[0]}>{entry[1]}</OptionInput>
                                    {/each}
                                </SelectInput>
                            </div>
                        {/if}
                    </div>

                    <!-- Mistral AI -->
                    <div class="rounded-xl border border-darkborderc overflow-hidden bg-darkbg/25 transition-all">
                        <button
                            class="w-full px-3.5 py-2.5 flex items-center justify-between hover:bg-darkbutton/40 transition-colors text-left cursor-pointer"
                            onclick={() => toggleProvider('mistral', usesMistral)}
                        >
                            <div class="flex items-center gap-2">
                                <span class="font-bold text-sm text-textcolor">Mistral AI</span>
                                {#if usesMistral}
                                    <span class="px-1.5 py-0.2 rounded text-[10px] font-bold bg-selected text-textcolor">In Use</span>
                                {/if}
                            </div>
                            <span class="text-textcolor2">
                                {#if isProviderOpen('mistral', usesMistral)}<ChevronUpIcon size={16} />{:else}<ChevronDownIcon size={16} />{/if}
                            </span>
                        </button>
                        {#if isProviderOpen('mistral', usesMistral)}
                            <div class="px-3.5 pb-3.5 pt-1 border-t border-darkborderc/40 flex flex-col gap-2">
                                <span class="text-xs text-textcolor2">Mistral {language.apiKey}</span>
                                <TextInput hideText={appSettings.hideApiKey} marginBottom={false} size={"sm"} placeholder="..." bind:value={appSettings.mistralKey} />
                            </div>
                        {/if}
                    </div>

                    <!-- Cohere -->
                    <div class="rounded-xl border border-darkborderc overflow-hidden bg-darkbg/25 transition-all">
                        <button
                            class="w-full px-3.5 py-2.5 flex items-center justify-between hover:bg-darkbutton/40 transition-colors text-left cursor-pointer"
                            onclick={() => toggleProvider('cohere', usesCohere)}
                        >
                            <div class="flex items-center gap-2">
                                <span class="font-bold text-sm text-textcolor">Cohere</span>
                                {#if usesCohere}
                                    <span class="px-1.5 py-0.2 rounded text-[10px] font-bold bg-selected text-textcolor">In Use</span>
                                {/if}
                            </div>
                            <span class="text-textcolor2">
                                {#if isProviderOpen('cohere', usesCohere)}<ChevronUpIcon size={16} />{:else}<ChevronDownIcon size={16} />{/if}
                            </span>
                        </button>
                        {#if isProviderOpen('cohere', usesCohere)}
                            <div class="px-3.5 pb-3.5 pt-1 border-t border-darkborderc/40 flex flex-col gap-2">
                                <span class="text-xs text-textcolor2">Cohere {language.apiKey}</span>
                                <TextInput hideText={appSettings.hideApiKey} marginBottom={false} size={"sm"} bind:value={appSettings.cohereAPIKey} />
                            </div>
                        {/if}
                    </div>

                    <!-- NovelAI -->
                    <div class="rounded-xl border border-darkborderc overflow-hidden bg-darkbg/25 transition-all">
                        <button
                            class="w-full px-3.5 py-2.5 flex items-center justify-between hover:bg-darkbutton/40 transition-colors text-left cursor-pointer"
                            onclick={() => toggleProvider('novelai', usesNovelAI)}
                        >
                            <div class="flex items-center gap-2">
                                <span class="font-bold text-sm text-textcolor">NovelAI</span>
                                {#if usesNovelAI}
                                    <span class="px-1.5 py-0.2 rounded text-[10px] font-bold bg-selected text-textcolor">In Use</span>
                                {/if}
                            </div>
                            <span class="text-textcolor2">
                                {#if isProviderOpen('novelai', usesNovelAI)}<ChevronUpIcon size={16} />{:else}<ChevronDownIcon size={16} />{/if}
                            </span>
                        </button>
                        {#if isProviderOpen('novelai', usesNovelAI)}
                            <div class="px-3.5 pb-3.5 pt-1 border-t border-darkborderc/40 flex flex-col gap-2">
                                <span class="text-xs text-textcolor2">NovelAI Bearer Token</span>
                                <TextInput marginBottom={false} size={"sm"} bind:value={appSettings.novelai.token} />
                            </div>
                        {/if}
                    </div>

                    <!-- NovelList -->
                    <div class="rounded-xl border border-darkborderc overflow-hidden bg-darkbg/25 transition-all">
                        <button
                            class="w-full px-3.5 py-2.5 flex items-center justify-between hover:bg-darkbutton/40 transition-colors text-left cursor-pointer"
                            onclick={() => toggleProvider('novellist', usesNovelList)}
                        >
                            <div class="flex items-center gap-2">
                                <span class="font-bold text-sm text-textcolor">NovelList</span>
                                {#if usesNovelList}
                                    <span class="px-1.5 py-0.2 rounded text-[10px] font-bold bg-selected text-textcolor">In Use</span>
                                {/if}
                            </div>
                            <span class="text-textcolor2">
                                {#if isProviderOpen('novellist', usesNovelList)}<ChevronUpIcon size={16} />{:else}<ChevronDownIcon size={16} />{/if}
                            </span>
                        </button>
                        {#if isProviderOpen('novellist', usesNovelList)}
                            <div class="px-3.5 pb-3.5 pt-1 border-t border-darkborderc/40 flex flex-col gap-2">
                                <span class="text-xs text-textcolor2">NovelList {language.apiKey}</span>
                                <TextInput hideText={appSettings.hideApiKey} marginBottom={false} size={"sm"} placeholder="..." bind:value={appSettings.novellistAPI} />
                            </div>
                        {/if}
                    </div>

                    <!-- Mancer -->
                    <div class="rounded-xl border border-darkborderc overflow-hidden bg-darkbg/25 transition-all">
                        <button
                            class="w-full px-3.5 py-2.5 flex items-center justify-between hover:bg-darkbutton/40 transition-colors text-left cursor-pointer"
                            onclick={() => toggleProvider('mancer', usesMancer)}
                        >
                            <div class="flex items-center gap-2">
                                <span class="font-bold text-sm text-textcolor">Mancer</span>
                                {#if usesMancer}
                                    <span class="px-1.5 py-0.2 rounded text-[10px] font-bold bg-selected text-textcolor">In Use</span>
                                {/if}
                            </div>
                            <span class="text-textcolor2">
                                {#if isProviderOpen('mancer', usesMancer)}<ChevronUpIcon size={16} />{:else}<ChevronDownIcon size={16} />{/if}
                            </span>
                        </button>
                        {#if isProviderOpen('mancer', usesMancer)}
                            <div class="px-3.5 pb-3.5 pt-1 border-t border-darkborderc/40 flex flex-col gap-2">
                                <span class="text-xs text-textcolor2">Mancer {language.apiKey}</span>
                                <TextInput hideText={appSettings.hideApiKey} marginBottom={false} size={"sm"} placeholder="..." bind:value={appSettings.mancerHeader} />
                            </div>
                        {/if}
                    </div>

                    <!-- AI Horde -->
                    <div class="rounded-xl border border-darkborderc overflow-hidden bg-darkbg/25 transition-all">
                        <button
                            class="w-full px-3.5 py-2.5 flex items-center justify-between hover:bg-darkbutton/40 transition-colors text-left cursor-pointer"
                            onclick={() => toggleProvider('horde', usesHorde)}
                        >
                            <div class="flex items-center gap-2">
                                <span class="font-bold text-sm text-textcolor">AI Horde</span>
                                {#if usesHorde}
                                    <span class="px-1.5 py-0.2 rounded text-[10px] font-bold bg-selected text-textcolor">In Use</span>
                                {/if}
                            </div>
                            <span class="text-textcolor2">
                                {#if isProviderOpen('horde', usesHorde)}<ChevronUpIcon size={16} />{:else}<ChevronDownIcon size={16} />{/if}
                            </span>
                        </button>
                        {#if isProviderOpen('horde', usesHorde)}
                            <div class="px-3.5 pb-3.5 pt-1 border-t border-darkborderc/40 flex flex-col gap-2">
                                <span class="text-xs text-textcolor2">Horde {language.apiKey}</span>
                                <TextInput hideText={appSettings.hideApiKey} marginBottom={false} size={"sm"} bind:value={appSettings.hordeConfig.apiKey} />
                                <ChatFormatSettings />
                            </div>
                        {/if}
                    </div>

                    <!-- Kobold -->
                    <div class="rounded-xl border border-darkborderc overflow-hidden bg-darkbg/25 transition-all">
                        <button
                            class="w-full px-3.5 py-2.5 flex items-center justify-between hover:bg-darkbutton/40 transition-colors text-left cursor-pointer"
                            onclick={() => toggleProvider('kobold', usesKobold)}
                        >
                            <div class="flex items-center gap-2">
                                <span class="font-bold text-sm text-textcolor">Kobold</span>
                                {#if usesKobold}
                                    <span class="px-1.5 py-0.2 rounded text-[10px] font-bold bg-selected text-textcolor">In Use</span>
                                {/if}
                            </div>
                            <span class="text-textcolor2">
                                {#if isProviderOpen('kobold', usesKobold)}<ChevronUpIcon size={16} />{:else}<ChevronDownIcon size={16} />{/if}
                            </span>
                        </button>
                        {#if isProviderOpen('kobold', usesKobold)}
                            <div class="px-3.5 pb-3.5 pt-1 border-t border-darkborderc/40 flex flex-col gap-2">
                                <span class="text-xs text-textcolor2">Kobold URL</span>
                                <TextInput marginBottom={false} size={"sm"} bind:value={activePreset.koboldURL} />
                                <ChatFormatSettings />
                            </div>
                        {/if}
                    </div>

                    <!-- TextGen WebUI -->
                    <div class="rounded-xl border border-darkborderc overflow-hidden bg-darkbg/25 transition-all">
                        <button
                            class="w-full px-3.5 py-2.5 flex items-center justify-between hover:bg-darkbutton/40 transition-colors text-left cursor-pointer"
                            onclick={() => toggleProvider('textgen', usesTextGen)}
                        >
                            <div class="flex items-center gap-2">
                                <span class="font-bold text-sm text-textcolor">TextGen WebUI</span>
                                {#if usesTextGen}
                                    <span class="px-1.5 py-0.2 rounded text-[10px] font-bold bg-selected text-textcolor">In Use</span>
                                {/if}
                            </div>
                            <span class="text-textcolor2">
                                {#if isProviderOpen('textgen', usesTextGen)}<ChevronUpIcon size={16} />{:else}<ChevronDownIcon size={16} />{/if}
                            </span>
                        </button>
                        {#if isProviderOpen('textgen', usesTextGen)}
                            <div class="px-3.5 pb-3.5 pt-1 border-t border-darkborderc/40 flex flex-col gap-2">
                                <span class="text-xs text-textcolor2">Blocking {language.providerURL}</span>
                                <TextInput marginBottom={false} size={"sm"} bind:value={activePreset.textgenWebUIBlockingURL} placeholder="https://..." />
                                <span class="text-draculared text-xs">You must use textgen webui with --public-api</span>

                                <span class="text-xs text-textcolor2 mt-1">Stream {language.providerURL}</span>
                                <TextInput marginBottom={false} size={"sm"} bind:value={activePreset.textgenWebUIStreamURL} placeholder="wss://..." />
                                {#if !isTauri}
                                    <span class="text-draculared text-xs">You are using web version. You must use ngrok or tunnels for local WebUI.</span>
                                {/if}
                                <span class="text-draculared text-xs">Warning: For Ooba version over 1.7, use "Ooba" as model, and use url like http://127.0.0.1:5000/v1/chat/completions</span>
                            </div>
                        {/if}
                    </div>

                    <!-- Ooba -->
                    <div class="rounded-xl border border-darkborderc overflow-hidden bg-darkbg/25 transition-all">
                        <button
                            class="w-full px-3.5 py-2.5 flex items-center justify-between hover:bg-darkbutton/40 transition-colors text-left cursor-pointer"
                            onclick={() => toggleProvider('ooba', usesOoba)}
                        >
                            <div class="flex items-center gap-2">
                                <span class="font-bold text-sm text-textcolor">Ooba</span>
                                {#if usesOoba}
                                    <span class="px-1.5 py-0.2 rounded text-[10px] font-bold bg-selected text-textcolor">In Use</span>
                                {/if}
                            </div>
                            <span class="text-textcolor2">
                                {#if isProviderOpen('ooba', usesOoba)}<ChevronUpIcon size={16} />{:else}<ChevronDownIcon size={16} />{/if}
                            </span>
                        </button>
                        {#if isProviderOpen('ooba', usesOoba)}
                            <div class="px-3.5 pb-3.5 pt-1 border-t border-darkborderc/40 flex flex-col gap-2">
                                <span class="text-xs text-textcolor2">Ooba {language.providerURL}</span>
                                <TextInput marginBottom={false} size={"sm"} bind:value={activePreset.textgenWebUIBlockingURL} placeholder="https://..." />
                            </div>
                        {/if}
                    </div>

                    <!-- Custom Plugin Provider -->
                    <div class="rounded-xl border border-darkborderc overflow-hidden bg-darkbg/25 transition-all">
                        <button
                            class="w-full px-3.5 py-2.5 flex items-center justify-between hover:bg-darkbutton/40 transition-colors text-left cursor-pointer"
                            onclick={() => toggleProvider('plugin', usesCustomPlugin)}
                        >
                            <div class="flex items-center gap-2">
                                <span class="font-bold text-sm text-textcolor">{language.plugin}</span>
                                {#if usesCustomPlugin}
                                    <span class="px-1.5 py-0.2 rounded text-[10px] font-bold bg-selected text-textcolor">In Use</span>
                                {/if}
                            </div>
                            <span class="text-textcolor2">
                                {#if isProviderOpen('plugin', usesCustomPlugin)}<ChevronUpIcon size={16} />{:else}<ChevronDownIcon size={16} />{/if}
                            </span>
                        </button>
                        {#if isProviderOpen('plugin', usesCustomPlugin)}
                            <div class="px-3.5 pb-3.5 pt-1 border-t border-darkborderc/40 flex flex-col gap-2">
                                <SelectInput bind:value={activePreset.currentPluginProvider}>
                                    <OptionInput value="">None</OptionInput>
                                    {#each $customProviderStore as plugin}
                                        <OptionInput value={plugin}>{plugin}</OptionInput>
                                    {/each}
                                </SelectInput>
                            </div>
                        {/if}
                    </div>

                    <!-- Echo Model -->
                    <div class="rounded-xl border border-darkborderc overflow-hidden bg-darkbg/25 transition-all">
                        <button
                            class="w-full px-3.5 py-2.5 flex items-center justify-between hover:bg-darkbutton/40 transition-colors text-left cursor-pointer"
                            onclick={() => toggleProvider('echo', usesEcho)}
                        >
                            <div class="flex items-center gap-2">
                                <span class="font-bold text-sm text-textcolor">Echo Model</span>
                                {#if usesEcho}
                                    <span class="px-1.5 py-0.2 rounded text-[10px] font-bold bg-selected text-textcolor">In Use</span>
                                {/if}
                            </div>
                            <span class="text-textcolor2">
                                {#if isProviderOpen('echo', usesEcho)}<ChevronUpIcon size={16} />{:else}<ChevronDownIcon size={16} />{/if}
                            </span>
                        </button>
                        {#if isProviderOpen('echo', usesEcho)}
                            <div class="px-3.5 pb-3.5 pt-1 border-t border-darkborderc/40 flex flex-col gap-2">
                                <span class="text-xs text-textcolor2">Echo Message</span>
                                <TextAreaInput bind:value={appSettings.echoMessage} placeholder={"The message you want to receive as the bot's response\n(e.g., Lumi tilts her head, her white hair sliding down as her pretty green and aqua eyes sparkle…)"} />
                                <span class="text-xs text-textcolor2 mt-1">Echo Delay (Seconds)</span>
                                <NumberInput marginBottom={false} size={"sm"} bind:value={appSettings.echoDelay} min={0} />
                            </div>
                        {/if}
                    </div>
                </div>
            </div>
        {/if}
    </div>
{/if}

{#if submenu === 1 || submenu === -1}
    <!-- Data-driven basic parameters -->
    <SettingRenderer items={allBasicParameterItems} {modelInfo} {subModelInfo} />
    {#if activePreset.aiModel === 'textgen_webui' || activePreset.aiModel === 'mancer' || activePreset.aiModel.startsWith('local_') || activePreset.aiModel.startsWith('hf:::')}
        <span class="text-textcolor">Repetition Penalty</span>
        <SliderInput min={1} max={1.5} step={0.01} fixed={2} marginBottom bind:value={activePreset.ooba.repetition_penalty}/>
        <span class="text-textcolor">Length Penalty</span>
        <SliderInput min={-5} max={5} step={0.05} marginBottom fixed={2} bind:value={activePreset.ooba.length_penalty}/>
        <span class="text-textcolor">Top K</span>
        <SliderInput min={0} max={100} step={1} marginBottom bind:value={activePreset.ooba.top_k} />
        <span class="text-textcolor">Top P</span>
        <SliderInput min={0} max={1} step={0.01} marginBottom fixed={2} bind:value={activePreset.ooba.top_p}/>
        <span class="text-textcolor">Typical P</span>
        <SliderInput min={0} max={1} step={0.01} marginBottom fixed={2} bind:value={activePreset.ooba.typical_p}/>
        <span class="text-textcolor">Top A</span>
        <SliderInput min={0} max={1} step={0.01} marginBottom fixed={2} bind:value={activePreset.ooba.top_a}/>
        <span class="text-textcolor">No Repeat n-gram Size</span>
        <SliderInput min={0} max={20} step={1} marginBottom bind:value={activePreset.ooba.no_repeat_ngram_size}/>
        <div class="flex items-center mt-4">
            <Check bind:check={activePreset.ooba.do_sample} name={'Do Sample'}/>
        </div>
        <div class="flex items-center mt-4">
            <Check bind:check={activePreset.ooba.add_bos_token} name={'Add BOS Token'}/>
        </div>
        <div class="flex items-center mt-4">
            <Check bind:check={activePreset.ooba.ban_eos_token} name={'Ban EOS Token'}/>
        </div>
        <div class="flex items-center mt-4">
            <Check bind:check={activePreset.ooba.skip_special_tokens} name={'Skip Special Tokens'}/>
        </div>
        <div class="flex items-center mt-4">
            <Check check={!!activePreset.localStopStrings} name={language.customStopWords} onChange={() => {
                if(!activePreset.localStopStrings){
                    activePreset.localStopStrings = []
                }
                else{
                    activePreset.localStopStrings = undefined
                }
            }} />
        </div>
        {#if activePreset.localStopStrings}
            <div class="flex flex-col p-2 rounded-sm border border-selected mt-2 gap-1">
                <div class="p-2">
                    <button class="font-medium flex justify-center items-center h-full cursor-pointer hover:text-green-500 w-full" onclick={() => {
                        const localStopStrings = activePreset.localStopStrings
                        if (!localStopStrings) return
                        localStopStrings.push('')
                        activePreset.localStopStrings = localStopStrings
                    }}><PlusIcon /></button>
                </div>
                {#each activePreset.localStopStrings as stopString, i}
                    <div class="flex w-full">
                        <div class="grow">
                            <TextInput marginBottom bind:value={activePreset.localStopStrings[i]} fullwidth fullh/>
                        </div>
                        <div>
                            <button class="font-medium flex justify-center items-center h-full cursor-pointer hover:text-green-500 w-full" onclick={() => {
                                const localStopStrings = activePreset.localStopStrings
                                if (!localStopStrings) return
                                localStopStrings.splice(i, 1)
                                activePreset.localStopStrings = localStopStrings
                            }}><TrashIcon /></button>
                        </div>
                    </div>
                {/each}
            </div>
        {/if}
        <div class="flex flex-col p-3 rounded-md border-selected border mt-4">
            <ChatFormatSettings />
        </div>
        <Check bind:check={activePreset.ooba.formating.useName} name={language.useNamePrefix}/>

    {:else if modelInfo.format === LLMFormat.NovelAI}
        <div class="flex flex-col p-3 bg-darkbg mt-4">
            <span class="text-textcolor">Starter</span>
            <TextInput bind:value={activePreset.NAISettings.starter} placeholder={'⁂'} />
            <span class="text-textcolor">Seperator</span>
            <TextInput bind:value={activePreset.NAISettings.seperator} placeholder={"\\n"}/>
        </div>
        <span class="text-textcolor">Top P</span>
        <SliderInput min={0} max={1} step={0.01} marginBottom fixed={2} bind:value={activePreset.NAISettings.topP}/>
        <span class="text-textcolor">Top K</span>
        <SliderInput min={0} max={100} step={1} marginBottom fixed={2} bind:value={activePreset.NAISettings.topK}/>
        <span class="text-textcolor">Top A</span>
        <SliderInput min={0} max={1} step={0.01} marginBottom fixed={2} bind:value={activePreset.NAISettings.topA}/>
        <span class="text-textcolor">Tailfree Sampling</span>
        <SliderInput min={0} max={1} step={0.001} marginBottom fixed={3} bind:value={activePreset.NAISettings.tailFreeSampling}/>
        <span class="text-textcolor">Typical P</span>
        <SliderInput min={0} max={1} step={0.01} marginBottom fixed={2} bind:value={activePreset.NAISettings.typicalp}/>
        <span class="text-textcolor">Repetition Penalty</span>
        <SliderInput min={0} max={3} step={0.01} marginBottom fixed={2} bind:value={activePreset.NAISettings.repetitionPenalty}/>
        <span class="text-textcolor">Repetition Penalty Range</span>
        <SliderInput min={0} max={8192} step={1} marginBottom fixed={0} bind:value={activePreset.NAISettings.repetitionPenaltyRange}/>
        <span class="text-textcolor">Repetition Penalty Slope</span>
        <SliderInput min={0} max={10} step={0.01} marginBottom fixed={2} bind:value={activePreset.NAISettings.repetitionPenaltySlope}/>
        <span class="text-textcolor">Frequency Penalty</span>
        <SliderInput min={-2} max={2} step={0.01} marginBottom fixed={2} bind:value={activePreset.NAISettings.frequencyPenalty}/>
        <span class="text-textcolor">Presence Penalty</span>
        <SliderInput min={-2} max={2} step={0.01} marginBottom fixed={2} bind:value={activePreset.NAISettings.presencePenalty}/>
        <span class="text-textcolor">Mirostat LR</span>
        <SliderInput min={0} max={1} step={0.01} marginBottom fixed={2} bind:value={activePreset.NAISettings.mirostat_lr}/>
        <span class="text-textcolor">Mirostat Tau</span>
        <SliderInput min={0} max={6} step={0.01} marginBottom fixed={2} bind:value={activePreset.NAISettings.mirostat_tau}/>
        <span class="text-textcolor">Cfg Scale</span>
        <SliderInput min={1} max={3} step={0.01} marginBottom fixed={2} bind:value={activePreset.NAISettings.cfg_scale}/>

    {:else if modelInfo.format === LLMFormat.NovelList}
        <span class="text-textcolor">Top P</span>
        <SliderInput min={0} max={2} step={0.01} marginBottom fixed={2} bind:value={activePreset.ainconfig.top_p}/>
        <span class="text-textcolor">Reputation Penalty</span>
        <SliderInput min={0} max={2} step={0.01} marginBottom fixed={2} bind:value={activePreset.ainconfig.rep_pen}/>
        <span class="text-textcolor">Reputation Penalty Range</span>
        <SliderInput min={0} max={2048} step={1} marginBottom fixed={2} bind:value={activePreset.ainconfig.rep_pen_range}/>
        <span class="text-textcolor">Reputation Penalty Slope</span>
        <SliderInput min={0} max={10} step={0.1} marginBottom fixed={2} bind:value={activePreset.ainconfig.rep_pen_slope}/>
        <span class="text-textcolor">Top K</span>
        <SliderInput min={1} max={500} step={1} marginBottom fixed={2} bind:value={activePreset.ainconfig.top_k}/>
        <span class="text-textcolor">Top A</span>
        <SliderInput min={0} max={1} step={0.01} marginBottom fixed={2} bind:value={activePreset.ainconfig.top_a}/>
        <span class="text-textcolor">Typical P</span>
        <SliderInput min={0} max={1} step={0.01} marginBottom fixed={2} bind:value={activePreset.ainconfig.typical_p}/>
    {:else}
        <!-- Standard parameters now handled by SettingRenderer above -->
    {/if}

    {#if (appSettings.reverseProxyOobaMode && activePreset.aiModel === 'reverse_proxy') || (activePreset.aiModel === 'ooba')}
        <OobaSettings instructionMode={activePreset.aiModel === 'ooba'} />
    {/if}

    {#if activePreset.aiModel.startsWith('openrouter')}
        <OpenrouterSettings />
    {/if}

    <!-- Separate Parameters - handled by custom component -->
    <SeparateParametersSection />
{/if}

{#if submenu === 3 || submenu === -1}
    <Accordion styled name="Bias " help="bias">
        <table class="contain w-full max-w-full tabler">
            <tbody>
            <tr>
                <th class="font-medium">Bias</th>
                <th class="font-medium">{language.value}</th>
                <th>
                    <button class="font-medium cursor-pointer hover:text-green-500 w-full flex justify-center items-center" onclick={() => {
                        let bia = activePreset.bias
                        bia.push(['', 0])
                        activePreset.bias = bia
                    }}><PlusIcon /></button>
                </th>
            </tr>
            {#if activePreset.bias.length === 0}
                <tr>
                    <td colspan="3" class="text-textcolor2">{language.noBias}</td>
                </tr>
            {/if}
            {#each activePreset.bias as bias, i}
                <tr>
                    <td class="font-medium truncate">
                        <TextInput bind:value={activePreset.bias[i][0]} size="lg" fullwidth/>
                    </td>
                    <td class="font-medium truncate">
                        <NumberInput bind:value={activePreset.bias[i][1]} max={100} min={-101} size="lg" fullwidth/>
                    </td>
                    <td>
                        <button class="font-medium flex justify-center items-center h-full cursor-pointer hover:text-green-500 w-full" onclick={() => {
                            let bia = activePreset.bias
                            bia.splice(i, 1)
                            activePreset.bias = bia
                        }}><TrashIcon /></button>
                    </td>
                </tr>
            {/each}
            </tbody>
        </table>
        <div class="text-textcolor2 mt-2 flex items-center gap-2">
            <button class="font-medium cursor-pointer hover:text-textcolor gap-2" onclick={() => {
                const data = JSON.stringify(activePreset.bias, null, 2)
                downloadFile('bias.json', data)
            }}><DownloadIcon /></button>
            <button class="font-medium cursor-pointer hover:text-textcolor" onclick={async () => {
                const sel = await selectSingleFile(['json'])
                if (!sel) return
                const utf8 = new TextDecoder().decode(sel.data)
                if(Array.isArray(JSON.parse(utf8))){
                    activePreset.bias = JSON.parse(utf8)
                }
            }}><HardDriveUploadIcon /></button>
        </div>
    </Accordion>

    <Accordion styled name="{language.additionalParams} " help="additionalParams">
        <table class="contain w-full max-w-full tabler">
            <tbody>
            <tr>
                <th class="font-medium">{language.key}</th>
                <th class="font-medium">{language.value}</th>
                <th>
                    <button class="font-medium cursor-pointer hover:text-green-500 w-full flex justify-center items-center" onclick={() => {
                        appSettings.additionalParams.push(['', ''])
                    }}><PlusIcon /></button>
                </th>
            </tr>
            {#if appSettings.additionalParams.length === 0}
                <tr class="text-textcolor2">
                    <td colspan="3">{language.noData}</td>
                </tr>
            {/if}
            {#each appSettings.additionalParams as additionalParams, i}
                <tr>
                    <td class="font-medium truncate">
                        <TextInput bind:value={appSettings.additionalParams[i][0]} size="lg" fullwidth/>
                    </td>
                    <td class="font-medium truncate">
                        <TextInput bind:value={appSettings.additionalParams[i][1]} size="lg" fullwidth/>
                    </td>
                    <td>
                        <button class="font-medium flex justify-center items-center h-full cursor-pointer hover:text-green-500 w-full" onclick={() => {
                            let additionalParams = appSettings.additionalParams
                            additionalParams.splice(i, 1)
                            appSettings.additionalParams = additionalParams
                        }}><TrashIcon /></button>
                    </td>
                </tr>
            {/each}
            </tbody>
        </table>
    </Accordion>


    <Accordion styled name={language.promptTemplate}>
        {#if activePreset.promptTemplate}
            {#if submenu !== -1}
                <PromptSettings mode='inline' subMenu={1} />
            {/if}
        {:else}
            <Check check={false} name={language.usePromptTemplate} onChange={() => {
                activePreset.promptTemplate = []
            }}/>
        {/if}
    </Accordion>

    {#snippet CustomFlagButton(name:string,flag:number)}
        <Button className="mt-2" onclick={(e) => {
            if(activePreset.customFlags.includes(flag as LLMFlags)){
                activePreset.customFlags = activePreset.customFlags.filter((f: LLMFlags) => f !== flag)
            }
            else{
                activePreset.customFlags.push(flag as LLMFlags)
            }
        }} styled={activePreset.customFlags.includes(flag as LLMFlags) ? 'primary' : 'outlined'}>
            {name}
        </Button>
    {/snippet}

    <Accordion styled name={language.customFlags}>
        <Check bind:check={activePreset.enableCustomFlags} name={language.enableCustomFlags}/>


        {#if activePreset.enableCustomFlags}
            {@render CustomFlagButton('hasImageInput', 0)}
            {@render CustomFlagButton('hasImageOutput', 1)}
            {@render CustomFlagButton('hasAudioInput', 2)}
            {@render CustomFlagButton('hasAudioOutput', 3)}
            {@render CustomFlagButton('hasPrefill', 4)}
            {@render CustomFlagButton('hasCache', 5)}
            {@render CustomFlagButton('hasFullSystemPrompt', 6)}
            {@render CustomFlagButton('hasFirstSystemPrompt', 7)}
            {@render CustomFlagButton('hasStreaming', 8)}
            {@render CustomFlagButton('requiresAlternateRole', 9)}
            {@render CustomFlagButton('mustStartWithUserInput', 10)}
            {@render CustomFlagButton('hasVideoInput', 12)}
            {@render CustomFlagButton('OAICompletionTokens', 13)}
            {@render CustomFlagButton('DeveloperRole', 14)}
            {@render CustomFlagButton('geminiThinking', 15)}
            {@render CustomFlagButton('geminiBlockOff', 16)}
            {@render CustomFlagButton('deepSeekPrefix', 17)}
            {@render CustomFlagButton('deepSeekThinkingInput', 18)}
            {@render CustomFlagButton('deepSeekThinkingOutput', 19)}
            {@render CustomFlagButton('noCivilIntegrity', 20)}
            {@render CustomFlagButton('claudeThinking', 21)}
            {@render CustomFlagButton('claudeAdaptiveThinking', 22)}
            {@render CustomFlagButton('claudeXHighEffort', 23)}
            {@render CustomFlagButton('deepSeekThinkingToggle', 24)}
            {@render CustomFlagButton('geminiThinkingLevel', 28)}

        {/if}
    </Accordion>

    <Accordion styled name={language.moduleIntergration} help="moduleIntergration">
        <TextAreaInput bind:value={activePreset.moduleIntergration} fullwidth height={"32"} autocomplete="off"/>
    </Accordion>

    <Accordion styled name={language.tools}>
        <Check name={language.search} check={activePreset.modelTools.includes('search')} onChange={() => {
            if(activePreset.modelTools.includes('search')){
                activePreset.modelTools = activePreset.modelTools.filter((tool: string) => tool !== 'search')
            }
            else{
                activePreset.modelTools.push('search')
            }
        }} />
    </Accordion>

    <Accordion styled name={language.regexScript}>
        <RegexList bind:value={activePreset.regex} buttons />
    </Accordion>

    <Accordion styled name={language.icon}>
        <div class="p-2 rounded-md border border-darkborderc flex flex-col items-center gap-2">
            <span>
                {language.preview}
            </span>
            <div class="flex items-center justify-center gap-2">
                {#if presetMeta.activeImage}
                    <img src={presetMeta.activeImage} alt="icon" class="w-6 h-6 rounded-md" decoding="async"/>
                    <span class="text-textcolor2">{presetMeta.activeName}</span>
                {:else}
                    <span class="text-textcolor2">{language.noImages}</span>
                {/if}
            </div>
        </div>
        <button class="mt-2 text-textcolor2 hover:text-textcolor focus-within:text-textcolor" onclick={async () => {
            const sel = await selectSingleFile(['png', 'jpg', 'jpeg', 'webp'])
            if (!sel) return
            const canvas = document.createElement('canvas')
            const ctx = canvas.getContext('2d')
            if (!ctx) return
            const img = new Image()
            const bytes = new Uint8Array(sel.data)
            const blob = new Blob([bytes], {type: getMimeType(sel.name)})
            const objectUrl = URL.createObjectURL(blob)
            img.src = objectUrl
            try {
                await img.decode()
                canvas.width = 48
                canvas.height = 48
                ctx.drawImage(img, 0, 0, 48, 48)
                const data = canvas.toDataURL('image/jpeg', 0.7)
                await updateActivePreset({ image: data })
                activePresetMeta = { ...activePresetMeta, image: data }
                lastPresetSnapshot = JSON.stringify({
                    ...$state.snapshot(activePreset),
                    name: activePresetMeta.name,
                    image: data,
                })
            } finally {
                img.src = ''
                URL.revokeObjectURL(objectUrl)
            }
        }}>
            <UploadIcon />
        </button>
    </Accordion>
    {#if submenu !== -1}
        <Button onclick={() => {$openPresetList = true}} className="mt-4">{language.presets}</Button>
    {/if}
{/if}

{#if submenu === 2 || submenu === -1}
    {#if !activePreset.promptTemplate}
        <span class="text-textcolor">{language.mainPrompt} <Help key="mainprompt"/></span>
        <TextAreaInput fullwidth autocomplete="off" height={"32"} bind:value={activePreset.mainPrompt}></TextAreaInput>
        <span class="text-textcolor2 mb-6 text-sm mt-2">{tokens.mainPrompt} {language.tokens}</span>
        <span class="text-textcolor">{language.jailbreakPrompt} <Help key="jailbreak"/></span>
        <TextAreaInput fullwidth autocomplete="off" height={"32"} bind:value={activePreset.jailbreak}></TextAreaInput>
        <span class="text-textcolor2 mb-6 text-sm mt-2">{tokens.jailbreak} {language.tokens}</span>
        <span class="text-textcolor">{language.globalNote} <Help key="globalNote"/></span>
        <TextAreaInput fullwidth autocomplete="off" height={"32"} bind:value={activePreset.globalNote}></TextAreaInput>
        <span class="text-textcolor2 mb-6 text-sm mt-2">{tokens.globalNote} {language.tokens}</span>
        <span class="text-textcolor mb-2 mt-4">{language.formatingOrder} <Help key="formatOrder"/></span>
        <DropList bind:list={activePreset.formatingOrder} />
        <div class="flex items-center mt-4">
            <Check bind:check={activePreset.promptPreprocess} name={language.promptPreprocess}/>
        </div>
    {:else if submenu === 2}
        <PromptSettings mode='inline' />
    {/if}
{/if}


{#if activePreset.promptTemplate && submenu === -1}
    <div class="mt-2">
        <Button onclick={goPromptTemplate} size="sm">{language.promptTemplate}</Button>
    </div>
{/if}
{#if submenu === -1}
    <Button onclick={() => {$openPresetList = true}} className="mt-4">{language.presets}</Button>
{/if}
