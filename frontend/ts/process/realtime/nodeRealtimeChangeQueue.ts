import { toBoundaryError } from "@risuai/protocol/boundaries/error.ts";
import type { RealtimeDatabaseChangeEvent } from "../../../../shared/protocol/src/realtimeEvents.ts";

/**
 * Canonical wire shape of a database-change realtime event, shared with the
 * server through the protocol package.
 * 서버와 프로토콜 패키지를 통해 공유하는 database-change 실시간 이벤트의
 * 표준 와이어 형태.
 */
export type DatabaseChangeEvent = RealtimeDatabaseChangeEvent;

/**
 * Mutable working copy of the canonical wire type: the wire payload is
 * readonly, but the queue assembles merged events field by field.
 * 표준 와이어 타입의 가변 작업 사본. 와이어 페이로드는 불변이지만,
 * 큐는 병합된 이벤트를 필드 단위로 조립함.
 */
type MutableDatabaseChangeEvent = {
  -readonly [K in keyof DatabaseChangeEvent]: DatabaseChangeEvent[K];
};

/**
 * Adds non-empty strings from a source array into a set.
 * 원본 배열의 비어 있지 않은 문자열을 집합에 추가함.
 *
 * @param target - Destination set. 대상 집합.
 * @param values - Optional source values. 선택적 원본 값.
 */
function addNonEmptyStrings(
  target: Set<string>,
  values: readonly string[] | undefined,
): void {
  if (!values) return;
  for (const item of values) {
    if (item) target.add(item);
  }
}

function mergeStringArrays(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
): string[] | undefined {
  if (!left?.length && !right?.length) return undefined;
  const set = new Set<string>();
  addNonEmptyStrings(set, left);
  addNonEmptyStrings(set, right);
  return Array.from(set);
}

/**
 * Returns the merged value of an optional boolean field.
 * 선택적 불리언 필드의 병합 값을 반환함.
 *
 * @param current - Existing field value. 기존 필드 값.
 * @param incoming - Incoming field value. 새 필드 값.
 * @returns Merged boolean value, or undefined when both are absent. 병합된 불리언 값, 둘 다 없으면 undefined.
 */
function mergeBooleanField(
  current: boolean | undefined,
  incoming: boolean | undefined,
): boolean | undefined {
  if (current === undefined && incoming === undefined) return undefined;
  return Boolean(current || incoming);
}

/**
 * Merges all array-valued fields of database change events.
 * 데이터베이스 변경 이벤트의 모든 배열 필드를 병합함.
 *
 * @param merged - Mutable target event. 가변 대상 이벤트.
 * @param current - Existing pending event. 기존 대기 이벤트.
 * @param incoming - Incoming event. 새 이벤트.
 */
function mergeArrayFields(
  merged: MutableDatabaseChangeEvent,
  current: DatabaseChangeEvent | null,
  incoming: DatabaseChangeEvent,
): void {
  const existing: DatabaseChangeEvent = current ?? {};
  const chatIds = mergeStringArrays(existing.chatIds, incoming.chatIds);
  if (chatIds) merged.chatIds = chatIds;
  const characterIds = mergeStringArrays(
    existing.characterIds,
    incoming.characterIds,
  );
  if (characterIds) merged.characterIds = characterIds;
  const rootUpsertKeys = mergeStringArrays(
    existing.rootUpsertKeys,
    incoming.rootUpsertKeys,
  );
  if (rootUpsertKeys) merged.rootUpsertKeys = rootUpsertKeys;
  const rootDeleteKeys = mergeStringArrays(
    existing.rootDeleteKeys,
    incoming.rootDeleteKeys,
  );
  if (rootDeleteKeys) merged.rootDeleteKeys = rootDeleteKeys;
  const pluginStorageUpsertKeys = mergeStringArrays(
    existing.pluginStorageUpsertKeys,
    incoming.pluginStorageUpsertKeys,
  );
  if (pluginStorageUpsertKeys) {
    merged.pluginStorageUpsertKeys = pluginStorageUpsertKeys;
  }
  const pluginStorageDeleteKeys = mergeStringArrays(
    existing.pluginStorageDeleteKeys,
    incoming.pluginStorageDeleteKeys,
  );
  if (pluginStorageDeleteKeys) {
    merged.pluginStorageDeleteKeys = pluginStorageDeleteKeys;
  }
}

/**
 * Merges all boolean-valued fields of database change events.
 * 데이터베이스 변경 이벤트의 모든 불리언 필드를 병합함.
 *
 * @param merged - Mutable target event. 가변 대상 이벤트.
 * @param current - Existing pending event. 기존 대기 이벤트.
 * @param incoming - Incoming event. 새 이벤트.
 */
