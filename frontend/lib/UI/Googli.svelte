<script lang="ts">
    import { onMount } from "svelte";

    interface Props {
        className?: string;
    }

    let { className = $bindable() }:Props = $props();

    onMount(() => {
        if(!import.meta.env.VITE_AD_CLIENT){
            return
        }
        try{
            (window.adsbygoogle ??= []).push({});
        }catch{
            // AdSense may reject the ad (blocked script, invalid client);
            // the placeholder layout already rendered, so ignore the failure.
            // AdSense 스크립트가 차단되었거나 클라이언트가 유효하지 않으면 거절될 수 있으므로 실패를 무시합니다.
        }
    });
</script>

{#if import.meta.env.VITE_AD_CLIENT}
    {#if import.meta.env.VITE_AD_CLIENT === 'TEST'}
        <div
            class={className}
        >
            <div
                class="bg-slate-500"
                style={window.innerWidth > 728 ? "display:block !important;width:728px;height:90px" : "display:block !important;width:300px;height:100px"}
            >TEST</div>
        </div>
    {:else}
        <div
            class={className}
        >
            <ins
                class="adsbygoogle"
                style={window.innerWidth > 728 ? "display:block !important;width:728px;height:90px" : "display:block !important;width:300px;height:100px"}
                data-ad-client={window.innerWidth > 728 ? import.meta.env.VITE_AD_CLIENT : import.meta.env.VITE_AD_CLIENT_MOBILE}
                data-ad-slot={window.innerWidth > 728 ? import.meta.env.VITE_AD_SLOT : import.meta.env.VITE_AD_SLOT_MOBILE}
            ></ins>
        </div>
    {/if}
{/if}