<script lang="ts">
    import { language } from 'src/lang';
    import { saveImage } from '../../../../ts/storage/files/assetPersistence';
    import { appSettings } from "src/ts/storage/sql/settingsStorage.svelte";
    import { selectSingleFile } from 'src/ts/util';
    import Check from 'src/lib/UI/GUI/CheckInput.svelte';
</script>

<div class="flex items-center mt-2">
    <Check
        check={appSettings.customBackground !== ''}
        onChange={async (check) => {
            if (check) {
                appSettings.customBackground = '-';
                const d = await selectSingleFile(['png', 'webp', 'gif']);
                if (!d) {
                    appSettings.customBackground = '';
                    return;
                }
                const img = await saveImage(d.data);
                appSettings.customBackground = img;
            } else {
                appSettings.customBackground = '';
            }
        }}
        name={language.useCustomBackground}
    />
</div>
