<script>
    import { charactersState } from "src/ts/storage/sql/characterStorage.svelte";
    import { CharEmotion } from '../../ts/stores.svelte';
    import { getEmotion } from '../../ts/util';

    const emotionDb = { characters: charactersState.list };
</script>

{#await getEmotion(emotionDb, $CharEmotion, 'contain') then images}
    {#each images as image, i}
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