<script lang="ts">
    import { untrack } from "svelte";
    import { ParseMarkdown, risuChatParser } from "src/ts/parser/parser.svelte";
    import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { CHARACTER_READ_KEYS } from "./characterReadKeys";
    import { moduleBackgroundEmbedding } from "src/ts/core/stores.svelte";
    import { displayController } from "src/ts/chatRender";
    import { safeHtml } from "../Playground/PlaygroundSafeHtml";

    const backgroundFlagQuery = createSqlQuery({
        domains: ["character"],
        query: async () => {
            const chaId = activeSelection.chaId;
            if (!chaId) return "";
            const sql = await getSqlStorage();
            const fields = await sql.character.read(chaId, "backgroundHTML");
            return fields.backgroundHTML;
        },
    });

    let backgroundHTML = $derived(backgroundFlagQuery.data ?? "");
    let hasBackgroundContent = $derived(
        Boolean(backgroundHTML || $moduleBackgroundEmbedding),
    );

    const currentCharQuery = createSqlQuery({
        domains: ["character"],
        query: async () => {
            const chaId = activeSelection.chaId;
            if (!chaId || !hasBackgroundContent) return null;
            const sql = await getSqlStorage();
            return sql.character.read(chaId, ...CHARACTER_READ_KEYS);
        },
    });

    let currentChar = $derived(currentCharQuery.data ?? null);
    let backgroundMarkdown = $derived.by(() => {
        if (!hasBackgroundContent || !activeSelection.chaId || !currentChar) {
            return null;
        }
        void displayController.revision;
        const raw = (backgroundHTML || "") + "\n" + ($moduleBackgroundEmbedding || "");
        const char = currentChar;
        return untrack(() => ParseMarkdown(risuChatParser(raw, { chara: char }), char, "back"));
    });
</script>


{#if backgroundMarkdown}
    {#await backgroundMarkdown then md}
        <div class="absolute top-0 left-0 w-full h-full" use:safeHtml={md}></div>
    {/await}
{/if}
