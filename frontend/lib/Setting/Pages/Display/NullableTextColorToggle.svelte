<script lang="ts">
    import { language } from 'src/lang';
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

    /**
     * Persists or clears one nullable text color setting.
     * 하나의 nullable 텍스트 색상 설정을 저장하거나 삭제합니다.
     *
     * @param value - Color value to persist, or `null` to clear. 저장할 색상 값이며 삭제 시 `null`입니다.
     */
    async function saveColor(value: string | null): Promise<void> {
        currentValue = value ?? undefined;
        const sql = await getSqlStorage();
        if (value === null) {
            await sql.setting.delete(field);
        } else if (field === 'textScreenColor') {
            await sql.setting.set('textScreenColor', value);
        } else {
            await sql.setting.set('textScreenBorder', value);
        }
    }
</script>

{#if currentValue}
    <div class="flex items-center mt-2">
        <Check
            check={true}
            onChange={() => {
                void saveColor(null);
            }}
            name={language[labelKey]}
            hiddenName
        />
        <input
            type="color"
            class="style2 text-sm mr-2"
            value={currentValue}
            oninput={(e) => {
                void saveColor(e.currentTarget.value);
            }}
        />
        <span>{language[labelKey]}</span>
    </div>
{:else}
    <div class="flex items-center mt-2">
        <Check
            check={false}
            onChange={() => {
                void saveColor(defaultColor);
            }}
            name={language[labelKey]}
        />
    </div>
{/if}
