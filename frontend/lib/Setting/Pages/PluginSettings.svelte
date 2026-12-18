<script lang="ts">

import { PlusIcon, TrashIcon, LinkIcon, CodeXmlIcon, PowerIcon, PowerOffIcon } from "@lucide/svelte";
    import { language } from "src/lang";
    import { alertConfirm, alertMd, alertSelect } from "src/ts/alert";
    import { TriangleAlert } from '@lucide/svelte';

    import { hotReloading } from "src/ts/stores.svelte";
    import type { PluginMetadata } from "@risuai/protocol/domain/pluginTypes.ts";
    import { storageVersion } from "src/ts/storage/sql/storageEvents.svelte";
    import { checkPluginUpdate, createBlankPlugin, importPlugin, loadPlugins, togglePluginEnabled, updatePlugin } from "src/ts/plugins/plugins.svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import NumberInput from "src/lib/UI/GUI/NumberInput.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import CheckInput from "src/lib/UI/GUI/CheckInput.svelte";
    import TextAreaInput from "src/lib/UI/GUI/TextAreaInput.svelte";
    import { hotReloadPluginFiles } from "src/ts/plugins/apiV3/developMode";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { downloadFile } from "src/ts/files/downloadFile";

    let showParams = $state<number[]>([])
    let plugins = $state<PluginMetadata[]>([])
    let isLoading = $state(true)
    let loadFailed = $state(false)

    async function loadPluginSettings() {
        isLoading = true
        loadFailed = false
        try {
            const storage = await getSqlStorage()
            plugins = await storage.plugin.loadAll()
        } catch {
            loadFailed = true
        } finally {
            isLoading = false
        }
    }

    async function savePluginArg(plugin: PluginMetadata) {
        const storage = await getSqlStorage()
        await storage.plugin.upsert($state.snapshot(plugin))
    }

    $effect(() => {
        void storageVersion.plugin
        void loadPluginSettings()
    })
</script>

<h2 class="mb-2 text-2xl font-bold mt-2">{language.plugin}</h2>

<span class="text-draculared text-xs mb-4">{language.pluginWarn}</span>