function mergeBooleanFields(
  merged: MutableDatabaseChangeEvent,
  current: DatabaseChangeEvent | null,
  incoming: DatabaseChangeEvent,
): void {
  const existing: DatabaseChangeEvent = current ?? {};
  const replaceAll = mergeBooleanField(existing.replaceAll, incoming.replaceAll);
  if (replaceAll !== undefined) merged.replaceAll = replaceAll;
  const charactersChanged = mergeBooleanField(
    existing.charactersChanged,
    incoming.charactersChanged,
  );
  if (charactersChanged !== undefined) {
    merged.charactersChanged = charactersChanged;
  }
  const chatsChanged = mergeBooleanField(
    existing.chatsChanged,
    incoming.chatsChanged,
  );
  if (chatsChanged !== undefined) {
    merged.chatsChanged = chatsChanged;
  }
  const rootChanged = mergeBooleanField(
    existing.rootChanged,
    incoming.rootChanged,
  );
  if (rootChanged !== undefined) merged.rootChanged = rootChanged;
  const pluginStorageCleared = mergeBooleanField(
    existing.pluginStorageCleared,
    incoming.pluginStorageCleared,
  );
  if (pluginStorageCleared !== undefined) {
    merged.pluginStorageCleared = pluginStorageCleared;
  }
  const pluginsChanged = mergeBooleanField(
    existing.pluginsChanged,
    incoming.pluginsChanged,
  );
  if (pluginsChanged !== undefined) merged.pluginsChanged = pluginsChanged;
  const presetsChanged = mergeBooleanField(
    existing.presetsChanged,
    incoming.presetsChanged,
  );
  if (presetsChanged !== undefined) merged.presetsChanged = presetsChanged;
  const modulesChanged = mergeBooleanField(
    existing.modulesChanged,
    incoming.modulesChanged,
  );
  if (modulesChanged !== undefined) merged.modulesChanged = modulesChanged;
}

/**
 * Combines a burst of database notifications without retaining commit
 * payloads. The newest scalar authority wins while affected IDs/keys form a
 * set, keeping realtime memory proportional to the touched records only.
 * 커밋 페이로드를 유지하지 않고 연속된 데이터베이스 알림을 병합함. 최신
 * 스칼라 권한을 우선하고 영향받은 ID/키는 집합으로 유지해 실시간 메모리를
 * 변경된 레코드 수에 비례하도록 제한함.
 */
export function mergeDatabaseChanges(
  current: DatabaseChangeEvent | null,
  incoming: DatabaseChangeEvent,
): DatabaseChangeEvent {
  const merged: MutableDatabaseChangeEvent = current ? { ...current } : {};
  mergeArrayFields(merged, current, incoming);
  mergeBooleanFields(merged, current, incoming);

  if (Number.isSafeInteger(incoming.revision)) {
    const incomingRevision = incoming.revision ?? 0;
    merged.revision = Math.max(merged.revision ?? 0, incomingRevision);
  }

  if (incoming.action === "plugin-toggle") merged.pluginsChanged = true;
  return merged;
}

/**
 * Serial, coalescing queue for SSE database changes.
 * SSE 데이터베이스 변경을 직렬로 병합 처리하는 큐.
 */
export class NodeRealtimeChangeQueue {
  private pending: DatabaseChangeEvent | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private draining: Promise<void> | null = null;
  private closed = false;

  constructor(
    private readonly apply: (change: DatabaseChangeEvent) => Promise<void>,
    private readonly onError: (error: Error) => void,
    private readonly coalesceMs = 40,
    private readonly retryMs = 1_000,
  ) {}

  enqueue(change: DatabaseChangeEvent): void {
    if (this.closed) return;
    this.pending = mergeDatabaseChanges(this.pending, change);
    if (this.timer || this.draining) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.drain();
    }, this.coalesceMs);
  }

  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    await this.drain();
  }

  close(): void {
    this.closed = true;
    this.pending = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /**
   * Reads the current pending change without control-flow narrowing.
   * 제어 흐름 좁히기 없이 현재 대기 중인 변경을 읽음.
   *
   * @returns Current pending change, if any. 현재 대기 중인 변경(있는 경우).
   */
  private currentPending(): DatabaseChangeEvent | null {
    return this.pending;
  }

  private async drain(): Promise<void> {
    if (this.draining) {
      await this.draining;
      if (this.pending && !this.closed) await this.drain();
      return;
    }
    this.draining = (async () => {
      while (this.pending && !this.closed) {
        const change = this.pending;
        this.pending = null;
        try {
          await this.apply(change);
        } catch (error) {
          this.pending = mergeDatabaseChanges(
            change,
            this.currentPending() ?? {},
          );
          this.onError(toBoundaryError(error));
          break;
        }
      }
    })().finally(() => {
      this.draining = null;
      if (this.pending && !this.closed && !this.timer) {
        this.timer = setTimeout(() => {
          this.timer = null;
          void this.drain();
        }, this.retryMs);
      }
    });
    await this.draining;
  }
}
