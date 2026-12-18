import type { CharacterUpdate } from "@risuai/protocol/domain/character.ts";
import type { ExactChatUpdate } from "@risuai/protocol/domain/chat.ts";
import type { Message } from "@risuai/protocol/domain/database.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import type { SqlCommitResult } from "@risuai/protocol/src/sqlCommit.ts";
import { activeSelection } from "./activeSelection.svelte";
import { getSqlStorage } from "./sqlStorageFactory";

/**
 * Updates fields on the currently selected character directly in SQL storage.
 * 현재 선택된 캐릭터의 필드를 SQL 저장소에서 직접 업데이트합니다.
 *
 * @param patch - Partial character fields to write. 저장할 부분 캐릭터 필드입니다.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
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
 * Updates fields on the currently selected chat directly in SQL storage.
 * 현재 선택된 채팅의 필드를 SQL 저장소에서 직접 업데이트합니다.
 *
 * @param patch - Exact partial chat fields to write. 저장할 부분 채팅 필드입니다.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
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
 * Saves a message on the currently selected chat directly in SQL storage.
 * 현재 선택된 채팅의 메시지를 SQL 저장소에 직접 저장합니다.
 *
 * @param message - Message payload to persist. 저장할 메시지 데이터입니다.
 * @param position - Zero-based message position in the active branch. 활성 브랜치 내 0-기반 메시지 위치입니다.
 * @param storage - Optional SQL storage instance. 선택적 SQL 저장소 인스턴스입니다.
 * @returns Commit result, or `null` if no chat is selected. 커밋 결과이며 선택된 채팅이 없으면 `null`입니다.
 */
export async function saveActiveMessage(
  message: Message,
  position: number,
  storage?: ISqlStorage,
): Promise<SqlCommitResult | null> {
  const chatId = activeSelection.chatId;
  if (!chatId) return null;
  const sql = storage ?? (await getSqlStorage());
  return sql.message.save(chatId, { ...message, position });
}
