<script lang="ts">
    import { useSettingsSave } from "src/ts/setting/debouncedWrite";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { alertError } from "src/ts/gui/alert";
    import { BufferToText, selectSingleFile } from "src/ts/util/util";
    import { downloadFile } from "src/ts/core/globalApi.svelte";
    import { colorSchemeSchema } from "@risuai/protocol/domain/colorScheme.ts";
    import {
        defaultColorScheme,
        updateColorScheme,
        type ColorScheme,
    } from 'src/ts/gui/colorscheme';
    import SelectInput from 'src/lib/UI/GUI/SelectInput.svelte';
    import OptionInput from 'src/lib/UI/GUI/OptionInput.svelte';
    import { DownloadIcon, HardDriveUploadIcon } from '@lucide/svelte';

    const colors = [
        ['bgcolor', 'Background'],
        ['darkbg', 'Dark Background'],
        ['borderc', 'Color 1'],
        ['selected', 'Color 2'],
        ['draculared', 'Color 3'],
        ['darkBorderc', 'Color 4'],
        ['darkbutton', 'Color 5'],
        ['textcolor', 'Text Color'],
        ['textcolor2', 'Text Color 2'],
    ] as const;

    type ColorKey = typeof colors[number][0];

    const settingsKeys = ["colorSchemeName", "customColorScheme"] as const;
    const settingsDefaults = { colorSchemeName: "", customColorScheme: defaultColorScheme };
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
    const colorSchemeName = $derived(settings.colorSchemeName);

    let customColorScheme = $state<ColorScheme>(structuredClone($state.snapshot(defaultColorScheme)));
    let colorSchemeInitialized = $state(false);

    $effect(() => {
        if (colorSchemeInitialized || settingsQuery.data == null) return;
        customColorScheme = structuredClone($state.snapshot(settings.customColorScheme));
        colorSchemeInitialized = true;
    });

    const settingsSave = useSettingsSave();

    /**
     * Persists the edited custom color scheme and applies it to the document.
     * 편집한 사용자 지정 색상 구성을 저장하고 문서에 적용함.
     *
     * @param next - Color scheme to persist. 저장할 색상 구성.
     */
    function persistColorScheme(next: ColorScheme): void {
        const snapshot = $state.snapshot(next);
        settingsSave.schedule(async () => {
            const sql = await getSqlStorage();
            await sql.setting.set("customColorScheme", snapshot);
            if (await sql.setting.get("colorSchemeName") !== "custom") return;
            await sql.setting.set("colorScheme", snapshot);
            await updateColorScheme();
        });
    }

    /**
     * Updates one color key of the custom scheme.
     * 사용자 지정 구성의 색상 키 하나를 갱신함.
     *
     * @param key - Color field to update. 갱신할 색상 필드.
     * @param value - New color value. 새 색상 값.
     */
    function updateColorValue(key: ColorKey, value: string): void {
        const next: ColorScheme = { ...customColorScheme };
        next[key] = value;
        customColorScheme = next;
        persistColorScheme(next);
    }

    /**
     * Updates the light/dark type of the custom scheme.
     * 사용자 지정 구성의 라이트/다크 유형을 갱신함.
     *
     * @param value - Selected scheme type value. 선택한 구성 유형 값.
     */
    function updateColorSchemeType(value: string): void {
        const next: ColorScheme = {
            ...customColorScheme,
            type: value === 'light' ? 'light' : 'dark',
        };
        customColorScheme = next;
        persistColorScheme(next);
    }

    /**
     * Exports the current custom color scheme as a JSON file.
     * 현재 사용자 지정 색상 구성을 JSON 파일로 내보냄.
     */
    function exportCurrentScheme(): void {
        void downloadFile("colorScheme.json", JSON.stringify(customColorScheme));
    }

    /**
     * Handles the scheme type select change.
     * 구성 유형 선택 변경을 처리함.
     *
     * @param event - Select change event. 선택 변경 이벤트.
     */
    function handleSchemeTypeChange(event: Event & { currentTarget: EventTarget & HTMLSelectElement }): void {
        updateColorSchemeType(event.currentTarget.value);
    }

    /**
     * Builds a color input handler for one color key.
     * 하나의 색상 키에 대한 색상 입력 핸들러를 만듦.
     *
     * @param key - Color field to update. 갱신할 색상 필드.
     * @returns Handler reading the new value from the input event. 입력 이벤트에서 새 값을 읽는 핸들러.
     */
    function handleColorValueChange(key: ColorKey): (event: Event & { currentTarget: EventTarget & HTMLInputElement }) => void {
        return (event) => {
            updateColorValue(key, event.currentTarget.value);
        };
    }

    /**
     * Imports a custom color scheme from a JSON file.
     * JSON 파일에서 사용자 지정 색상 구성을 가져옴.
     */
    async function importCurrentScheme(): Promise<void> {
        const file = await selectSingleFile(["json"]);
        if (file == null) return;
        try {
            const result = colorSchemeSchema.safeParse(
                JSON.parse(BufferToText(file.data)),
            );
            if (!result.success) {
                await alertError("Invalid color scheme");
                return;
            }
            customColorScheme = result.data;
            persistColorScheme(result.data);
            await settingsSave.flush();
        } catch {
            await alertError("Invalid color scheme");
        }
    }
</script>

{#if colorSchemeName === 'custom'}
    <div class="border border-darkborderc p-2 m-2 rounded-md">
        <SelectInput
            className="mt-2"
            value={customColorScheme.type}
            onchange={handleSchemeTypeChange}
        >
            <OptionInput value="light">Light</OptionInput>
            <OptionInput value="dark">Dark</OptionInput>
        </SelectInput>

        {#each colors as color (color[0])}
            <div class="flex items-center mt-2">
                <input
                    type="color"
                    class="native-color-input"
                    aria-label={color[1]}
                    value={customColorScheme[color[0]]}
                    oninput={handleColorValueChange(color[0])}
                />
                <span class="ml-2">{color[1]}</span>
            </div>
        {/each}

        <div class="grow flex justify-end">
            <button
                class="text-textcolor2 hover:text-green-500 mr-2 cursor-pointer"
                onclick={() => exportCurrentScheme()}
            >
                <DownloadIcon size={18} />
            </button>
            <button
                class="text-textcolor2 hover:text-green-500 cursor-pointer"
                onclick={() => void importCurrentScheme()}
            >
                <HardDriveUploadIcon size={18} />
            </button>
        </div>
    </div>
{/if}

<style>
    .native-color-input {
        width: 1.8rem;
        height: 1.8rem;
        padding: 0;
        border: 0;
        border-radius: 9999px;
        background: transparent;
        cursor: pointer;
        appearance: none;
        -webkit-appearance: none;
    }

    .native-color-input::-webkit-color-swatch-wrapper {
        padding: 0;
    }

    .native-color-input::-webkit-color-swatch {
        border: 1px solid var(--risu-theme-darkborderc);
        border-radius: 9999px;
    }

    .native-color-input::-moz-color-swatch {
        border: 1px solid var(--risu-theme-darkborderc);
        border-radius: 9999px;
    }
</style>
