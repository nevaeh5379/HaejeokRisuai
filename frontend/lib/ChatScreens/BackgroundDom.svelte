<script lang="ts">
    import { ParseMarkdown, risuChatParser } from "src/ts/parser/parser.svelte";
    import { activeCharacterState, getSelectedCharacterId } from "src/ts/storage/sql/activeCharacter.svelte";
    import { moduleBackgroundEmbedding } from "src/ts/stores.svelte";
    import { displayController } from "src/ts/chatRender";

    let backgroundHTML = $derived(activeCharacterState.character?.backgroundHTML)
    let currentChar = $derived(activeCharacterState.character)

</script>


{#if backgroundHTML || $moduleBackgroundEmbedding}
    {#if getSelectedCharacterId() > -1}
        {#key displayController.revision}
            <div class="absolute top-0 left-0 w-full h-full">
                {#await ParseMarkdown(risuChatParser((backgroundHTML || '') + '\n' + ($moduleBackgroundEmbedding || ''), {chara:currentChar}), currentChar, 'back') then md} 
                    {@html md}
                {/await}
            </div>
        {/key}
    {/if}
{/if}