{#if isLoading}
    <div role="status" class="text-textcolor2 py-4">{language.loading}...</div>
{:else if loadFailed}
    <div role="alert" class="text-textcolor2 py-4">
        <p>{language.pluginLoadFailed}</p>
        <button class="mt-2 hover:text-textcolor cursor-pointer" onclick={loadPluginSettings}>
            {language.pluginLoadRetry}
        </button>
    </div>
{:else}
<div class="border-solid border-darkborderc p-2 flex flex-col border-1">
    {#if !plugins || plugins.length === 0}
        <span class="text-textcolor2">{language.noPlugins}</span>
    {/if}
    {#each plugins as plugin, i (plugin.id)}
        {#if i!==0}
        <div
            class="border-darkborderc mt-2 mb-2 w-full border-solid border-b-1 seperator"
        ></div>
        {/if}
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <div class="flex gap-2" aria-labelledby="show-params" role='button' tabindex="0" onclick={() => {
            if(showParams.includes(i)){
                showParams.splice(showParams.indexOf(i),1)
            }
            else{
                showParams.push(i)
            }
        }}>
            <div class="font-bold grow">
                <span>
                    {plugin.displayName ?? plugin.name}
                </span>
                {#if hotReloading.includes(plugin.name)}
                    <span class="text-sm rounded bg-amber-700 ml-2 px-2 py-1 text-white">
                        Hot
                    </span>
                {/if}
            </div>
            {#if plugin.version === 2 || plugin.version === "2.1"}
                <button class="text-yellow-400 hover:gray-200 cursor-pointer" onclick={() => {
                    alertMd(language.pluginV2Warning);
                }} >
                    <TriangleAlert />
                </button>
            {/if}

            {#if plugin.customLink}
                {#each plugin.customLink as link}
                    {#if typeof link.link === "string" && (link.link.startsWith("http://") || link.link.startsWith("https://"))}
                        <a
                            href={link.link}
                            target="_blank"
                            rel="nofollow noopener noreferrer"
                            class="text-textcolor2 hover:text-textcolor cursor-pointer"
                            title={link.hoverText}
                        >
                            <LinkIcon></LinkIcon>
                        </a>
                    {/if}
                {/each}
            {/if}

            {#if plugin.updateURL}
                {#await checkPluginUpdate(plugin) then updateInfo}
                    {#if updateInfo}
                        <button
                            class="text-green-400 hover:gray-200 cursor-pointer"
                            onclick={async () => {
                                const v = await alertConfirm(
                                    language.pluginUpdateFoundInstallIt
                                );
                                if (v) {
                                    updatePlugin(plugin)
                                }
                            }}
                        >
                            <PlusIcon />
                        </button>
                    {/if}
                {/await}
            {/if}

            <button
                class="textcolor2 hover:gray-200 cursor-pointer"
                onclick={async (e) => {
                    await togglePluginEnabled(plugin.id)
                    e.preventDefault()
                }}
            >
                {#if plugin.enabled}
                    <PowerIcon />
                {:else}
                    <PowerOffIcon />
                {/if}
            </button>

            <!--Also, remove button.-->
            <button
                class="textcolor2 hover:gray-200 cursor-pointer"
                onclick={async () => {
                    const v = await alertConfirm(
                        language.removeConfirm +
                            (plugin.displayName ?? plugin.name),
                    );
                    if (v) {
                        const storage = await getSqlStorage();
                        const active = await storage.preset.active.get();
                        const targetId =
                            active?.id ??
                            (await storage.preset.list({ offset: 0, limit: 1 }))[0]?.id ??
                            null;
                        if (targetId) {
                            const fields = await storage.preset.read(
                                targetId,
                                "currentPluginProvider",
                            );
                            if (fields.currentPluginProvider === plugin.name) {
                                await storage.preset.update(targetId, {
                                    currentPluginProvider: "",
                                });
                            }
                        }
                        await storage.plugin.delete(plugin.id);
                        await loadPlugins()
                    }
                }}
            >
                <TrashIcon />
            </button>
        </div>
        {#if plugin.version === 1}
            <span class="text-draculared text-xs">
                {language.pluginVersionWarn
                    .replace("{{plugin_version}}", "API V1")
                    .replace("{{required_version}}", "API V3")}
            </span>
            <!--List up args-->
        {:else if Object.keys(plugin.arguments).filter((i) => !i.startsWith("hidden_")).length > 0 && showParams.includes(i)}
            <div class="flex flex-col mt-2 bg-dark-900/50 p-3">
                {#each Object.keys(plugin.arguments) as arg}
                    {#if !arg.startsWith("hidden_")}
                        {#if typeof(plugin?.argMeta?.[arg]?.divider) === 'string'}
                            {#if plugin?.argMeta?.[arg]?.divider}
                                <div class="flex items-center mt-6">
                                    <div aria-hidden="true" class="w-full border-t border-darkborderc"></div>
                                    <div class="relative flex justify-center">
                                        <span class="px-2 text-sm text-textarea text-nowrap">{plugin?.argMeta?.[arg]?.divider}</span>
                                    </div>
                                    <div aria-hidden="true" class="w-full border-t border-darkborderc"></div>
                                </div>
                            {:else}
                                <div aria-hidden="true" class="w-full border-t border-darkborderc mt-6"></div>
                            {/if}
                        {/if}
                        <span class="mb-2 mt-6">{plugin?.argMeta?.[arg]?.name || arg}</span>
                        {#if plugin?.argMeta?.[arg]?.description}
                            <span class="mb-2 text-sm text-textcolor2">{plugin?.argMeta?.[arg]?.description}</span>
                        {/if}
                        {#if Array.isArray(plugin.arguments[arg])}
                            <SelectInput
                                className="mt-2 mb-4"
                                bind:value={
                                    plugins[i].realArg[arg] as string
                                }
                                onchange={() => void savePluginArg(plugins[i])}
                            >
                                {#each plugin.arguments[arg] as a}
                                    <OptionInput value={a}>a</OptionInput>
                                {/each}
                            </SelectInput>
                        {:else if plugin.arguments[arg] === "string"}

                            {#if plugin?.argMeta?.[arg]?.textarea}
                                <TextAreaInput
                                    bind:value={
                                        plugins[i].realArg[arg] as string
                                    }
                                    onInput={() => void savePluginArg(plugins[i])}
                                    placeholder={plugin?.argMeta?.[arg]?.placeholder}
                                />
                            {:else if plugin?.argMeta?.[arg]?.radio}
                                {#each plugin?.argMeta?.[arg]?.radio?.split(",") as radioOption}
                                    <CheckInput
                                        check={plugins[i].realArg[arg] === (radioOption.split('|').at(-1))}
                                        onChange={(e) => {
                                            if(e){
                                                const nextValue = radioOption.split('|').at(-1) ?? ''
                                                plugins[i].realArg[arg] = nextValue
                                                void savePluginArg(plugins[i])
                                            }
                                        }}
                                        margin={false}
                                        name={radioOption.split('|').at(0)}
                                    />
                                {/each}
                            {:else}
                                <TextInput
                                    bind:value={
                                        plugins[i].realArg[arg] as string
                                    }
                                    oninput={() => void savePluginArg(plugins[i])}
                                    placeholder={plugin?.argMeta?.[arg]?.placeholder}
                                />
                            {/if}
                        {:else if plugin.arguments[arg] === "int"}
                            {#if plugin?.argMeta?.[arg]?.checkbox}
                                <CheckInput
                                    check={plugins[i].realArg[arg] === '1'}
                                    onChange={(e) => {
                                        plugins[i].realArg[arg] = e ? '1' : '0'
                                        void savePluginArg(plugins[i])
                                    }}
                                    margin={false}
                                    name={
                                        plugin?.argMeta?.[arg]?.checkbox === '1' ? language.enable : plugin?.argMeta?.[arg]?.checkbox
                                    }
                                />
                            {:else if plugin?.argMeta?.[arg]?.radio}
                                {#each plugin?.argMeta?.[arg]?.radio?.split(",") as radioOption}
                                    <CheckInput
                                        check={plugins[i].realArg[arg] === parseInt(radioOption.split('|').at(-1) ?? '', 10)}
                                        onChange={(e) => {
                                            if(e){
                                                plugins[i].realArg[arg] = parseInt(radioOption.split('|').at(-1) ?? '', 10)
                                                void savePluginArg(plugins[i])
                                            }
                                        }}
                                        margin={false}
                                        name={radioOption.split('|').at(0)}
                                    />
                                {/each}
                            {:else}
                                <NumberInput
                                    bind:value={
                                        plugins[i].realArg[arg] as number
                                    }
                                    onChange={() => void savePluginArg(plugins[i])}
                                    placeholder={plugin?.argMeta?.[arg]?.placeholder}
                                />
                            {/if}
                        {/if}
                    {/if}
                {/each}
            </div>
        {/if}
    {/each}
</div>
<div class="text-textcolor2 mt-2 flex gap-2">
    <button
        onclick={() => {
            importPlugin()
        }}
        class="hover:text-textcolor cursor-pointer"
    >
        <PlusIcon />
    </button>

    <button
        onclick={async () => {
            const v = parseInt(await alertSelect([
                "Import plugin with hot reload",
                "Download plugin template",
                language.cancel
            ]))
            switch(v){
                case 0:
                    await hotReloadPluginFiles()
                    break;
                case 1:{
                    const response = await fetch('/plugin_start.7z');
                    if (!response.ok) throw new Error(`Failed to load plugin template (${response.status})`);
                    await downloadFile('plugin_starter.7z', await response.arrayBuffer());
                    break;
                }
            }
        }}
        class="hover:text-textcolor cursor-pointer"
    >
        <CodeXmlIcon />
    </button>
</div>
{/if}
