<script>
    import { CharEmotion } from '../../ts/character/stores.svelte';
    import { getEmotion } from '../../ts/character/emotion';
</script>

{#await getEmotion($CharEmotion, 'contain') then images}
    {#each images as image, i (i)}
    <div style={image + `width:${(100 / images.length)}%;bottom:0;left:${100 / images.length * i}%`} class="h-full bg-center absolute"></div>

    {/each}
{/await}

<style>
    .h-full {
        height: 100%;
    }
    .bg-center {
        background-position: center;
    }
</style>