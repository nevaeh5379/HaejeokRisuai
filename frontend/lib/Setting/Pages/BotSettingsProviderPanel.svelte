<script lang="ts">
    import * as m from "src/paraglide/messages";
    import Help from "src/lib/Others/Help.svelte";
    import { customProviderStore } from "src/ts/plugins/plugins.svelte";
    import { isTauri } from "src/ts/core/platform";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import TextAreaInput from "src/lib/UI/GUI/TextAreaInput.svelte";
    import NumberInput from "src/lib/UI/GUI/NumberInput.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import BotSettingsProviderSection from "./BotSettingsProviderSection.svelte";
    import BotSettingsOpenRouterPanel from "./BotSettingsOpenRouterPanel.svelte";
    import BotSettingsNanoGPTPanel from "./BotSettingsNanoGPTPanel.svelte";
    import BotSettingsOllamaPanel from "./BotSettingsOllamaPanel.svelte";
    import BotSettingsReverseProxyPanel from "./BotSettingsReverseProxyPanel.svelte";
    import GoogleSafetySettings from "./GoogleSafetySettings.svelte";
    import ChatFormatSettings from "./ChatFormatSettings.svelte";
    import {
        type BotPresetSettings,
        type BotSettings,
        type NanoGPTInputMode,
        type ProviderRole,
    } from "./BotSettingsHelpers";

    const echoPlaceholder = "The message you want to receive as the bot's response\n(e.g., Lumi tilts her head, her white hair sliding down as her pretty green and aqua eyes sparkle…)";

    interface Props {
        appSettings: BotSettings;
        activePreset: BotPresetSettings;
        providerModelRole: ProviderRole;
        nanogptInputModes: Record<ProviderRole, NanoGPTInputMode>;
        isProviderOpen: (key: string, inUse: boolean) => boolean;
        toggleProvider: (key: string, inUse: boolean) => void;
        toggleAllProviders: () => void;
        clearVertexToken: () => void;
        usesGoogle: boolean;
        usesVertex: boolean;
        usesOpenAI: boolean;
        usesAnthropicOrAWS: boolean;
        usesOpenRouter: boolean;
        usesNanoGPT: boolean;
        usesOllamaLocal: boolean;
        usesOllamaCloud: boolean;
        usesReverseProxy: boolean;
        usesMistral: boolean;
        usesCohere: boolean;
        usesNovelAI: boolean;
        usesNovelList: boolean;
        usesMancer: boolean;
        usesHorde: boolean;
        usesKobold: boolean;
        usesTextGen: boolean;
        usesOoba: boolean;
        usesCustomPlugin: boolean;
        usesEcho: boolean;
    }

    let {
        appSettings = $bindable(),
        activePreset = $bindable(),
        providerModelRole = $bindable(),
        nanogptInputModes = $bindable(),
        isProviderOpen,
        toggleProvider,
        toggleAllProviders,
        clearVertexToken,
        usesGoogle,
        usesVertex,
        usesOpenAI,
        usesAnthropicOrAWS,
        usesOpenRouter,
        usesNanoGPT,
        usesOllamaLocal,
        usesOllamaCloud,
        usesReverseProxy,
        usesMistral,
        usesCohere,
        usesNovelAI,
        usesNovelList,
        usesMancer,
        usesHorde,
        usesKobold,
        usesTextGen,
        usesOoba,
        usesCustomPlugin,
        usesEcho,
    }: Props = $props();
</script>

