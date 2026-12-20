<script lang="ts">
    import * as m from "src/paraglide/messages";
    import { saveImage } from '../../../../ts/storage/files/assetPersistence';
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import { selectSingleFile } from 'src/ts/util/util';
    import Check from 'src/lib/UI/GUI/CheckInput.svelte';

    const settingsKeys = ["customBackground"] as const;
    const settingsDefaults = { customBackground: "" };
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
    const customBackground = $derived(settings.customBackground);

    /**
     * Persists the custom background setting value.
     * 사용자 지정 배경 설정 값을 저장합니다.
     *
     * @param value - Background asset value to persist. 저장할 배경 에셋 값입니다.
     */
    async function saveCustomBackground(value: string): Promise<void> {
        const sql = await getSqlStorage();
        await sql.setting.set("customBackground", value);
    }
</script>

<div class="flex items-center mt-2">
    <Check
        check={customBackground !== ''}
        onChange={async (check) => {
            if (check) {
                await saveCustomBackground('-');
                const d = await selectSingleFile(['png', 'webp', 'gif']);
                if (!d) {
                    await saveCustomBackground('');
                    return;
                }
                const img = await saveImage(d.data);
                await saveCustomBackground(img);
            } else {
                await saveCustomBackground('');
            }
        }}
        name={m.useCustomBackground()}
    />
</div>
