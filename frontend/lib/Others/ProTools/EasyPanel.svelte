<script lang="ts">

  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import { PRESET_SETTING_KEYS, createPresetSettings, type PresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
  import { language } from "src/lang";
    import ClaudeThinkingSeparateParams from "src/lib/Setting/Pages/ClaudeThinkingSeparateParams.svelte";
    import SegmentedControl from "src/lib/UI/GUI/SegmentedControl.svelte";
    import SliderInput from "src/lib/UI/GUI/SliderInput.svelte";
    import ModelList from "src/lib/UI/ModelList.svelte";
    import { easyPanelStore } from "src/ts/core/stores.svelte";
    import Help from "../Help.svelte";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import CheckInput from "src/lib/UI/GUI/CheckInput.svelte";
    import AllSeperateParameters from "../AllSeperateParameters.svelte";
    import { onMount } from "svelte";
    import { XIcon } from "@lucide/svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import CustomModelsSettings from "src/lib/Setting/Pages/Advanced/CustomModelsSettings.svelte";

    let selectedOption = $state('models');
    let selectedParameterOption = $state('memory')
    let parameterModelSelection = $state('')

    const rootKeys = [
        "doNotChangeSeperateModels",
        "epEnabled",
        "disableSeperateParameterChangeOnPresetChange",
        "seperateParametersByModel",
    ] as const;
    const settingsDefaults = {
        doNotChangeSeperateModels: false,
        epEnabled: false,
        disableSeperateParameterChangeOnPresetChange: false,
        seperateParametersByModel: false,
    };
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(rootKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(rootKeys);
        },
    });
    const settings = $derived({
        ...settingsDefaults,
        ...(settingsQuery.data ?? {}),
    });
    const presetQuery = createSqlQuery({
        domains: ["preset"],
        query: async () => {
            const sql = await getSqlStorage();
            const active = await sql.preset.active.get();
            let targetId = active?.id ?? null;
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
            const raw = await sql.preset.read(
                targetId,
                "id",
                "position",
                "name",
                "image",
                ...PRESET_SETTING_KEYS,
            );
            return {
                id: targetId,
                name: raw.name ?? "",
                image: raw.image ?? "",
                settings: createPresetSettings(raw),
            };
        },
    });

    let doNotChangeSeperateModels = $state(false);
    let epEnabled = $state(false);
    let disableSeperateParameterChangeOnPresetChange = $state(false);
    let seperateParametersByModel = $state(false);
    let seperateParametersEnabled = $state(false);
    let aiModel = $state("");
    let subModel = $state("");
    let seperateModels = $state({ memory: "", translate: "", emotion: "", otherAx: "" });
    let seperateParameters = $state<PresetSettings["seperateParameters"]>({
        memory: {},
        emotion: {},
        translate: {},
        otherAx: {},
        overrides: {},
    });
    let settingsLoaded = false;
    let presetLoaded = false;
    let isPersistingSettings = false;
    let lastSettingsSnapshot = "";
    let lastPresetSnapshot = "";

    $effect(() => {
        if (settingsQuery.data == null || isPersistingSettings) return;
        const data = settings;
        const snapshot = JSON.stringify(data);
        if (!settingsLoaded || snapshot !== lastSettingsSnapshot) {
            settingsLoaded = true;
            doNotChangeSeperateModels = data.doNotChangeSeperateModels;
            epEnabled = data.epEnabled ?? false;
            disableSeperateParameterChangeOnPresetChange =
                data.disableSeperateParameterChangeOnPresetChange ?? false;
            seperateParametersByModel =
                data.seperateParametersByModel ?? false;
            lastSettingsSnapshot = snapshot;
        }
    });

    $effect(() => {
        const data = presetQuery.data;
        if (!data) return;
        const snapshot = JSON.stringify({
            seperateParametersEnabled: data.settings.seperateParametersEnabled,
            aiModel: data.settings.aiModel,
            subModel: data.settings.subModel,
            seperateModels: data.settings.seperateModels,
            seperateParameters: data.settings.seperateParameters,
        });
        if (!presetLoaded || snapshot !== lastPresetSnapshot) {
            presetLoaded = true;
            seperateParametersEnabled = data.settings.seperateParametersEnabled;
            aiModel = data.settings.aiModel;
            subModel = data.settings.subModel;
            seperateModels = { ...data.settings.seperateModels };
            seperateParameters = structuredClone($state.snapshot(data.settings.seperateParameters));
            lastPresetSnapshot = snapshot;
        }
    });

    $effect(() => {
        const snapshot = JSON.stringify({
            doNotChangeSeperateModels,
            epEnabled,
            disableSeperateParameterChangeOnPresetChange,
            seperateParametersByModel,
        });
        if (!settingsLoaded || snapshot === lastSettingsSnapshot) return;
        lastSettingsSnapshot = snapshot;
        isPersistingSettings = true;
        void (async () => {
            try {
                const sql = await getSqlStorage();
                await sql.setting.set("doNotChangeSeperateModels", doNotChangeSeperateModels);
                await sql.setting.set("epEnabled", epEnabled);
                await sql.setting.set("disableSeperateParameterChangeOnPresetChange", disableSeperateParameterChangeOnPresetChange);
                await sql.setting.set("seperateParametersByModel", seperateParametersByModel);
            } finally {
                isPersistingSettings = false;
            }
        })();
    });

    $effect(() => {
        const snapshot = JSON.stringify({
            seperateParametersEnabled,
            aiModel,
            subModel,
            seperateModels,
            seperateParameters,
        });
        if (!presetLoaded || snapshot === lastPresetSnapshot) return;
        lastPresetSnapshot = snapshot;
        void (async () => {
            const patch = {
                seperateParametersEnabled,
                aiModel,
                subModel,
                seperateModels,
                seperateParameters,
            };
            const sql = await getSqlStorage();
            const active = await sql.preset.active.get();
            let targetId = active?.id ?? null;
            if (!targetId) {
                const first = await sql.preset.list({ offset: 0, limit: 1 });
                targetId = first[0]?.id ?? null;
            }
            if (!targetId) return;
            await sql.preset.update(targetId, patch);
        })();
    });

    let hasEPRequirements = $derived.by(() => {
        return  seperateParametersEnabled &&
                doNotChangeSeperateModels &&
                seperateModels &&
                epEnabled &&
                disableSeperateParameterChangeOnPresetChange
    })

    function ensureParameterOverride(modelId: string) {
        if (!modelId) return;
        if (!seperateParameters.overrides[modelId]) {
            seperateParameters = {
                ...seperateParameters,
                overrides: { ...seperateParameters.overrides, [modelId]: {} },
            };
        }
    }

    const onClose = () => {
        easyPanelStore.open = false
    }

