<script lang="ts">
    import { language } from "src/lang";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import SettingRenderer from "../SettingRenderer.svelte";
    import {
        displayOtherSettingsItems,
        displaySizeSettingsItems,
        displayThemeSettingsItems,
    } from "src/ts/setting/displaySettingsData.svelte";
    import { isTauriLinux, isTauriWindows } from "src/ts/core/platform";
    import WindowsTransparencySettings from "./WindowsTransparencySettings.svelte";
    import LinuxWindowSettings from "./LinuxWindowSettings.svelte";

    interface Props {
        targetSubmenu?: number;
    }

    let { targetSubmenu }: Props = $props();
    const displaySettingsKeys = ["useLegacyGUI"] as const;
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(displaySettingsKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(displaySettingsKeys);
        },
    });
    const useLegacyGUI = $derived(settingsQuery.data?.useLegacyGUI ?? false);
    let submenu = $state(0);
    let initialized = $state(false);
    $effect(() => {
        if (settingsQuery.data == null || initialized) return;
        initialized = true;
        submenu = useLegacyGUI ? -1 : (targetSubmenu ?? 0);
    });
    $effect(() => {
        if (targetSubmenu !== undefined && !useLegacyGUI) {
            submenu = targetSubmenu;
        }
    });
</script>

<h2 class="mb-2 text-2xl font-bold mt-2">{language.display}</h2>

{#if submenu !== -1}
    <div class="rs-segmented-control flex w-full rounded-md border border-darkborderc mb-4 overflow-x-auto h-16 min-h-16 overflow-y-clip">
        <button
            onclick={() => {
                submenu = 0;
            }}
            class="p-2 flex-1 border-r border-darkborderc"
            class:bg-darkbutton={submenu === 0}
            aria-pressed={submenu === 0}
        >
            <span>{language.theme}</span>
        </button>
        <button
            onclick={() => {
                submenu = 1;
            }}
            class="p-2 flex-1 border-r border-darkborderc"
            class:bg-darkbutton={submenu === 1}
            aria-pressed={submenu === 1}
        >
            <span>{language.sizeAndSpeed}</span>
        </button>
        <button
            onclick={() => {
                submenu = 2;
            }}
            class="p-2 flex-1 border-r border-darkborderc"
            class:bg-darkbutton={submenu === 2}
            aria-pressed={submenu === 2}
        >
            <span>{language.others}</span>
        </button>
    </div>
{/if}

{#if submenu === 0 || submenu === -1}
    <SettingRenderer items={displayThemeSettingsItems} />
    {#if isTauriWindows}
        <WindowsTransparencySettings />
    {/if}
    {#if isTauriLinux}
        <LinuxWindowSettings />
    {/if}
{/if}

{#if submenu === 1 || submenu === -1}
    <SettingRenderer items={displaySizeSettingsItems} />
{/if}

{#if submenu === 2 || submenu === -1}
    <SettingRenderer items={displayOtherSettingsItems} />
{/if}
