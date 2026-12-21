<script lang="ts">
    import { changeChar, removeChar } from "../../ts/character/operations";
    import { getCharImage } from "../../ts/character/image";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import type { SqlCharacterListItem } from "@risuai/storage-core/sqlStorage";
    import { findCharacterIndexbyId } from "../../ts/character/lookup";
    import BarIcon from "../SideBars/BarIcon.svelte";
    import { ArrowLeft, User, Users, SquareMousePointer, TrashIcon, Undo2Icon } from "@lucide/svelte";
    import { selectedCharID } from "../../ts/core/stores.svelte";
    import TextInput from "../UI/GUI/TextInput.svelte";
    import Button from "../UI/GUI/Button.svelte";
    import * as m from "src/paraglide/messages";
    import { parseMultilangString } from "src/ts/util/util";
    import { checkCharOrder } from "src/ts/character/order";
    import type { NodePostgresCharacterSearchResult } from "src/ts/storage/sql/nodeStorageTypes";
    import MobileCharacters from "../Mobile/MobileCharacters.svelte";
    interface Props {
        endGrid?: () => void;
    }

    let { endGrid = () => {} }: Props = $props();
    let search = $state('')
    let tagSearch = $state('')
    let tagResults = $state<NodePostgresCharacterSearchResult[]>([])
    let tagSearching = $state(false)
    let selected = $state(3)

    const charactersQuery = createSqlQuery({
        domains: ["character"],
        query: async () => {
            const sql = await getSqlStorage();
            const total = await sql.character.count();
            if (total === 0) return [];
            return sql.character.list({ offset: 0, limit: total });
        },
    });
    let characterItems = $derived(charactersQuery.data ?? []);

    async function runTagSearch() {
        const tag = tagSearch.trim();
        if (!tag) {
            tagResults = [];
            return;
        }
        tagSearching = true;
        try {
            const sql = await getSqlStorage();
            tagResults = await sql.character.searchByTag(tag, 100);
        } catch {
            tagResults = [];
        } finally {
            tagSearching = false;
        }
    }

    /** Batch-hydrated creator notes so catalog cards can show descriptions. */
    let charDescriptions = $state<Record<string, string>>({});
    $effect(() => {
        const ids = characterItems.map((item) => item.chaId);
        if (ids.length === 0) {
            charDescriptions = {};
            return;
        }
        const status = { cancelled: false };
        void (async () => {
            try {
                const sql = await getSqlStorage();
                const docs = await sql.character.readMany(ids, ["creatorNotes"]);
                if (status.cancelled) return;
                const next: Record<string, string> = {};
                for (const doc of docs) {
                    if (doc.creatorNotes) next[doc.chaId] = doc.creatorNotes;
                }
                charDescriptions = next;
            } catch {
                // Best effort: descriptions fall back to the placeholder.
            }
        })();
        return () => {
            status.cancelled = true;
        };
    });

    function formatChars(search:string, chars: SqlCharacterListItem[] = characterItems, trash = false){
        let charas:{
            image:string
            index:number
            type:string,
            name:string
            desc:string
            chaId:string
        }[] = []

        const normalizedSearch = search.toLocaleLowerCase().replace(/ /g, "");
        for(let i=0;i<chars.length;i++){
            const c = chars[i]
            const isTrashed = Boolean(c.trashTime);
            const normalizedName = c.name.replace(/ /g, "").toLocaleLowerCase();
            if (isTrashed !== trash || !normalizedName.includes(normalizedSearch)) {
                continue
            }
            charas.push({
                image: c.image ?? "",
                index: i,
                type: c.type,
                name: c.name,
                desc: charDescriptions[c.chaId] ?? 'No description',
                chaId: c.chaId
            })
        }
        return charas
    }
</script>

