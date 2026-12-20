<script lang="ts">
    import { customSideBarConfigDialogStore } from "src/ts/core/stores.svelte";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import Button from "../UI/GUI/Button.svelte";
    import { language } from "src/lang";
    import { getFullSettingsData, getLabel } from "src/ts/setting/utils";
    import TextInput from "../UI/GUI/TextInput.svelte";

    const settingsKeys = ["customSidebarItems"] as const;
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(settingsKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(settingsKeys);
        },
    });
    let customSidebarItems = $derived(settingsQuery.data?.customSidebarItems ?? []);

    /**
     * Persists the custom sidebar item list to SQL storage.
     * 사용자 정의 사이드바 항목 목록을 SQL 저장소에 저장합니다.
     *
     * @param items - Next sidebar item list. 저장할 다음 사이드바 항목 목록입니다.
     */
    async function saveCustomSidebarItems(
        items: typeof customSidebarItems,
    ): Promise<void> {
        const sql = await getSqlStorage();
        await sql.setting.set("customSidebarItems", items);
    }

    let configPage: "list" | "add" | "addSettingsSubmenu" = $state("list");
    let search = $state("");
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
    class="fixed inset-0 bg-black/50 z-[950] flex items-center justify-center"
    onclick={() => (customSideBarConfigDialogStore.open = false)}
>
    <div
        class="bg-darkbg p-4 rounded max-h-full overflow-auto flex flex-col gap-2"
        onclick={(e) => e.stopPropagation()}
    >
        {#if configPage === "list"}
            <div
                class="m-4 border-darkborderc p-2 border rounded-sm flex flex-col w-xl max-w-full"
            >
                {#if customSidebarItems.length === 0}
                    <div class="text-textcolor2">
                        No custom sidebar items configured
                    </div>
                {/if}

                {#each customSidebarItems as item}
                    <div
                        class="border-darkborderc p-2 border rounded-sm flex items-start"
                    >
                        <div class="flex-1">{item.label}</div>

                        <button
                            class="ml-2"
                            onclick={() => {
                                void saveCustomSidebarItems(
                                    customSidebarItems.filter(
                                        (i) => i.id !== item.id,
                                    ),
                                );
                            }}
                        >
                            Delete
                        </button>
                    </div>
                {/each}
            </div>

            <Button
                onclick={() => {
                    configPage = "add";
                }}
            >
                Add Item
            </Button>

            <Button
                onclick={() => {
                    customSideBarConfigDialogStore.open = false;
                }}
            >
                Close
            </Button>
        {/if}

        {#if configPage === "add"}
            <Button
                onclick={() => {
                    void saveCustomSidebarItems([
                        ...customSidebarItems,
                        {
                            id: crypto.randomUUID(),
                            type: "model",
                            subType: "none",
                            label: language.model,
                        },
                    ]);
                    configPage = "list";
                }}
            >
                {language.model}
            </Button>

            <Button
                onclick={() => {
                    void saveCustomSidebarItems([
                        ...customSidebarItems,
                        {
                            id: crypto.randomUUID(),
                            type: "preset",
                            subType: "none",
                            label: language.presets,
                        },
                    ]);
                    configPage = "list";
                }}
            >
                {language.presets}
            </Button>

            <Button
                onclick={() => {
                    void saveCustomSidebarItems([
                        ...customSidebarItems,
                        {
                            id: crypto.randomUUID(),
                            type: "loadout",
                            subType: "none",
                            label: language.loadouts,
                        },
                    ]);
                    configPage = "list";
                }}
            >
                {language.loadouts}
            </Button>

            <Button
                onclick={() => {
                    void saveCustomSidebarItems([
                        ...customSidebarItems,
                        {
                            id: crypto.randomUUID(),
                            type: "persona",
                            subType: "none",
                            label: language.persona,
                        },
                    ]);
                    configPage = "list";
                }}
            >
                {language.persona}
            </Button>

            <Button
                onclick={() => {
                    search = "";
                    configPage = "addSettingsSubmenu";
                }}
            >
                {language.settings}
            </Button>

            <Button
                onclick={() => {
                    configPage = "list";
                }}
            >
                Back to List
            </Button>
        {/if}

        {#if configPage === "addSettingsSubmenu"}
            <div class="flex flex-col gap-2">
                <TextInput bind:value={search} placeholder="Search..." />
                <Button
                    onclick={() => {
                        configPage = "add";
                    }}
                >
                    Back
                </Button>

                {#each getFullSettingsData(search) as type}
                    <Button
                        onclick={() => {
                            void saveCustomSidebarItems([
                                ...customSidebarItems,
                                {
                                    id: crypto.randomUUID(),
                                    type: "setting",
                                    subType: type.id,
                                    label: getLabel(type) || type.id,
                                },
                            ]);
                            configPage = "list";
                        }}
                    >
                        {getLabel(type) || type.id}
                    </Button>
                {/each}
            </div>
        {/if}
    </div>
</div>
