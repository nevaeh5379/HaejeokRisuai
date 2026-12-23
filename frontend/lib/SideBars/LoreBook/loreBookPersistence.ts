/**
 * Pending debounced persistence entry for a lorebook list.
 * 로어북 목록의 대기 중인 디바운스 저장 항목.
 */
interface PendingLoreSave<TTarget, TPayload> {
  target: TTarget;
  payload: TPayload;
  json: string;
  save: (target: TTarget, payload: TPayload) => Promise<void>;
}

/**
 * Controller that coalesces rapid lorebook edits into debounced writes
 * while allowing immediate flush on unmount or selection change.
 * 빠른 로어북 편집을 디바운스 쓰기로 병합하면서 언마운트나 선택 변경 시 즉시 플러시하는 컨트롤러.
 */
export interface DebouncedLoreSaver<TTarget, TPayload> {
  schedule: (
    target: TTarget,
    payload: TPayload,
    json: string,
    save: (target: TTarget, payload: TPayload) => Promise<void>,
  ) => void;
  flush: () => void;
  cancel: () => void;
  hasPending: () => boolean;
  isEcho: (json: string) => boolean;
  resetEcho: (json: string | null) => void;
}

/**
 * Input used to decide whether an incoming query snapshot should overwrite local lorebook state.
 * 들어온 쿼리 스냅샷으로 로컬 로어북 상태를 덮어쓸지 결정하는 입력값.
 */
export interface LoreHydrationCheck {
  incomingJson: string;
  currentJson: string;
  hasPendingSave: boolean;
  isSaveEcho: boolean;
}

/**
 * Creates a debounced lorebook saver that tracks the last persisted JSON to suppress self-echoes.
 * 자기 저장 에코를 억제하기 위해 마지막으로 저장한 JSON을 추적하는 디바운스 로어북 저장기를 생성함.
 *
 * @param delayMs - Debounce interval in milliseconds. 밀리초 단위 디바운스 간격.
 * @returns Debounced lorebook saver controller. 디바운스 로어북 저장기 컨트롤러.
 */
export function createDebouncedLoreSaver<TTarget, TPayload>(
  delayMs = 400,
): DebouncedLoreSaver<TTarget, TPayload> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: PendingLoreSave<TTarget, TPayload> | null = null;
  let lastPersistedJson: string | null = null;

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const flush = (): void => {
    clearTimer();
    if (!pending) return;
    const current = pending;
    pending = null;
    lastPersistedJson = current.json;
    void current.save(current.target, current.payload);
  };

  const schedule = (
    target: TTarget,
    payload: TPayload,
    json: string,
    save: (target: TTarget, payload: TPayload) => Promise<void>,
  ): void => {
    clearTimer();
    pending = { target, payload, json, save };
    timer = setTimeout(flush, delayMs);
  };

  const cancel = (): void => {
    clearTimer();
    pending = null;
  };

  return {
    schedule,
    flush,
    cancel,
    hasPending: () => pending !== null,
    isEcho: (json: string) =>
      lastPersistedJson !== null && json === lastPersistedJson,
    resetEcho: (json: string | null) => {
      lastPersistedJson = json;
    },
  };
}

/**
 * Returns whether an incoming query snapshot should be skipped to avoid clobbering local edits or collapsing open items.
 * 로컬 편집을 덮어쓰거나 열린 항목이 접히는 것을 막기 위해 들어온 쿼리 스냅샷을 건너뛸지 반환함.
 *
 * @param check - Hydration comparison inputs. 하이드레이션 비교 입력값.
 * @returns True when local state should be preserved. 로컬 상태를 유지해야 하면 true.
 */
export function shouldSkipLoreHydration(check: LoreHydrationCheck): boolean {
  return (
    check.hasPendingSave ||
    check.incomingJson === check.currentJson ||
    check.isSaveEcho
  );
}
