<script lang="ts">
  import { untrack } from "svelte";
  import * as m from "src/paraglide/messages";
  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { batchStorageNotifications, trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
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
  let appSettings = $state<MemorySettingsState>(createMemorySettingsDefaults());
  let lastSettingsSnapshot = "";
  let previousSettingsSnapshot: MemorySettingsState | null = null;
  let pendingSettingsWrites = 0;
  let settingsWriteQueue: Promise<void> = Promise.resolve();

  $effect(() => {
    if (settingsQuery.data == null) return;
    if (pendingSettingsWrites > 0) return;
    const incoming = $state.snapshot(settingsValues);
    const serialized = JSON.stringify(incoming);
    if (serialized === lastSettingsSnapshot) return;
    appSettings = incoming;
    lastSettingsSnapshot = serialized;
    previousSettingsSnapshot = structuredClone(incoming);
  });

  $effect(() => {
    if (settingsQuery.data == null) return;
    const snapshot = $state.snapshot(appSettings);
    const serialized = JSON.stringify(snapshot);
    if (serialized === lastSettingsSnapshot) return;
    const previous = previousSettingsSnapshot;
    lastSettingsSnapshot = serialized;
    previousSettingsSnapshot = snapshot;
    if (!previous) return;
    const changedKeys = memorySettingKeys.filter(
      (key) => JSON.stringify(previous[key]) !== JSON.stringify(snapshot[key]),
    );
    if (changedKeys.length === 0) return;
    pendingSettingsWrites += 1;
    const runWrite = async (): Promise<void> => {
      const sql = await getSqlStorage();
      await batchStorageNotifications(async () => {
        for (const key of changedKeys) {
          await sql.setting.set(key, snapshot[key]);
        }
      });
    };
    settingsWriteQueue = settingsWriteQueue
      .then(runWrite, runWrite)
      .finally(() => {
        pendingSettingsWrites -= 1;
      });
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
