<script lang="ts">
    import * as m from "src/paraglide/messages";
    import Help from "src/lib/Others/Help.svelte";
    import LoreBookSetting from "src/lib/SideBars/LoreBook/LoreBookSetting.svelte";
    
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    interface Props {
      openLoreList?: boolean;
    }

  let { openLoreList = $bindable(false) }: Props = $props();
  const settingsKeys = ["loreBook", "loreBookPage"] as const;
  const settingsDefaults = { loreBook: [], loreBookPage: 0 };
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
  const loreBooks = $derived(settings.loreBook ?? []);
  const currentLoreBook = $derived(loreBooks[settings.loreBookPage ?? 0] ?? loreBooks[0]);
</script>
<h2 class="mb-2 text-2xl font-bold mt-2">{m.globalLoreBook()} <Help key="lorebook" /></h2>
<button onclick={() => {openLoreList = true}} class="mt-4 drop-shadow-lg p-3 flex justify-center items-center ml-2 mr-2 rounded-lg bg-selected mb-4">{currentLoreBook?.name ?? ""}</button>

<LoreBookSetting globalMode />