<script lang="ts">
    import { useSettingsSave } from "src/ts/setting/debouncedWrite";
    import * as m from "src/paraglide/messages";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import Check from 'src/lib/UI/GUI/CheckInput.svelte';

    interface Props {
        field: 'textScreenColor' | 'textScreenBorder';
        labelKey: 'textBackgrounds' | 'textScreenBorder';
        defaultColor: string;
    }

    let { field, labelKey, defaultColor }: Props = $props();

    /**
     * Explicit map of label keys to Paraglide message getters, keeping tree-shaking of unused messages intact.
     * 미사용 메시지의 트리 셰이킹을 유지하기 위한 라벨 키와 Paraglide 메시지 getter의 명시적 매핑.
     */
    const labelTextMap: Record<Props['labelKey'], () => string> = {
        /**
         * Returns the localized label for the "Text Backgrounds" setting.
         * "Text Backgrounds" 설정의 현지화된 라벨을 반환함.
         */
        textBackgrounds: () => m.textBackgrounds(),
        /**
         * Returns the localized label for the "Text Screen Border" setting.
         * "Text Screen Border" 설정의 현지화된 라벨을 반환함.
         */
        textScreenBorder: () => m.textScreenBorder(),
    };

    const rootKeys = ["textScreenColor", "textScreenBorder"] as const;
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(rootKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(rootKeys);
        },
    });
    let currentValue = $state<string | undefined>(undefined);
    let colorInitialized = $state(false);
    $effect(() => {
        if (colorInitialized || settingsQuery.data == null) return;
        currentValue = settingsQuery.data[field] ?? undefined;
        colorInitialized = true;
    });

    const settingsSave = useSettingsSave();

    /**
     * Persists or clears one nullable text color setting.
     * nullable 텍스트 색상 설정 하나를 저장하거나 삭제함.
     *
     * @param value - Color value to persist, or `null` to clear. 저장할 색상 값, 삭제 시 `null`.
     */
    function saveColor(value: string | null): void {
        currentValue = value ?? undefined;
        const target = field;
        settingsSave.schedule(async () => {
            const sql = await getSqlStorage();
            if (value === null) {
                await sql.setting.delete(target);
            } else if (target === 'textScreenColor') {
                await sql.setting.set('textScreenColor', value);
            } else {
                await sql.setting.set('textScreenBorder', value);
            }
        });
    }
</script>

{#if currentValue}
    <div class="flex items-center mt-2">
        <Check
            check={true}
            onChange={() => {
                saveColor(null);
            }}
            name={labelTextMap[labelKey]()}
            hiddenName
        />
        <input
            type="color"
            class="style2 text-sm mr-2"
            value={currentValue}
            oninput={(e) => {
                saveColor(e.currentTarget.value);
            }}
        />
        <span>{labelTextMap[labelKey]()}</span>
    </div>
{:else}
    <div class="flex items-center mt-2">
        <Check
            check={false}
            onChange={() => {
                saveColor(defaultColor);
            }}
            name={labelTextMap[labelKey]()}
        />
    </div>
{/if}
