<script lang="ts">
    import { CCLicenseData } from "src/ts/core/licenses";
    import { tooltip } from "src/ts/gui/tooltip";
    import { openURL } from "src/ts/core/globalApi.svelte";

    interface Props {
        license?: string;
    }

    let { license = "" }: Props = $props();

    const licenseData = $derived(
        Object.entries(CCLicenseData).find(([key]) => key === license)?.[1] ?? null
    );
</script>

{#if licenseData}
    <div class="w-full flex flex-row">
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <div role="button" tabindex="0" class="flex flex-wrap flex-row gap-1 mt-2 items-center cursor-pointer" use:tooltip={licenseData[1] + ". The License only applys to the text."} onclick={((e) => {
            e.stopPropagation();
            openURL(`https://creativecommons.org/licenses/${licenseData[0]}/4.0/`)
        })}>
            <img alt="creative commons" class="cc" src="https://i.creativecommons.org/l/{licenseData[0]}/4.0/88x31.png" />
            <span class="text-textcolor2">
                Licensed with {licenseData[2]}
            </span>
    
        </div>
    </div>
{/if}


<style>
    .cc{
        width: 88px;
        height: 31px;
        border-width: 0;
    }
</style>