<script lang="ts">
    import * as m from "src/paraglide/messages";
    import { SvelteSet } from "svelte/reactivity";
    import { pluginAlertModalStore } from "src/ts/core/stores.svelte";

    const pluginRisksInuserFriendlyMap: Record<string, (() => string) | undefined> = {
        eval: m.pluginRisksInuserFriendly_eval,
        globalAccess: m.pluginRisksInuserFriendly_globalAccess,
        thisOutsideClass: m.pluginRisksInuserFriendly_thisOutsideClass,
        errorInVerification: m.pluginRisksInuserFriendly_errorInVerification,
        storageAccess: m.pluginRisksInuserFriendly_storageAccess
    }
    const pluginRisksInuserFriendlyDescMap: Record<string, (() => string) | undefined> = {
        eval: m.pluginRisksInuserFriendlyDesc_eval,
        globalAccess: m.pluginRisksInuserFriendlyDesc_globalAccess,
        thisOutsideClass: m.pluginRisksInuserFriendlyDesc_thisOutsideClass,
        errorInVerification: m.pluginRisksInuserFriendlyDesc_errorInVerification,
        storageAccess: m.pluginRisksInuserFriendlyDesc_storageAccess
    }

    const reasons = $derived.by((): [string, string][] => {
        const seen = new SvelteSet<string>();
        const items: [string, string][] = [];
        for (const error of pluginAlertModalStore.errors) {
            const label = pluginRisksInuserFriendlyMap[error.userAlertKey]?.() ?? "";
            const description =
                pluginRisksInuserFriendlyDescMap[error.userAlertKey]?.() ?? "";
            if (seen.has(label)) {
                continue;
            }
            seen.add(label);
            items.push([label, description]);
        }
        return items;
    })
</script>

{#if pluginAlertModalStore.open}
    <dialog open class="fixed inset-0 z-[980] flex items-center justify-center bg-black/50">
        <div class="bg-orange-800 rounded-lg shadow-xl max-w-md w-full p-6">
            <h2 class="text-xl font-bold mb-4 text-textcolor">
                {m.pluginRiskDetectedAlert()}
            </h2>
            
            <ul class="list-disc list-inside mb-4 space-y-2 text-gray-300">
                {#each reasons as reason (reason[0])}
                    <li>{reason[0]}</li>
                    <ul>
                        <li class="ml-4 text-sm italic">{reason[1]}</li>
                    </ul>
                {/each}
            </ul>
            
            <details class="mb-4 text-gray-200">
                
                <details class="mb-4 text-gray-200">
                    <summary class="cursor-pointer text-gray-200 mb-2">
                        Dev Info
                    </summary>

                    {#each pluginAlertModalStore.errors as error, errorIndex (`${error.message}:${errorIndex}`)}
                        <p class="text-gray-200">{error.message}</p>
                    {/each}
                    
                </details>

                <button 
                    class="text-gray-200"
                    onclick={() => {
                        pluginAlertModalStore.open = false
                        pluginAlertModalStore.errors = []
                    }}
                >
                    {m.continueAnyway()}
                </button>
            </details>
            
            <button 
                class="w-full bg-gray-700 hover:bg-gray-600 text-gray-100 font-semibold py-2 px-4 rounded-sm transition-colors"
                onclick={() => pluginAlertModalStore.open = false}
            >
                {m.doNotInstall()}
            </button>
        </div>
    </dialog>
{/if}