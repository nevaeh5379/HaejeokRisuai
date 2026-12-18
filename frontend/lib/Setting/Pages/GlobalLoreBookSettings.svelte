<script lang="ts">
    import { language } from "src/lang";
    import Help from "src/lib/Others/Help.svelte";
    import LoreBookSetting from "src/lib/SideBars/LoreBook/LoreBookSetting.svelte";
    
    import { createSettingsQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    interface Props {
      openLoreList?: boolean;
    }

  let { openLoreList = $bindable(false) }: Props = $props();
  const settingsQuery = createSettingsQuery(
    ["loreBook", "loreBookPage"] as const,
    { loreBook: [], loreBookPage: 0 },
  );
  const loreBooks = $derived(settingsQuery.values.loreBook ?? []);
  const currentLoreBook = $derived(loreBooks[settingsQuery.values.loreBookPage ?? 0] ?? loreBooks[0]);
</script>
<h2 class="mb-2 text-2xl font-bold mt-2">{language.globalLoreBook} <Help key="lorebook" /></h2>
<button onclick={() => {openLoreList = true}} class="mt-4 drop-shadow-lg p-3 flex justify-center items-center ml-2 mr-2 rounded-lg bg-selected mb-4">{currentLoreBook?.name ?? ""}</button>

<LoreBookSetting globalMode />