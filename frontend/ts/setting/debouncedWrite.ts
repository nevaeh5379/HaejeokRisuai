import { onDestroy } from "svelte";

export const SETTINGS_DEBOUNCE_MS = 500;

type Write = () => Promise<void>;

/**
 * Coalesces edits by destination and serializes saves even after a failed write.
 * 저장 대상별로 편집 내용을 합치고 쓰기가 실패해도 후속 저장을 순서대로 실행함.
 */
export function createDebouncedWrite<T = Write>(
  write: (value: T, key: string) => Promise<void>,
  merge?: (previous: T, next: T) => T,
) {
  const edits = new Map<string, { value: T; timer: ReturnType<typeof setTimeout> }>();
  let queue = Promise.resolve();
  let writing = 0;

  function flushKey(key: string) {
    const edit = edits.get(key);
    if (!edit) return queue;
    clearTimeout(edit.timer);
    edits.delete(key);
    writing++;
    const run = () => write(edit.value, key);
    queue = queue.then(run, run).finally(() => {
      writing--;
    });
    return queue;
  }

  function schedule(value: T, key = "") {
    const previous = edits.get(key);
    if (previous) clearTimeout(previous.timer);
    edits.set(key, {
      value: previous && merge ? merge(previous.value, value) : value,
      timer: setTimeout(() => void flushKey(key), SETTINGS_DEBOUNCE_MS),
    });
  }

  function flush() {
    for (const key of edits.keys()) void flushKey(key);
    return queue;
  }

  return {
    schedule,
    flush,
    get pending() {
      return edits.size > 0 || writing > 0;
    },
  };
}

export function useSettingsSave() {
  const save = createDebouncedWrite((run) => run());
  onDestroy(() => void save.flush());
  return save;
}

export function usePatchSave<T extends object>(write: (patch: T, id: string) => Promise<void>) {
  const save = createDebouncedWrite<T>(write, (previous, next) => ({ ...previous, ...next }));
  onDestroy(() => void save.flush());
  return save;
}
