import { untrack } from "svelte";
import { useSettingsSave } from "src/ts/setting/debouncedWrite";
import type { SettingContext, SettingItem } from "src/ts/setting/types";
import { setSettingValue, UNINITIALIZED } from "src/ts/setting/utils";

/**
 * Shows edits immediately and keeps them visible until the SQL query catches up.
 * 편집 값을 즉시 표시하고 SQL 조회 결과에 반영될 때까지 유지함.
 */
export function createSettingInput<T extends string | number | null>(
  read: () => T,
  context: () => SettingContext,
  metadata: () => SettingItem,
) {
  const save = useSettingsSave();
  let pending = $state.raw<T | typeof UNINITIALIZED>(UNINITIALIZED);
  let revision = 0;

  function get() {
    return pending === UNINITIALIZED ? read() : pending;
  }

  function set(value: T) {
    untrack(() => {
      if (value === get()) return;
      pending = value;
      const edit = ++revision;
      const item = metadata();
      const preset = context().preset;
      save.schedule(async () => {
        try {
          await setSettingValue(item, value, { ...context(), preset });
          if (edit === revision && read() === value) pending = UNINITIALIZED;
        } catch (error) {
          if (edit === revision) pending = UNINITIALIZED;
          throw error;
        }
      });
    });
  }

  $effect(() => {
    const persisted = read();
    if (!save.pending && pending === persisted) pending = UNINITIALIZED;
  });

  return { get, set };
}
