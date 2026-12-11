<script lang="ts">
    import { onMount } from "svelte";
    import { language } from "src/lang";
    import type { PluginMetadata } from "src/ts/plugins/pluginTypes";
    import type { PluginPermission } from "src/ts/plugins/apiV3/pluginPermissionCache";
    import {
        getPluginScriptHash,
        getStoredPluginPermissions,
        pluginPermissionList,
        setStoredPluginPermission,
        type PluginPermissionState,
    } from "src/ts/plugins/apiV3/pluginPermissionStore";

    interface Props {
        plugin: PluginMetadata;
    }

    const { plugin }: Props = $props();

    const stateOptions: PluginPermissionState[] = ["ask", "allow", "deny"];

    let scriptHash = $state<string | null>(null);
    let states = $state<Record<PluginPermission, PluginPermissionState> | null>(null);
    let loadFailed = $state(false);
    let saving = $state(false);

    async function load() {
        loadFailed = false;
        try {
            scriptHash = await getPluginScriptHash(plugin);
            states = await getStoredPluginPermissions(scriptHash);
        } catch (error) {
            console.error(error);
            loadFailed = true;
        }
    }

    async function setState(permission: PluginPermission, state: PluginPermissionState) {
        if (!scriptHash || !states || saving) return;
        saving = true;
        try {
            await setStoredPluginPermission(plugin.name, scriptHash, permission, state);
            states[permission] = state;
        } finally {
            saving = false;
        }
    }

    async function resetAll() {
        if (!scriptHash || !states || saving) return;
        saving = true;
        try {
            for (const permission of pluginPermissionList) {
                await setStoredPluginPermission(plugin.name, scriptHash, permission, "ask");
                states[permission] = "ask";
            }
        } finally {
            saving = false;
        }
    }

    function stateClass(option: PluginPermissionState, current: PluginPermissionState) {
        if (option !== current) return "text-textcolor2 hover:text-textcolor hover:bg-textcolor/5";
        if (option === "allow") return "bg-green-700 text-white";
        if (option === "deny") return "bg-draculared text-white";
        return "bg-selected text-textcolor";
    }

    onMount(() => {
        void load();
    });
</script>

<div class="flex flex-col mt-2 bg-dark-900/50 p-3 gap-2">
    <span class="font-bold">{language.pluginPermissions.title}</span>
    <span class="text-sm text-textcolor2">{language.pluginPermissions.description}</span>
    {#if loadFailed}
        <div role="alert" class="text-textcolor2 text-sm">
            <p>{language.pluginPermissions.loadFailed}</p>
            <button class="mt-1 hover:text-textcolor cursor-pointer" onclick={load}>
                {language.pluginLoadRetry}
            </button>
        </div>
    {:else if !states}
        <div role="status" class="text-textcolor2 text-sm">{language.loading}...</div>
    {:else}
        {#each pluginPermissionList as permission}
            <div class="flex flex-wrap items-center gap-2 justify-between">
                <span class="text-sm">{language.pluginPermissions.names[permission]}</span>
                <div
                    class="flex border border-darkborderc rounded-md overflow-hidden text-sm"
                    role="radiogroup"
                    aria-label={language.pluginPermissions.names[permission]}
                >
                    {#each stateOptions as option}
                        <button
                            role="radio"
                            aria-checked={states[permission] === option}
                            disabled={saving}
                            class="px-3 py-1 cursor-pointer transition-colors {stateClass(option, states[permission])}"
                            onclick={() => setState(permission, option)}
                        >
                            {language.pluginPermissions[option]}
                        </button>
                    {/each}
                </div>
            </div>
        {/each}
        <div>
            <button
                class="text-sm text-textcolor2 hover:text-textcolor cursor-pointer mt-1"
                disabled={saving}
                onclick={resetAll}
            >
                {language.pluginPermissions.resetAll}
            </button>
        </div>
    {/if}
</div>
