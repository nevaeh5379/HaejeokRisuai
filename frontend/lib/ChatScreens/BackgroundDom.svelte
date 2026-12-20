<script lang="ts">
    import { ParseMarkdown, risuChatParser } from "src/ts/parser/parser.svelte";
    import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { CHARACTER_KEYS, type CharacterFields } from "@risuai/protocol/domain/character.ts";
    import { moduleBackgroundEmbedding } from "src/ts/core/stores.svelte";
    import { displayController } from "src/ts/chatRender";

    const currentCharQuery = createSqlQuery({
        domains: ["character"],
        query: async () => {
            const chaId = activeSelection.chaId;
            if (!chaId) return null;
            const sql = await getSqlStorage();
            return sql.character.read(
                chaId,
                ...(CHARACTER_KEYS as [keyof CharacterFields, ...(keyof CharacterFields)[]]),
            );
        },
    });

    let currentChar = $derived(currentCharQuery.data ?? null)
    let backgroundHTML = $derived(currentChar?.backgroundHTML)

</script>


{#if backgroundHTML || $moduleBackgroundEmbedding}
    {#if activeSelection.chaId}
        {#key displayController.revision}
            <div class="absolute top-0 left-0 w-full h-full">
                {#await ParseMarkdown(risuChatParser((backgroundHTML || '') + '\n' + ($moduleBackgroundEmbedding || ''), {chara:currentChar}), currentChar, 'back') then md} 
                    {@html md}
                {/await}
            </div>
        {/key}
    {/if}
{/if}
