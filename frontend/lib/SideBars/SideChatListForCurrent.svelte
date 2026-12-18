<script lang="ts">
    import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
    import SideChatList from './SideChatList.svelte'
</script>

{#if activeSelection.chaId}
    <SideChatList />
{/if}