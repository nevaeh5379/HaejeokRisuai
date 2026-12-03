<script lang="ts">
    import { ParseMarkdown, risuChatParser } from "src/ts/parser/parser.svelte";
import type { groupChat } from "@risuai/protocol/domain/database.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
    import { charactersState, getSelectedCharacterId } from "src/ts/storage/sql/characterStorage.svelte";
    import { moduleBackgroundEmbedding, ReloadGUIPointer } from "src/ts/stores.svelte";

    let backgroundHTML = $derived(charactersState.list?.[getSelectedCharacterId()]?.backgroundHTML)
    let currentChar:character|groupChat = $derived(charactersState.list?.[getSelectedCharacterId()])

</script>


{#if backgroundHTML || $moduleBackgroundEmbedding}
    {#if getSelectedCharacterId() > -1}
        {#key $ReloadGUIPointer}
            <div class="absolute top-0 left-0 w-full h-full">
                {#await ParseMarkdown(risuChatParser((backgroundHTML || '') + '\n' + ($moduleBackgroundEmbedding || ''), {chara:currentChar}), currentChar, 'back') then md} 
                    {@html md}
                {/await}
            </div>
        {/key}
    {/if}
{/if}