</script>

<div class="fixed z-[920] w-dvw h-dvh top-0 left-0 pointer-events-none flex justify-stretch items-stretch">
    <div class="m-4 p-4 bg-bgcolor/80 backdrop-blur-sm rounded-lg shadow-lg pointer-events-auto flex-1 flex flex-col overflow-y-auto">
        <h2 class="text-lg font-bold mb-2 flex items-center">
            {language.easyPanel}
            <div class="ml-2 bg-blue-800 p-1 rounded text-sm">Beta</div>
            <button class="ml-auto p-1 rounded hover:bg-selected" onclick={() => {
                onClose()
            }}>
                <XIcon size={28} class="ml-auto hover:bg-selected rounded"></XIcon>
            </button>
        </h2>
        <SegmentedControl
            options={[
                { label: language.model, value: 'models' },
                { label: language.parameters, value: 'parameters' },
                { label: language.customModels, value: 'customModels' },
                { label: language.settings, value: 'settings' },
            ]}
            bind:value={selectedOption}
            size="md"
        />

        {#if !hasEPRequirements}
            <div class="mt-4 p-4 bg-yellow-100 text-yellow-800 rounded">
                {language.epRequirementsNotMet}
            </div>

            <Button className="mt-4" onclick={() => {
                seperateParametersEnabled = true
                doNotChangeSeperateModels = true
                seperateModels = {
                    memory: '',
                    translate: '',
                    emotion: '',
                    otherAx: ''
                }
                epEnabled = true
                disableSeperateParameterChangeOnPresetChange = true
            }}>
                {language.run}
            </Button>

        {:else if selectedOption === 'models'}
             <div class="w-full grid grid-cols-1 md:grid-cols-2 gap-4 mt-4 justify-center items-center">
                <div class="col-span-1">
                    <span class="text-textcolor">{language.mainModel}</span>
                    <ModelList bind:value={aiModel} blankable excludesPrefix="plugin" />
                </div>
                <div class="col-span-1">
                    <span class="text-textcolor">{language.submodel}</span>
                    <ModelList bind:value={subModel} blankable excludesPrefix="plugin" />
                </div>
                <div class="col-span-1">
                    <span class="text-textcolor">{language.longTermMemory}</span>
                    <ModelList bind:value={seperateModels.memory} blankable excludesPrefix="plugin" />
                </div>
                <div class="col-span-1">
                    <span class="text-textcolor">{language.translator}</span>
                    <ModelList bind:value={seperateModels.translate} blankable excludesPrefix="plugin" />
                </div>
                <div class="col-span-1">
                    <span class="text-textcolor">{language.emotionImage}</span>
                    <ModelList bind:value={seperateModels.emotion} blankable excludesPrefix="plugin" />
                </div>

                <div class="col-span-1">
                    <span class="text-textcolor">{language.others}</span>
                    <ModelList bind:value={seperateModels.otherAx} blankable excludesPrefix="plugin" />
                </div>

            </div>
        {/if}
        {#if selectedOption === 'parameters'}

            {#if seperateParametersByModel}

                <ModelList bind:value={parameterModelSelection} blankable excludesPrefix="plugin" onChange={(v) => {
                    ensureParameterOverride(v)
                }}/>

                {#if parameterModelSelection !== '' && seperateParameters.overrides[parameterModelSelection]}
                    <AllSeperateParameters bind:value={seperateParameters.overrides[parameterModelSelection]} withImportExport paramKey={parameterModelSelection} />

                {/if}
            {:else}
                <SegmentedControl
                    options={[
                        { label: language.longTermMemory, value: 'memory' },
                        { label: language.translator, value: 'translate' },
                        { label: language.emotionImage, value: 'emotion' },
                        { label: language.others, value: 'otherAx' },
                    ]}
                    bind:value={selectedParameterOption}
                    size="md"
                />
                <div class="w-full mt-4 flex flex-col">
                    {#if selectedParameterOption === 'memory'}
                        <AllSeperateParameters bind:value={seperateParameters.memory} withImportExport paramKey="memory" />
                    {:else if selectedParameterOption === 'translate'}
                        <AllSeperateParameters bind:value={seperateParameters.translate} withImportExport paramKey="translate" />
                    {:else if selectedParameterOption === 'emotion'}
                        <AllSeperateParameters bind:value={seperateParameters.emotion} withImportExport paramKey="emotion" />
                    {:else if selectedParameterOption === 'otherAx'}
                        <AllSeperateParameters bind:value={seperateParameters.otherAx} withImportExport paramKey="otherAx" />
                    {/if}
                </div>

            {/if}
        {:else if selectedOption === 'customModels'}
            <CustomModelsSettings noAccordion />
        {:else if selectedOption === 'settings'}
             <CheckInput name={language.seperateParametersByModel} bind:check={seperateParametersByModel}/>
        {/if}
    </div>
</div>
