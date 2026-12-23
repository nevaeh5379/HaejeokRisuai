<script lang="ts">
    import * as m from "src/paraglide/messages";
    import TextInput from "../UI/GUI/TextInput.svelte";
    import OptionInput from "../UI/GUI/OptionInput.svelte";
    import SelectInput from "../UI/GUI/SelectInput.svelte";
    import Button from "../UI/GUI/Button.svelte";
    import { HypaProcesser, normalizeHypaModel } from "src/ts/process/memory/hypamemory";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";

    const settingsKeys = ["supaMemoryKey", "hypaCustomSettings", "voyageApiKey"] as const;
    const settingsDefaults = {
        supaMemoryKey: "",
        hypaCustomSettings: { url: "", key: "", model: "" },
        voyageApiKey: "",
    };
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(settingsKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(settingsKeys);
        },
    });
    const settings = $derived({ ...settingsDefaults, ...(settingsQuery.data ?? {}) });
    let supaMemoryKey = $state("");
    let hypaCustom = $state({ url: "", key: "", model: "" });
    let voyageApiKey = $state("");
    let settingsLoaded = false;
    let isPersistingSettings = false;
    let lastPersistedSnapshot = "";

    $effect(() => {
        if (settingsQuery.data == null || isPersistingSettings) return;
        const data = settings;
        const custom = data.hypaCustomSettings;
        const snapshot = JSON.stringify({
            supaMemoryKey: data.supaMemoryKey,
            hypaCustomSettings: custom,
            voyageApiKey: data.voyageApiKey,
        });
        if (!settingsLoaded || snapshot !== lastPersistedSnapshot) {
            settingsLoaded = true;
            supaMemoryKey = data.supaMemoryKey;
            hypaCustom = { url: custom.url, key: custom.key, model: custom.model };
            voyageApiKey = data.voyageApiKey;
            lastPersistedSnapshot = snapshot;
        }
    });

    $effect(() => {
        const snapshot = JSON.stringify({ supaMemoryKey, hypaCustomSettings: hypaCustom, voyageApiKey });
        if (!settingsLoaded || snapshot === lastPersistedSnapshot) return;
        lastPersistedSnapshot = snapshot;
        isPersistingSettings = true;
        void (async () => {
            try {
                const sql = await getSqlStorage();
                await sql.setting.set("supaMemoryKey", supaMemoryKey);
                await sql.setting.set("hypaCustomSettings", hypaCustom);
                await sql.setting.set("voyageApiKey", voyageApiKey);
            } finally {
                isPersistingSettings = false;
            }
        })();
    });

    let query = $state("");
    let model = $state("openai3small");
    let customEmbeddingUrl = $state("");
    let data:string[] = $state([]);
    const dataIndices = $derived(data.map((_value, index) => index));
    let dataresult:[string, number][] = $state([]);
    let running = $state(false);

    const run = async () => {
        if(running) return;
        running = true;
        const processer = new HypaProcesser(normalizeHypaModel(model), customEmbeddingUrl);
        await processer.addText(data);
        console.log(processer.vectors)
        dataresult = await processer.similaritySearchScored(query);
        running = false;
    }
</script>
  
<h2 class="text-4xl text-textcolor my-6 font-black relative">{m.embedding()}</h2>

<span class="text-textcolor text-lg">Model</span>
<SelectInput bind:value={model} className="mb-4">
    <OptionInput value="openai3small">OpenAI text-embedding-3-small</OptionInput>
    <OptionInput value="openai3large">OpenAI text-embedding-3-large</OptionInput>
    <OptionInput value="ada">OpenAI Ada</OptionInput>
    <OptionInput value="voyageContext3">Voyage Context 3</OptionInput>
    <OptionInput value="custom">Custom (OpenAI-compatible)</OptionInput>
</SelectInput>

{#if model === 'openai3small' || model === 'openai3large' || model === 'ada'}
    <span class="text-textcolor text-lg">OpenAI API Key</span>
    <TextInput size="sm" marginBottom bind:value={supaMemoryKey}/>
{/if}

{#if model === "custom"}
    <span class="text-textcolor text-lg">URL</span>
    <TextInput size="sm" marginBottom bind:value={hypaCustom.url}/>
    <span class="text-textcolor text-lg">Key/Password</span>
    <TextInput size="sm" marginBottom bind:value={hypaCustom.key}/>
    <span class="text-textcolor text-lg">Request Model</span>
    <TextInput size="sm" marginBottom bind:value={hypaCustom.model}/>
{/if}

{#if model === 'voyageContext3'}
    <span class="text-textcolor text-lg">Voyage API Key</span>
    <TextInput size="sm" marginBottom bind:value={voyageApiKey}/>
{/if}

<div class="mb-4"></div>

<span class="text-textcolor text-lg">Query</span>
<TextInput bind:value={query} size="lg" fullwidth />

<span class="text-textcolor text-lg mt-6">Data</span>
{#each dataIndices as i (i)}
    <TextInput bind:value={data[i]} size="lg" fullwidth marginBottom />
{/each}
<Button styled="outlined" onclick={() => {
    data.push("");
    data = data
}}>+</Button>

<span class="text-textcolor text-lg mt-6">Result</span>
{#if dataresult.length === 0}
    <span class="text-textcolor2 text-lg">No result</span>
{/if}
{#each dataresult as [item, score], i (i)}
    <div class="flex justify-between">
        <span>{item}</span>
        <span>{score.toFixed(2)}</span>
    </div>
{/each}

<Button className="mt-6 flex justify-center" size="lg" onclick={() => {
    void run()
}}>
    {#if running}
        <div class="loadmove"></div>
    {:else}
        {m.run().toLocaleUpperCase()}
    {/if}
</Button>