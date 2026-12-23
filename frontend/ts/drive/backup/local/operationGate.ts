export type LocalBackupOperationKind = "save" | "partial-save" | "restore";
export type LocalBackupActiveKind = LocalBackupOperationKind | "other-context";

const LOCAL_BACKUP_LOCK_NAME = "risuai.local-backup-operation.v1";

/**
 * A class for ensuring that only one tab or window runs a local backup
 * operation at a time by using the browser's Web Locks API.
 * 브라우저 Web Locks API를 사용해 한 번에 하나의 탭·창에서만 로컬 백업 작업이 실행되도록 보장하기 위한 클래스.
 */
class CrossContextLockManager {
  private readonly locks: LockManager;

  /**
   * A lock manager backed by the browser's Web Locks API.
   * 브라우저 Web Locks API를 기반으로 하는 잠금 관리자.
   *
   * @throws Error when the Web Locks API is unavailable. Web Locks API를 사용할 수 없을 때 오류.
   */
  constructor() {
    const locks = globalThis.navigator.locks;
    if (typeof locks !== "object" || typeof locks.request !== "function") {
      throw new Error("Web Locks API is not available in this environment");
    }
    this.locks = locks;
  }

  /**
   * Tries to take the named lock without waiting so it can't run alongside
   * another tab or window. The callback always runs with the lock when
   * acquired, or `null` when another tab or window already holds it.
   * 다른 탭이나 창과 겹치지 않도록 지정된 이름의 잠금을 대기 없이 잡아보는 메서드.
   * 콜백은 항상 실행되고, 잠금을 잡으면 lock을, 다른 탭이나 창이 이미 잡고 있으면 `null`을 받는다.
   *
   * @param name - Name of the lock. 잠금 이름.
   * @param options - Prevents another tab or window from running at the same time. 다른 탭·창과 동시에 실행되지 않게 막는 옵션.
   * @param callback - Receives the lock or `null` if it's already held. 잠금 또는 이미 잡혀 있으면 `null`을 받는 콜백.
   * @returns What the callback returns. 콜백이 반환한 값.
   */
  request<T>(
    name: string,
    options: { mode: "exclusive"; ifAvailable: true },
    callback: (lock: object | null) => Promise<T> | T,
  ): Promise<T> {
    return this.locks.request(name, options, callback);
  }
}

export class LocalBackupOperationBusyError extends Error {
  constructor(
    readonly activeKind: LocalBackupActiveKind,
    readonly requestedKind: LocalBackupOperationKind,
  ) {
    const activeLabel =
      activeKind === "other-context"
        ? "operation in another window"
        : activeKind;
    super(
      `A local backup ${activeLabel} is already in progress. Wait for it to finish before starting ${requestedKind}.`,
    );
    this.name = "LocalBackupOperationBusyError";
  }
}
type ActiveOperation = {
  kind: LocalBackupOperationKind;
  startedAt: number;
};

let activeOperation: ActiveOperation | null = null;

async function runInProcess<T>(
  kind: LocalBackupOperationKind,
  operation: () => Promise<T>,
): Promise<T> {
  if (activeOperation) {
    throw new LocalBackupOperationBusyError(activeOperation.kind, kind);
  }

  activeOperation = { kind, startedAt: Date.now() };
  try {
    return await operation();
  } finally {
    activeOperation = null;
  }
}

export async function runExclusiveLocalBackupOperation<T>(
  kind: LocalBackupOperationKind,
  operation: () => Promise<T>,
): Promise<T> {
  if (activeOperation) {
    throw new LocalBackupOperationBusyError(activeOperation.kind, kind);
  }

  let lockManager: CrossContextLockManager;
  try {
    lockManager = new CrossContextLockManager();
  } catch {
    return await runInProcess(kind, operation);
  }

  return await lockManager.request(
    LOCAL_BACKUP_LOCK_NAME,
    { mode: "exclusive", ifAvailable: true },
    async (lock) => {
      if (!lock) throw new LocalBackupOperationBusyError("other-context", kind);

      return await runInProcess(kind, operation);
    },
  );
}

export { LOCAL_BACKUP_LOCK_NAME };
