<script lang="ts">
    import { appSettings } from "src/ts/storage/sql/settingsStorage.svelte";
    import { language } from "src/lang";
    import { getSafeNavigatorLanguage } from "src/ts/locale";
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
</script>

<Accordion styled name={language.banCharacterset}>
    {#each characterSets as set}
        <Button styled={appSettings.banCharacterset.includes(set) ? 'primary' : "outlined"} onclick={(e) => {
            if (appSettings.banCharacterset.includes(set)) {
                appSettings.banCharacterset = appSettings.banCharacterset.filter((item: string) => item !== set)
            } else {
                appSettings.banCharacterset.push(set)
            }
        }}>
            {new Intl.DisplayNames([getSafeNavigatorLanguage(),'en'], { type: 'script' }).of(set)} ({characterSetsPreview[set]})
        </Button>
    {/each}
</Accordion>
