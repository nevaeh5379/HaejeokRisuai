<script lang="ts">
    import { useSettingsSave } from "src/ts/setting/debouncedWrite";
    import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { updateTextThemeAndCSS } from 'src/ts/gui/colorscheme';
    import ColorInput from 'src/lib/UI/GUI/ColorInput.svelte';

    const colors = [
        ['FontColorStandard', 'Normal Text', false],
        ['FontColorItalic', 'Italic Text', false],
        ['FontColorBold', 'Bold Text', false],
        ['FontColorItalicBold', 'Italic Bold Text', false],
        ['FontColorQuote1', 'Single Quote Text', true],
        ['FontColorQuote2', 'Double Quote Text', true],
    ] as const;

    type CustomTextTheme = SettingFields["customTextTheme"];

    const defaultCustomTextTheme: CustomTextTheme = {
        FontColorStandard: "#ffffff",
        FontColorItalic: "#8C8D93",
        FontColorBold: "#ffffff",
        FontColorItalicBold: "#8C8D93",
        FontColorQuote1: "#8BE9FD",
        FontColorQuote2: "#FFB86C",
    };

    const settingsKeys = ["textTheme", "customTextTheme"] as const;
    const settingsDefaults = {
        textTheme: "standard",
        customTextTheme: defaultCustomTextTheme,
    };
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(settingsKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(settingsKeys);
        },
    });
    const settings = $derived({
        ...settingsDefaults,
        ...(settingsQuery.data ?? {}),
    });
    const textTheme = $derived(settings.textTheme);

    let customTextTheme = $state<CustomTextTheme>(structuredClone($state.snapshot(defaultCustomTextTheme)));
    let textThemeInitialized = $state(false);

    $effect(() => {
        if (textThemeInitialized || settingsQuery.data == null) return;
        customTextTheme = structuredClone($state.snapshot(settings.customTextTheme));
        textThemeInitialized = true;
    });

    const settingsSave = useSettingsSave();

    /**
     * Persists the custom text theme and reapplies text CSS variables.
     * 사용자 지정 텍스트 테마를 저장하고 텍스트 CSS 변수를 다시 적용함.
     */
    function saveTextTheme(): void {
        const snapshot = $state.snapshot(customTextTheme);
        settingsSave.schedule(async () => {
            const sql = await getSqlStorage();
            await sql.setting.set("customTextTheme", snapshot);
            await updateTextThemeAndCSS();
        });
    }
</script>

{#if textTheme === 'custom'}
    {#each colors as color (color[0])}
        <div class="flex items-center mt-2">
            <ColorInput
                nullable={color[2]}
                bind:value={customTextTheme[color[0]]}
                oninput={() => saveTextTheme()}
            />
            <span class="ml-2">{color[1]}</span>
        </div>
    {/each}
{/if}
