<script lang="ts">
    import { selectedCharID } from 'src/ts/stores.svelte'
    import { charactersState } from "src/ts/storage/sql/characterStorage.svelte";import SideChatList from './SideChatList.svelte'
</script>

{#if $selectedCharID >= 0 && charactersState.list[$selectedCharID]}
    <SideChatList bind:chara={charactersState.list[$selectedCharID]} />
{/if}
