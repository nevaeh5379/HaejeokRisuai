<script lang="ts">
  import { onBoundaryError } from "@risuai/protocol/boundaries/error.ts";
  import { SETTINGS_DEBOUNCE_MS } from "src/ts/setting/debouncedWrite";
  import { onDestroy, untrack } from "svelte";
  import { SvelteMap, SvelteSet } from "svelte/reactivity";
  import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
  import * as m from "src/paraglide/messages";
  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { batchStorageNotifications, trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import OtherBotSettingsMemory from "./OtherBotSettingsMemory.svelte";
  import {
    createMemorySettingsDefaults,
    memorySettingKeys,
    type MemorySettingKey,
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

  let pendingOverrides = $state<Partial<MemorySettingsState>>({});
  const pendingTimers = new SvelteMap<MemorySettingKey, ReturnType<typeof setTimeout>>();
  const pendingWriters = new SvelteMap<MemorySettingKey, () => Promise<void>>();
  const tokens = new SvelteMap<MemorySettingKey, symbol>();
  const settledKeys = new SvelteSet<MemorySettingKey>();
  let writeQueue: Promise<void> = Promise.resolve();

  const settings = $derived<MemorySettingsState>({
    ...defaultMemorySettings,
    ...(settingsQuery.data ?? {}),
    ...pendingOverrides,
  });

  $effect(() => {
    if (settingsQuery.data == null) return;
    untrack(() => {
      if (settledKeys.size === 0) return;
      for (const key of settledKeys) {
        delete pendingOverrides[key];
      }
      settledKeys.clear();
    });
  });

  /**
   * Serializes asynchronous setting writes without letting a prior failure block subsequent saves.
   * 이전 실패가 후속 저장을 막지 않도록 비동기 설정 쓰기를 직렬화함.
   *
   * @param run - Async write task to enqueue. 큐에 넣을 비동기 쓰기 작업.
   */
  function enqueueWrite(run: () => Promise<void>): void {
    writeQueue = writeQueue.then(run, run).catch(
      onBoundaryError((error) => {
        console.error("Memory settings save failed", error);
      }),
    );
  }

  /**
   * Cancels any scheduled debounce timer and pending writer for a setting key.
   * 특정 설정 키에 예약된 디바운스 타이머와 대기 쓰기를 취소함.
   *
   * @param key - Memory setting key to clear. 정리할 장기 기억 설정 키.
   */
  function clearPendingKey(key: MemorySettingKey): void {
    const existingTimer = pendingTimers.get(key);
    if (existingTimer) {
      clearTimeout(existingTimer);
      pendingTimers.delete(key);
    }
    pendingWriters.delete(key);
    settledKeys.delete(key);
  }

  function enqueueBatch(writers: Array<() => Promise<void>>) {
    enqueueWrite(() => batchStorageNotifications(async () => {
      const failures: Error[] = [];
      for (const write of writers) {
        try {
          await write();
        } catch (error) {
          failures.push(error instanceof Error ? error : new Error(String(error)));
        }
      }
      if (failures.length) throw new AggregateError(failures, "Memory settings save failed");
    }));
  }

  function prepareWrite<K extends MemorySettingKey>(key: K, value: SettingFields[K]) {
    clearPendingKey(key);
    const token = Symbol(key);
    tokens.set(key, token);
    pendingOverrides[key] = value;
    return async () => {
      try {
        const sql = await getSqlStorage();
        await sql.setting.set(key, value);
        if (tokens.get(key) === token) settledKeys.add(key);
      } catch (error) {
        if (tokens.get(key) === token) delete pendingOverrides[key];
        throw error;
      } finally {
        if (tokens.get(key) === token) tokens.delete(key);
      }
    };
  }

  /**
   * Updates a single memory setting key with optional immediate persistence or 500ms debounce.
   * 단일 장기 기억 설정 키를 즉시 저장 또는 500ms 디바운스로 갱신함.
   *
   * @param key - Setting key to update. 갱신할 설정 키.
   * @param value - Next value for the key. 키의 새 값.
   * @param immediate - When `true`, writes right away instead of debouncing. `true`이면 디바운스 없이 즉시 저장함.
   */
  function updateSetting<K extends MemorySettingKey>(
    key: K,
    value: SettingFields[K],
    immediate = false,
  ): void {
    const write = prepareWrite(key, value);
    if (immediate) {
      enqueueWrite(write);
      return;
    }

    pendingWriters.set(key, write);
    const timer = setTimeout(() => {
      pendingTimers.delete(key);
      const pending = pendingWriters.get(key);
      if (!pending) return;
      pendingWriters.delete(key);
      enqueueWrite(pending);
    }, SETTINGS_DEBOUNCE_MS);
    pendingTimers.set(key, timer);
  }

  /**
   * Applies multiple memory setting updates atomically in a single storage notification batch.
   * 여러 장기 기억 설정 갱신을 단일 저장소 알림 배치로 묶어 적용함.
   *
   * @param apply - Callback invoking `set` for each changed key. 변경된 각 키에 대해 `set`을 호출하는 콜백.
   */
  function updateSettingsBatch(
    apply: (set: <K extends MemorySettingKey>(key: K, value: SettingFields[K]) => void) => void,
  ): void {
    const writers: Array<() => Promise<void>> = [];
    apply((key, value) => writers.push(prepareWrite(key, value)));
    if (writers.length === 0) return;
    enqueueBatch(writers);
  }

  onDestroy(() => {
    for (const timer of pendingTimers.values()) {
      clearTimeout(timer);
    }
    pendingTimers.clear();
    if (pendingWriters.size === 0) return;
    const writers = [...pendingWriters.values()];
    pendingWriters.clear();
    enqueueBatch(writers);
  });
</script>

<div class="mb-3 flex items-center justify-between">
  <h2 class="text-2xl font-bold">{m.longTermMemory()}</h2>
</div>

<OtherBotSettingsMemory
  {settings}
  disabled={true}
  {updateSetting}
  {updateSettingsBatch}
/>
