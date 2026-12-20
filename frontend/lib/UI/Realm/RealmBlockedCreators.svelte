<script lang="ts">
    import { TrashIcon, XIcon } from "@lucide/svelte";
    import { language } from "src/lang";
    import { removeBlockedRealmCreator } from "src/ts/realm/realmBlocking";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";

    interface Props {
        onClose?: () => void;
        onUnblock?: () => void | Promise<void>;
    }

    let { onClose = () => {}, onUnblock = () => {} }: Props = $props();

    const blockedCreatorsKeys = ["blockedRealmCreators"] as const;
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(blockedCreatorsKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(blockedCreatorsKeys);
        },
    });
    const blockedCreators = $derived(settingsQuery.data?.blockedRealmCreators ?? []);
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<div class="fixed left-0 top-0 z-[930] flex h-full w-full items-center justify-center bg-black/50 text-textcolor" role="button" tabindex="0" onclick={onClose}>
    <div class="flex max-h-full w-xl max-w-full flex-col gap-4 overflow-y-auto rounded-md bg-darkbg p-6" role="presentation" onclick={(e) => e.stopPropagation()}>
        <div class="flex items-center justify-between gap-4">
            <h1 class="text-2xl font-bold">{language.blockedRealmCreators}</h1>
            <button class="text-textcolor2 hover:text-green-500" onclick={onClose} aria-label="Close">
                <XIcon />
            </button>
        </div>

        {#if blockedCreators.length === 0}
            <p class="text-textcolor2">{language.noBlockedRealmCreators}</p>
        {:else}
            <div class="flex flex-col gap-2">
                {#each blockedCreators as creator (creator.id)}
                    <div class="flex items-center gap-3 rounded-md border border-darkborderc p-3">
                        <div class="min-w-0 grow">
                            <div class="truncate font-bold">{creator.name}</div>
                            <div class="truncate text-xs text-textcolor2">{creator.id}</div>
                        </div>
                        <button class="flex items-center gap-2 rounded-md bg-selected p-2 hover:ring-3" onclick={async () => {
                            const sql = await getSqlStorage()
                            const current = (await sql.setting.get("blockedRealmCreators")) ?? []
                            await sql.setting.set(
                                "blockedRealmCreators",
                                removeBlockedRealmCreator(current, creator.id),
                            )
                            await onUnblock()
                        }}>
                            <TrashIcon size={18} />
                            <span>{language.unblockRealmCreator}</span>
                        </button>
                    </div>
                {/each}
            </div>
        {/if}
    </div>
</div>
