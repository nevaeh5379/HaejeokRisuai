import { onDestroy } from "svelte";
import { SvelteMap } from "svelte/reactivity";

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
  const drafts = new SvelteMap<string, { value: T }>();
  const running = new Set<Promise<void>>();

  function flushKey(key: string) {
    const edit = edits.get(key);
    if (!edit) return;
    clearTimeout(edit.timer);
    edits.delete(key);
    const run = () => write(edit.value, key);
    const result = queue.then(run).finally(() => {
      running.delete(result);
      if (drafts.get(key) === edit) drafts.delete(key);
    });
    running.add(result);
    queue = result.then(() => undefined, () => undefined);
    return result;
  }

  function schedule(value: T, key = "") {
    const previous = edits.get(key);
    if (previous) clearTimeout(previous.timer);
    const edit = {
      value: previous && merge ? merge(previous.value, value) : value,
      timer: setTimeout(() => {
        void flushKey(key)?.catch(reportSaveFailure);
      }, SETTINGS_DEBOUNCE_MS),
    };
    edits.set(key, edit);
    drafts.set(key, edit);
  }

  async function flush() {
    const batch = [];
    for (const key of edits.keys()) batch.push(flushKey(key));
    const results = await Promise.allSettled(batch.length ? batch : [...running]);
    for (const result of results) {
      if (result.status === "rejected") throw result.reason;
    }
  }

  return {
    schedule,
    flush,
    draft: (key: string) => drafts.get(key)?.value,
    get pending() {
      return drafts.size > 0;
    },
  };
}

function reportSaveFailure(error: unknown) {
  console.error("Settings save failed", error);
}

export function useSettingsSave() {
  const save = createDebouncedWrite((run) => run());
  onDestroy(() => void save.flush().catch(reportSaveFailure));
  return save;
}

export function usePatchSave<T extends object>(write: (patch: T, id: string) => Promise<void>) {
  const save = createDebouncedWrite<T>(write, (previous, next) => ({ ...previous, ...next }));
  onDestroy(() => void save.flush().catch(reportSaveFailure));
  return save;
}
