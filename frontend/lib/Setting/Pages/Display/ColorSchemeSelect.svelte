<script lang="ts">
    import * as m from "src/paraglide/messages";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import {
        colorSchemeList,
        colorSchemePresets,
        defaultColorScheme,
        updateColorScheme,
        type ColorScheme,
    } from 'src/ts/gui/colorscheme';

    const settingsKeys = ["colorSchemeName", "customColorScheme"] as const;
    const settingsDefaults = { colorSchemeName: "", customColorScheme: defaultColorScheme };
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(settingsKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(settingsKeys);
        },
    });
    const settings = $derived({ ...settingsDefaults, ...(settingsQuery.data ?? {}) });
    const colorSchemeName = $derived(settings.colorSchemeName);
    const customColorScheme = $derived(settings.customColorScheme);

    /**
     * Persists a color scheme and its name, then applies it to the document.
     * 색상 구성을 이름과 함께 저장한 뒤 문서에 적용합니다.
     *
     * @param scheme - Color scheme to persist. 저장할 색상 구성입니다.
     * @param name - Color scheme name to persist. 저장할 색상 구성 이름입니다.
     */
    async function persistColorScheme(scheme: ColorScheme, name: string): Promise<void> {
        const sql = await getSqlStorage();
        await sql.setting.set("colorScheme", scheme);
        await sql.setting.set("colorSchemeName", name);
        await updateColorScheme();
    }

    /**
     * Applies one of the built-in color schemes.
     * 기본 제공 색상 구성 중 하나를 적용합니다.
     *
     * @param scheme - Built-in scheme name to apply. 적용할 기본 구성 이름입니다.
     */
    function selectPresetScheme(scheme: keyof typeof colorSchemePresets): void {
        void persistColorScheme(structuredClone($state.snapshot(colorSchemePresets[scheme])), scheme);
    }

    /**
     * Applies the user's custom color scheme.
     * 사용자 지정 색상 구성을 적용합니다.
     */
    function selectCustomScheme(): void {
        void persistColorScheme(structuredClone($state.snapshot(customColorScheme)), "custom");
    }

    const formatSchemeName = (name: string) => {
        if (name === 'custom') {
            return 'Custom';
        }

        return name
            .split('-')
            .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
            .join(' ');
    };

    const paletteStyle = (scheme: ColorScheme) => {
        const { bgcolor, darkbg, borderc, selected } = scheme;

        return `background: conic-gradient(from 45deg, ${bgcolor} 0deg 90deg, ${darkbg} 90deg 180deg, ${borderc} 180deg 270deg, ${selected} 270deg 360deg);`;
    };
</script>

<span class="text-textcolor mt-4">{m.colorScheme()}</span>

<div class="mt-2 grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-2">
    {#each colorSchemeList as scheme (scheme)}
        <button
            type="button"
            class="flex min-h-28 flex-col items-center justify-center gap-2 rounded-md border p-3 text-center transition-colors hover:bg-darkbutton focus:outline-hidden focus:ring-2 focus:ring-borderc"
            class:border-borderc={colorSchemeName === scheme}
            class:border-darkborderc={colorSchemeName !== scheme}
            class:bg-darkbutton={colorSchemeName === scheme}
            aria-pressed={colorSchemeName === scheme}
            title={formatSchemeName(scheme)}
            onclick={() => selectPresetScheme(scheme)}
        >
            <span
                class="palette-wheel relative h-14 w-14 overflow-hidden rounded-full shadow-sm"
                aria-hidden="true"
            >
                <span class="palette-wheel-fill" style={paletteStyle(colorSchemePresets[scheme])}></span>
            </span>
            <span class="w-full truncate text-sm text-textcolor">{formatSchemeName(scheme)}</span>
        </button>
    {/each}

    <button
        type="button"
        class="flex min-h-28 flex-col items-center justify-center gap-2 rounded-md border p-3 text-center transition-colors hover:bg-darkbutton focus:outline-hidden focus:ring-2 focus:ring-borderc"
        class:border-borderc={colorSchemeName === 'custom'}
        class:border-darkborderc={colorSchemeName !== 'custom'}
        class:bg-darkbutton={colorSchemeName === 'custom'}
        aria-pressed={colorSchemeName === 'custom'}
        title="Custom"
        onclick={selectCustomScheme}
    >
        <span
            class="palette-wheel relative h-14 w-14 overflow-hidden rounded-full shadow-sm"
            aria-hidden="true"
        >
            <span class="palette-wheel-fill" style={paletteStyle(customColorScheme)}></span>
        </span>
        <span class="w-full truncate text-sm text-textcolor">Custom</span>
    </button>
</div>

<style>
    .palette-wheel {
        box-shadow:
            inset 0 0 0 1px rgb(255 255 255 / 0.2),
            0 1px 2px rgb(0 0 0 / 0.15);
        box-shadow:
            inset 0 0 0 1px color-mix(in srgb, var(--risu-theme-textcolor) 20%, transparent),
            0 1px 2px rgb(0 0 0 / 0.15);
    }

    .palette-wheel-fill {
        position: absolute;
        inset: -1px;
        border-radius: inherit;
    }
</style>
