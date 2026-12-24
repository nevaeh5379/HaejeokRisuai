<script lang="ts">
  import { untrack } from "svelte";
  import * as m from "src/paraglide/messages";
  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import OtherBotSettingsMemory from "./OtherBotSettingsMemory.svelte";
  import {
    createMemorySettingsDefaults,
    memorySettingKeys,
    type MemorySettingsState,
  } from "./OtherBotSettingsHelpers";

  const defaultMemorySettings = createMemorySettingsDefaults();
  const settingsQuery = createSqlQuery({
    query: async () => {
      trackSettingKeys(memorySettingKeys);
      const sql = await getSqlStorage();
      return sql.setting.getMany(memorySettingKeys);
    },
  });
  const settingsValues = $derived({
    ...defaultMemorySettings,
    ...(settingsQuery.data ?? {}),
  });
  let appSettings = $state<MemorySettingsState>(
    structuredClone($state.snapshot(defaultMemorySettings)),
  );
  let lastSettingsSnapshot = "";
  let previousSettingsSnapshot: MemorySettingsState | null = null;
  let pendingSettingsWrites = 0;

  $effect(() => {
    if (settingsQuery.data == null) return;
    if (pendingSettingsWrites > 0) return;
    const incoming = structuredClone($state.snapshot(settingsValues));
    const serialized = JSON.stringify(incoming);
    if (serialized === lastSettingsSnapshot) return;
    appSettings = incoming;
    lastSettingsSnapshot = serialized;
    previousSettingsSnapshot = structuredClone($state.snapshot(incoming));
  });

  $effect(() => {
    if (settingsQuery.data == null) return;
    const snapshot = $state.snapshot(appSettings);
    const serialized = JSON.stringify(snapshot);
    if (serialized === lastSettingsSnapshot) return;
    const previous = previousSettingsSnapshot;
    lastSettingsSnapshot = serialized;
    previousSettingsSnapshot = structuredClone($state.snapshot(snapshot));
    if (!previous) return;
    pendingSettingsWrites += 1;
    void (async () => {
      try {
        const sql = await getSqlStorage();
        for (const key of memorySettingKeys) {
          if (JSON.stringify(previous[key]) !== JSON.stringify(snapshot[key])) {
            await sql.setting.set(key, snapshot[key]);
          }
        }
      } finally {
        pendingSettingsWrites -= 1;
      }
    })();
  });

  // HypaV3 ratio clamping
  $effect(() => {
    const settings = appSettings.hypaV3Presets.at(appSettings.hypaV3PresetId)?.settings;
    if (!settings) return;
    const currentValue = settings.similarMemoryRatio;
    if (!currentValue) return;
    untrack(() => {
      const newValue = Math.min(currentValue, 1);
      settings.similarMemoryRatio = newValue;
      if (newValue + settings.recentMemoryRatio > 1) {
        settings.recentMemoryRatio = 1 - newValue;
      }
    });
  });

  $effect(() => {
    const settings = appSettings.hypaV3Presets.at(appSettings.hypaV3PresetId)?.settings;
    if (!settings) return;
    const currentValue = settings.recentMemoryRatio;
    if (!currentValue) return;
    untrack(() => {
      const newValue = Math.min(currentValue, 1);
      settings.recentMemoryRatio = newValue;
      if (newValue + settings.similarMemoryRatio > 1) {
        settings.similarMemoryRatio = 1 - newValue;
      }
    });
  });
</script>

<div class="mb-3 flex items-center justify-between">
  <h2 class="text-2xl font-bold">{m.longTermMemory()}</h2>
</div>

<OtherBotSettingsMemory {appSettings} disabled={true} />
