import type { RealtimeDatabaseChangeEvent } from "../../../../shared/protocol/src/realtimeEvents.ts";
import { normalizeClientId } from "../http/clientId.ts";

export interface StorageMutationObserverOptions {
  broadcast: (event: RealtimeDatabaseChangeEvent) => void;
  onMirrorMutation?: () => void;
}

export interface StorageMutationObserver {
  onMutation: (
    event: RealtimeDatabaseChangeEvent,
    revision: number | null,
    sourceClientId: string | null,
  ) => void;
}

/** Broadcasts domain changes with the originating client and revision. 변경을 요청한 클라이언트와 리비전을 포함해 도메인 변경을 전파한다. */
export function createStorageMutationObserver(
  options: StorageMutationObserverOptions,
): StorageMutationObserver {
  return {
    onMutation: (event, revision, sourceClientId) => {
      options.broadcast({
        ...event,
        ...(revision === null ? {} : { revision }),
        sourceClientId: normalizeClientId(sourceClientId),
      });
      options.onMirrorMutation?.();
    },
  };
}
