import type { CharacterUpdate } from "@risuai/protocol/domain/character.ts";
import type { ExactChatUpdate } from "@risuai/protocol/domain/chat.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { assetManagerModalStore } from "src/ts/core/stores.svelte";
import { activeSelection } from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";

/**
 * Updates fields on the active character through SQL storage.
 * SQL 저장소를 통해 활성 캐릭터의 필드를 갱신합니다.
 *
 * @param patch - Character fields to update. 갱신할 캐릭터 필드입니다.
 * @param storage - Optional storage instance. 선택적 저장소 인스턴스입니다.
 */
export async function updateActiveCharacter(
  patch: CharacterUpdate,
  storage?: ISqlStorage,
): Promise<void> {
  const chaId = activeSelection.chaId;
  if (!chaId) return;
  const sql = storage ?? (await getSqlStorage());
  await sql.character.update(chaId, patch);
}

/**
 * Updates fields on the active chat through SQL storage.
 * SQL 저장소를 통해 활성 채팅의 필드를 갱신합니다.
 *
 * @param patch - Chat fields to update. 갱신할 채팅 필드입니다.
 * @param storage - Optional storage instance. 선택적 저장소 인스턴스입니다.
 */
export async function updateActiveChat<T extends ExactChatUpdate<T>>(
  patch: T,
  storage?: ISqlStorage,
): Promise<void> {
  const chatId = activeSelection.chatId;
  if (!chatId) return;
  const sql = storage ?? (await getSqlStorage());
  await sql.chat.update(chatId, patch);
}

/**
 * Closes the asset manager modal and resets its selected asset index.
 * 자산 관리자 모달을 닫고 선택된 자산 인덱스를 초기화합니다.
 */
export function closeAssetManagerModal(): void {
  assetManagerModalStore.open = false;
  assetManagerModalStore.selectedAssetIndex = -1;
}
