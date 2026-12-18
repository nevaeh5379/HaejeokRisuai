<script lang="ts">
    import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
    import { createSettingsQuery } from "src/ts/storage/sql/sqlQuery.svelte";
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

    const settingsQuery = createSettingsQuery(
        ["textTheme", "customTextTheme"] as const,
        { textTheme: "standard", customTextTheme: defaultCustomTextTheme },
    );
    const textTheme = $derived(settingsQuery.values.textTheme);

    let customTextTheme = $state<CustomTextTheme>(structuredClone($state.snapshot(defaultCustomTextTheme)));
    let textThemeInitialized = $state(false);

    $effect(() => {
        if (textThemeInitialized || !settingsQuery.loaded) return;
        customTextTheme = structuredClone($state.snapshot(settingsQuery.values.customTextTheme));
        textThemeInitialized = true;
    });

    /**
     * Persists the custom text theme and reapplies text CSS variables.
     * 사용자 지정 텍스트 테마를 저장하고 텍스트 CSS 변수를 다시 적용합니다.
     */
    async function saveTextTheme(): Promise<void> {
        const snapshot = $state.snapshot(customTextTheme);
        const sql = await getSqlStorage();
        await sql.setting.set("customTextTheme", snapshot);
        updateTextThemeAndCSS();
    }
</script>

{#if textTheme === 'custom'}
    {#each colors as color}
        <div class="flex items-center mt-2">
            <ColorInput
                nullable={color[2]}
                bind:value={customTextTheme[color[0]]}
                oninput={() => void saveTextTheme()}
            />
            <span class="ml-2">{color[1]}</span>
        </div>
    {/each}
{/if}
