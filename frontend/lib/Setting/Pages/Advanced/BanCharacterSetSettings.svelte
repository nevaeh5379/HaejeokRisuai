<script lang="ts">
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import * as m from "src/paraglide/messages";
    import { getSafeNavigatorLanguage } from "src/ts/util/locale";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import Accordion from "src/lib/UI/Accordion.svelte";

    const characterSets = [
        'Latn', 'Hani', 'Arab', 'Deva', 'Cyrl', 'Beng', 'Hira', 'Kana', 'Telu', 'Hang',
        'Taml', 'Thai', 'Gujr', 'Knda', 'Ethi', 'Khmr', 'Grek', 'Hebr',
    ];

    const characterSetsPreview: Record<string, string> = {
        'Latn': "ABC", 'Hani': "汉漢", 'Arab': "اعب", 'Deva': "अआइ", 'Cyrl': "АБВ",
        'Beng': "অআই", 'Hira': "あい", 'Kana': "アイ", 'Telu': "అఆఇ", 'Hang': "가나다",
        'Taml': "அஆஇ", 'Thai': "กขค", 'Gujr': "અઆઇ", 'Knda': "ಅಆಇ", 'Ethi': "ሀሁሂ",
        'Khmr': "កខគ", 'Grek': "ΑΒΓ", 'Hebr': "אבג",
    };

    const settingsKeys = ["banCharacterset"] as const;
    const settingsDefaults: { banCharacterset: string[] } = { banCharacterset: [] };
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
    const bannedCharacterSets = $derived(settings.banCharacterset);

    /**
     * Persists the updated banned character set list to SQL storage.
     * 갱신된 금지 문자 집합 목록을 SQL 저장소에 저장합니다.
     *
     * @param characterSets - Character set codes to persist. 저장할 문자 집합 코드 목록입니다.
     */
    async function saveBannedCharacterSets(characterSets: string[]): Promise<void> {
        const sql = await getSqlStorage();
        await sql.setting.set("banCharacterset", characterSets);
    }

    /**
     * Toggles a character set in the banned list and writes the result.
     * 금지 목록에서 문자 집합을 토글하고 결과를 저장합니다.
     *
     * @param set - Character set code to toggle. 토글할 문자 집합 코드입니다.
     */
    function toggleCharacterSet(set: string): void {
        const next = bannedCharacterSets.includes(set)
            ? bannedCharacterSets.filter((item) => item !== set)
            : [...bannedCharacterSets, set];
        void saveBannedCharacterSets(next);
    }
</script>

<Accordion styled name={m.banCharacterset()}>
    {#each characterSets as set (set)}
        <Button styled={bannedCharacterSets.includes(set) ? 'primary' : "outlined"} onclick={() => {
            toggleCharacterSet(set)
        }}>
            {new Intl.DisplayNames([getSafeNavigatorLanguage(),'en'], { type: 'script' }).of(set)} ({characterSetsPreview[set]})
        </Button>
    {/each}
</Accordion>