<div class="h-full w-full flex justify-center">
    <div class="h-full p-6 bg-darkbg max-w-full w-2xl flex flex-col overflow-y-auto">
        <div class="mx-4 mb-6 flex flex-col">
            <div class="flex items-center gap-3 mb-2">
                <button 
                    class="flex items-center justify-center p-2 rounded-lg hover:bg-selected transition-colors shrink-0"
                    onclick={() => endGrid()}
                    title="Back"
                >
                    <ArrowLeft size={20} />
                </button>
                <div class="flex-1">
                    <TextInput placeholder="Search" bind:value={search} size="lg" autocomplete="off" fullwidth={true}/>
                </div>
            </div>
            <div class="flex items-center gap-2 mt-2">
                <div class="flex-1">
                    <TextInput placeholder={m.searchByTag()} bind:value={tagSearch} size="sm" autocomplete="off" fullwidth={true}/>
                </div>
                <Button size="sm" disabled={tagSearching} onclick={runTagSearch}>
                    {tagSearching ? '...' : m.search()}
                </Button>
            </div>
            {#if tagResults.length > 0}
                <div class="flex flex-wrap gap-2 mt-2">
                    {#each tagResults as result (result.id)}
                        <button
                            class="flex items-center gap-2 px-2 py-1 rounded-md border border-darkborderc hover:bg-selected transition-colors"
                            onclick={async () => {
                                const idx = await findCharacterIndexbyId(result.id);
                                if (idx !== -1) {
                                    await changeChar(idx);
                                    endGrid();
                                }
                            }}
                        >
                            <span class="text-sm text-textcolor">{result.name}</span>
                        </button>
                    {/each}
                </div>
            {/if}
            <div class="flex flex-wrap gap-2 mt-2">
                <Button styled={selected === 3 ? 'primary' : 'outlined'} size="sm" onclick={() => {selected = 3}}>
                    {m.simple()}
                </Button>
                <Button styled={selected === 0 ? 'primary' : 'outlined'} size="sm" onclick={() => {selected = 0}}>
                    {m.grid()}
                </Button>
                <Button styled={selected === 1  ? 'primary' : 'outlined'} size="sm" onclick={() => {selected = 1}}>
                    {m.list()}
                </Button>
                <Button styled={selected === 2  ? 'primary' : 'outlined'} size="sm" onclick={() => {selected = 2}}>
                    {m.trash()}
                </Button>
                <div class="grow"></div>
                <span class="text-textcolor2 text-sm">
                    {formatChars(search, characterItems).length} {m.character()}
                </span>
            </div>
        </div>
        {#if selected === 0}
            <div class="w-full flex justify-center">
                <div class="flex flex-wrap gap-2 w-full justify-center">
                    {#each formatChars(search, characterItems) as char (char.chaId)}
                        <div class="flex items-center text-textcolor">
                            {#if char.image}
                                <BarIcon onClick={() => {void changeChar(char.index)}} additionalStyle={getCharImage(char.image, 'css', { thumbnail: true }).then((image) => image ?? '')}></BarIcon>
                            {:else}
                                <BarIcon onClick={() => {void changeChar(char.index)}} additionalStyle={char.index === $selectedCharID ? 'background:var(--risu-theme-selected)' : ''}>
                                    {#if char.type === 'group'}
                                        <Users />
                                    {:else}
                                        <User/>
                                    {/if}
                                </BarIcon>
                            {/if}
                        </div>
                    {/each}
                </div>
            </div>
        {:else if selected === 1}
            {#each formatChars(search, characterItems) as char (char.chaId)}
                <div class="flex p-2 border border-darkborderc rounded-md mb-2">
                    <BarIcon onClick={() => {void changeChar(char.index)}} additionalStyle={getCharImage(char.image, 'css', { thumbnail: true }).then((image) => image ?? '')}></BarIcon>
                    <div class="flex-1 flex flex-col ml-2">
                        <h4 class="text-textcolor font-bold text-lg mb-1">{char.name || "Unnamed"}</h4>
                        <span class="text-textcolor2">{parseMultilangString(char.desc)['en'] || parseMultilangString(char.desc)['xx'] || 'No description'}</span>
                        <div class="flex gap-2 justify-end">
                            <button class="hover:text-textcolor text-textcolor2" onclick={() => {
                                void changeChar(char.index)
                            }}>
                                <SquareMousePointer />
                            </button>
                            <button class="hover:text-textcolor text-textcolor2" onclick={() => {
                                void removeChar(char.chaId, char.name)
                            }}>
                                <TrashIcon />
                            </button>
                        </div>
                    </div>
                </div>
            {/each}
        {:else if selected === 2}
            <span class="text-textcolor2 text-sm mb-2">{m.trashDesc()}</span>
            {#each formatChars(search, characterItems, true) as char (char.chaId)}
                <div class="flex p-2 border border-darkborderc rounded-md mb-2">
                    <BarIcon onClick={() => {void changeChar(char.index)}} additionalStyle={getCharImage(char.image, 'css', { thumbnail: true }).then((image) => image ?? '')}></BarIcon>
                    <div class="flex-1 flex flex-col ml-2">
                        <h4 class="text-textcolor font-bold text-lg mb-1">{char.name || "Unnamed"}</h4>
                        <span class="text-textcolor2">{parseMultilangString(char.desc)['en'] || parseMultilangString(char.desc)['xx'] || 'No description'}</span>
                        <div class="flex gap-2 justify-end">
                            <button class="hover:text-textcolor text-textcolor2" onclick={async () => {
                                const restoreIdx = await findCharacterIndexbyId(char.chaId)
                                if (restoreIdx !== -1) {
                                    const sql = await getSqlStorage();
                                    await sql.character.update(char.chaId, { trashTime: 0 });
                                    await checkCharOrder()
                                }
                            }}>
                                <Undo2Icon />
                            </button>
                            <button class="hover:text-textcolor text-textcolor2" onclick={() => {
                                void removeChar(char.chaId, char.name, 'permanent')
                            }}>
                                <TrashIcon />
                            </button>
                        </div>
                    </div>
                </div>
            {/each}
        {:else if selected === 3}
            <MobileCharacters endGrid={endGrid} search={search} hideTrash={true} />
        {/if}
    </div>
</div>