<div class="flex flex-col gap-3">
    <div class="flex items-center justify-between pb-1 border-b border-darkborderc/60 text-xs">
        <span class="text-textcolor2 font-medium">Click any provider to configure its API Key &amp; options</span>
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
        <BotSettingsProviderSection title="Google AI Studio" open={isProviderOpen('google', usesGoogle)} inUse={usesGoogle} onclick={() => toggleProvider('google', usesGoogle)}>
            <span class="text-xs text-textcolor2">API Key</span>
            <TextInput marginBottom={false} size="sm" placeholder="AIza..." hideText={appSettings.hideApiKey} bind:value={appSettings.google.accessToken} />
            <GoogleSafetySettings />
        </BotSettingsProviderSection>

        <BotSettingsProviderSection title="Google Cloud Vertex AI" open={isProviderOpen('vertex', usesVertex)} inUse={usesVertex} onclick={() => toggleProvider('vertex', usesVertex)}>
            <span class="text-xs text-textcolor2">Project ID</span>
            <TextInput marginBottom={false} size="sm" placeholder="..." bind:value={appSettings.google.projectId} oninput={clearVertexToken} />

            <span class="text-xs text-textcolor2">Vertex Client Email</span>
            <TextInput marginBottom={false} size="sm" placeholder="..." bind:value={appSettings.vertexClientEmail} oninput={clearVertexToken} />

            <span class="text-xs text-textcolor2">Vertex Private Key</span>
            <TextInput marginBottom={false} size="sm" placeholder="..." hideText={appSettings.hideApiKey} bind:value={appSettings.vertexPrivateKey} oninput={clearVertexToken} />

            <span class="text-xs text-textcolor2">Region</span>
            <SelectInput value={appSettings.vertexRegion} onchange={(event: Event & { currentTarget: EventTarget & HTMLSelectElement }) => { appSettings.vertexRegion = event.currentTarget.value; clearVertexToken(); }}>
                <OptionInput value="global">global</OptionInput>
                <OptionInput value="us-central1">us-central1</OptionInput>
                <OptionInput value="us-west1">us-west1</OptionInput>
            </SelectInput>
            <GoogleSafetySettings />
        </BotSettingsProviderSection>

        <BotSettingsProviderSection title="OpenAI" open={isProviderOpen('openai', usesOpenAI)} inUse={usesOpenAI} onclick={() => toggleProvider('openai', usesOpenAI)}>
            <span class="text-xs text-textcolor2">OpenAI {m.apiKey()} <Help key="oaiapikey"/></span>
            <TextInput hideText={appSettings.hideApiKey} marginBottom={false} size="sm" bind:value={appSettings.openAIKey} placeholder="sk-..." />
        </BotSettingsProviderSection>

        <BotSettingsProviderSection title="Anthropic Claude" open={isProviderOpen('anthropic', usesAnthropicOrAWS)} inUse={usesAnthropicOrAWS} onclick={() => toggleProvider('anthropic', usesAnthropicOrAWS)}>
            <span class="text-xs text-textcolor2">Claude {m.apiKey()}</span>
            <TextInput hideText={appSettings.hideApiKey} marginBottom={false} size="sm" placeholder="sk-ant-..." bind:value={appSettings.claudeAPIKey} />
        </BotSettingsProviderSection>

        <BotSettingsOpenRouterPanel bind:appSettings bind:activePreset bind:providerModelRole open={isProviderOpen('openrouter', usesOpenRouter)} inUse={usesOpenRouter} onToggle={() => toggleProvider('openrouter', usesOpenRouter)} />
        <BotSettingsNanoGPTPanel bind:appSettings bind:activePreset bind:providerModelRole bind:nanogptInputModes open={isProviderOpen('nanogpt', usesNanoGPT)} inUse={usesNanoGPT} onToggle={() => toggleProvider('nanogpt', usesNanoGPT)} />
        <BotSettingsOllamaPanel bind:appSettings bind:activePreset bind:providerModelRole open={isProviderOpen('ollama', usesOllamaLocal || usesOllamaCloud)} inUse={usesOllamaLocal || usesOllamaCloud} onToggle={() => toggleProvider('ollama', usesOllamaLocal || usesOllamaCloud)} />
        <BotSettingsReverseProxyPanel bind:appSettings bind:activePreset bind:providerModelRole open={isProviderOpen('proxy', usesReverseProxy)} inUse={usesReverseProxy} onToggle={() => toggleProvider('proxy', usesReverseProxy)} />

        <BotSettingsProviderSection title="Mistral AI" open={isProviderOpen('mistral', usesMistral)} inUse={usesMistral} onclick={() => toggleProvider('mistral', usesMistral)}>
            <span class="text-xs text-textcolor2">Mistral {m.apiKey()}</span>
            <TextInput hideText={appSettings.hideApiKey} marginBottom={false} size="sm" placeholder="..." bind:value={appSettings.mistralKey} />
        </BotSettingsProviderSection>

        <BotSettingsProviderSection title="Cohere" open={isProviderOpen('cohere', usesCohere)} inUse={usesCohere} onclick={() => toggleProvider('cohere', usesCohere)}>
            <span class="text-xs text-textcolor2">Cohere {m.apiKey()}</span>
            <TextInput hideText={appSettings.hideApiKey} marginBottom={false} size="sm" placeholder="..." bind:value={appSettings.cohereAPIKey} />
        </BotSettingsProviderSection>

        <BotSettingsProviderSection title="NovelAI" open={isProviderOpen('novelai', usesNovelAI)} inUse={usesNovelAI} onclick={() => toggleProvider('novelai', usesNovelAI)}>
            <span class="text-xs text-textcolor2">NovelAI Bearer Token</span>
            <TextInput marginBottom={false} size="sm" bind:value={appSettings.novelai.token} />
        </BotSettingsProviderSection>

        <BotSettingsProviderSection title="NovelList" open={isProviderOpen('novellist', usesNovelList)} inUse={usesNovelList} onclick={() => toggleProvider('novellist', usesNovelList)}>
            <span class="text-xs text-textcolor2">NovelList {m.apiKey()}</span>
            <TextInput hideText={appSettings.hideApiKey} marginBottom={false} size="sm" placeholder="..." bind:value={appSettings.novellistAPI} />
        </BotSettingsProviderSection>

        <BotSettingsProviderSection title="Mancer" open={isProviderOpen('mancer', usesMancer)} inUse={usesMancer} onclick={() => toggleProvider('mancer', usesMancer)}>
            <span class="text-xs text-textcolor2">Mancer {m.apiKey()}</span>
            <TextInput hideText={appSettings.hideApiKey} marginBottom={false} size="sm" placeholder="..." bind:value={appSettings.mancerHeader} />
        </BotSettingsProviderSection>

        <BotSettingsProviderSection title="AI Horde" open={isProviderOpen('horde', usesHorde)} inUse={usesHorde} onclick={() => toggleProvider('horde', usesHorde)}>
            <span class="text-xs text-textcolor2">Horde {m.apiKey()}</span>
            <TextInput hideText={appSettings.hideApiKey} marginBottom={false} size="sm" bind:value={appSettings.hordeConfig.apiKey} />
            <ChatFormatSettings />
        </BotSettingsProviderSection>

        <BotSettingsProviderSection title="Kobold" open={isProviderOpen('kobold', usesKobold)} inUse={usesKobold} onclick={() => toggleProvider('kobold', usesKobold)}>
            <span class="text-xs text-textcolor2">Kobold URL</span>
            <TextInput marginBottom={false} size="sm" bind:value={activePreset.koboldURL} />
            <ChatFormatSettings />
        </BotSettingsProviderSection>

        <BotSettingsProviderSection title="TextGen WebUI" open={isProviderOpen('textgen', usesTextGen)} inUse={usesTextGen} onclick={() => toggleProvider('textgen', usesTextGen)}>
            <span class="text-xs text-textcolor2">Blocking {m.providerURL()}</span>
            <TextInput marginBottom={false} size="sm" bind:value={activePreset.textgenWebUIBlockingURL} placeholder="https://..." />
            <span class="text-draculared text-xs">You must use textgen webui with --public-api</span>

            <span class="text-xs text-textcolor2 mt-1">Stream {m.providerURL()}</span>
            <TextInput marginBottom={false} size="sm" bind:value={activePreset.textgenWebUIStreamURL} placeholder="wss://..." />
            {#if !isTauri}
                <span class="text-draculared text-xs">You are using web version. You must use ngrok or tunnels for local WebUI.</span>
            {/if}
            <span class="text-draculared text-xs">Warning: For Ooba version over 1.7, use "Ooba" as model, and use url like http://127.0.0.1:5000/v1/chat/completions</span>
        </BotSettingsProviderSection>

        <BotSettingsProviderSection title="Ooba" open={isProviderOpen('ooba', usesOoba)} inUse={usesOoba} onclick={() => toggleProvider('ooba', usesOoba)}>
            <span class="text-xs text-textcolor2">Ooba {m.providerURL()}</span>
            <TextInput marginBottom={false} size="sm" bind:value={activePreset.textgenWebUIBlockingURL} placeholder="https://..." />
        </BotSettingsProviderSection>

        <BotSettingsProviderSection title={m.plugin()} open={isProviderOpen('plugin', usesCustomPlugin)} inUse={usesCustomPlugin} onclick={() => toggleProvider('plugin', usesCustomPlugin)}>
            <SelectInput bind:value={activePreset.currentPluginProvider}>
                <OptionInput value="">None</OptionInput>
                {#each $customProviderStore as plugin (plugin)}
                    <OptionInput value={plugin}>{plugin}</OptionInput>
                {/each}
            </SelectInput>
        </BotSettingsProviderSection>

        <BotSettingsProviderSection title="Echo Model" open={isProviderOpen('echo', usesEcho)} inUse={usesEcho} onclick={() => toggleProvider('echo', usesEcho)}>
            <span class="text-xs text-textcolor2">Echo Message</span>
            <TextAreaInput bind:value={appSettings.echoMessage} placeholder={echoPlaceholder} />
            <span class="text-xs text-textcolor2 mt-1">Echo Delay (Seconds)</span>
            <NumberInput marginBottom={false} size="sm" bind:value={appSettings.echoDelay} min={0} />
        </BotSettingsProviderSection>
    </div>
</div>
