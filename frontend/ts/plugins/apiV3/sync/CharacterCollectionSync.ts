import {
  batchStorageNotifications,
  type StorageDomain,
} from "src/ts/storage/sql/storageEvents.svelte";
import {
  invalidateLegacySnapshotCache,
  loadAllCharacterSnapshots,
  saveCharacterSnapshot,
} from "../../legacyStorageBridge";
import {
  fromLegacyCharacter,
  type LegacyCharacter,
} from "../../legacyObjects";
import { deepEqual, type ILegacyCollectionSync } from "./LegacyCollectionSync";

/**
 * Legacy Plugin V3 collection synchronizer for characters.
 * Delegates full reads to the shared `exportSnapshot()` cache in
 * `legacyStorageBridge` and skips unchanged characters during `syncAll`
 * inside a single notification batch.
 *
 * 캐릭터를 위한 플러그인 V3 레거시 컬렉션 동기화기입니다. 전체 조회는
 * `legacyStorageBridge`의 공유 `exportSnapshot()` 캐시에 위임하고,
 * `syncAll` 시 단일 알림 배치 안에서 실제로 변경된 캐릭터만 저장합니다.
 */
export class CharacterCollectionSync
  implements ILegacyCollectionSync<LegacyCharacter>
{
  readonly domain: StorageDomain = "character";

  invalidate(): void {
    invalidateLegacySnapshotCache();
  }

  async loadAll(): Promise<LegacyCharacter[]> {
    return await loadAllCharacterSnapshots();
  }

  async syncAll(incoming: readonly LegacyCharacter[]): Promise<void> {
    await batchStorageNotifications(async () => {
      const existing = await loadAllCharacterSnapshots();
      const byId = new Map(existing.map((c) => [c.chaId, c]));
      for (const value of incoming) {
        if (!value?.chaId) continue;
        const current = byId.get(value.chaId);
        if (current && deepEqual(current, value)) {
          continue;
        }
        const merged = fromLegacyCharacter(value, current);
        await saveCharacterSnapshot(value.chaId, merged);
      }
    });
  }
}
