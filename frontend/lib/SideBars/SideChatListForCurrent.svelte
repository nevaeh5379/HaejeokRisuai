<script lang="ts">
    import { activeCharacterState } from "src/ts/storage/sql/activeCharacter.svelte";
    import SideChatList from './SideChatList.svelte'
</script>

{#if activeCharacterState.id}
    <SideChatList />
{/if}