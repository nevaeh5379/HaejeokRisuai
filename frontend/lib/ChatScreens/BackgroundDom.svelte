<script lang="ts">
    import { ParseMarkdown, risuChatParser } from "src/ts/parser/parser.svelte";
    import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { CHARACTER_READ_KEYS } from "./characterReadKeys";
    import { moduleBackgroundEmbedding } from "src/ts/core/stores.svelte";
    import { displayController } from "src/ts/chatRender";
    import { safeHtml } from "../Playground/PlaygroundSafeHtml";

    const currentCharQuery = createSqlQuery({
        domains: ["character"],
        query: async () => {
            const chaId = activeSelection.chaId;
            if (!chaId) return null;
            const sql = await getSqlStorage();
            return sql.character.read(chaId, ...CHARACTER_READ_KEYS);
        },
    });

    let currentChar = $derived(currentCharQuery.data ?? null)
    let backgroundHTML = $derived(currentChar?.backgroundHTML)

</script>


{#if backgroundHTML || $moduleBackgroundEmbedding}
    {#if activeSelection.chaId}
        {#key displayController.revision}
            {#await ParseMarkdown(risuChatParser((backgroundHTML || '') + '\n' + ($moduleBackgroundEmbedding || ''), {chara:currentChar}), currentChar, 'back') then md}
                <div class="absolute top-0 left-0 w-full h-full" use:safeHtml={md}></div>
            {/await}
        {/key}
    {/if}
{/if}
