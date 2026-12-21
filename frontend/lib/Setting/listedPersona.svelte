<script lang="ts">
    import { XIcon } from "@lucide/svelte";
    import * as m from "src/paraglide/messages";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { storageVersion } from "src/ts/storage/sql/storageEvents.svelte";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { changeUserPersona } from "src/ts/character/persona";

    interface Props {
        close?: () => void;
    }

    let { close = () => {} }: Props = $props();
    let personas = $state<Array<{ id: string; position: number; name: string; note?: string }>>([]);
    const activePersonaQuery = createSqlQuery({
        domains: ["persona"],
        query: async () => {
            const sql = await getSqlStorage();
            const active = await sql.persona.active.get();
            return active
                ? await active.get()
                : (await sql.persona.list(
                    { offset: 0, limit: 1 },
                    "name",
                    "icon",
                    "personaPrompt",
                    "note",
                    "largePortrait",
                ))[0] ?? null;
        },
    });
    const activePersonaId = $derived(activePersonaQuery.data?.id ?? null);

    $effect(() => {
        void storageVersion.persona;
        void getSqlStorage().then(async (storage) => {
            personas = await storage.persona.list(
                { offset: 0, limit: 1000 },
                "name",
                "note",
            );
        });
    });
</script>

<div class="absolute w-full h-full z-[920] bg-black/50 flex justify-center items-center">
    <div class="bg-darkbg p-4 break-any rounded-md flex flex-col max-w-3xl w-96 max-h-full overflow-y-auto">
        <div class="flex items-center text-textcolor mb-4">
            <h2 class="mt-0 mb-0 font-bold">{m.persona()}</h2>
            <div class="grow flex justify-end">
                <button class="text-textcolor2 hover:text-green-500 mr-2 cursor-pointer items-center" onclick={close}>
                    <XIcon size={24}/>
                </button>
            </div>
        </div>
        {#each personas as persona (persona.id)}
            <button onclick={async () => {
                await changeUserPersona(persona.id)
                close()
            }} class="flex items-center text-textcolor border-t-1 border-solid border-0 border-darkborderc p-2 cursor-pointer" class:bg-selected={persona.id === activePersonaId}>
                <span class="overflow-x-auto whitespace-nowrap w-full text-left">
                    <span class="font-medium">{persona.name}</span>
                    {#if persona.note}
                        <span class="opacity-75"> / {persona.note}</span>
                    {/if}
                </span>
            </button>
        {/each}
    </div>
</div>

<style>
    .break-any{
        word-break: normal;
        overflow-wrap: anywhere;
    }
</style>