import { sql, type Transaction, type Updateable } from "kysely";
import type { ChatsTable } from "../../../shared/protocol/tables/chat.ts";
import {
  createChatProjection,
  planChatRead,
  type ChatReadPlan,
  type ChatRebuildRelations,
} from "../../common/utils/chatProjection.ts";
import { decodeJsonColumnWithSchema } from "../boundaries/sqlCells.ts";
import { sqliteNow } from "../kysely/sqlHelpers.ts";
import type { SqliteDatabase } from "../kysely/type.ts";

export { planChatRead, type ChatReadPlan, type ChatRebuildRelations };

const { rebuild, rebuildChatSnapshot } = createChatProjection((raw, schema) =>
  decodeJsonColumnWithSchema(raw, schema),
);

export { rebuild, rebuildChatSnapshot };

/**
 * Checks whether a chat row exists inside the given transaction.
 * 주어진 트랜잭션에서 채팅 행의 존재 여부를 확인한다.
 */
export async function exists(
  id: string,
  trx: Transaction<SqliteDatabase>,
): Promise<boolean> {
  const row = await trx
    .selectFrom("chat.chats")
    .select("id")
    .where("id", "=", id)
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * Updates the chat row's column values and refreshes `updated_at`.
 * 채팅 행의 컬럼 값을 수정하고 `updated_at`을 갱신한다.
 */
export async function updateColumns(
  id: string,
  columns: Updateable<ChatsTable>,
  trx: Transaction<SqliteDatabase>,
): Promise<void> {
  await trx
    .updateTable("chat.chats")
    .set({ ...columns, updated_at: sqliteNow() })
    .where("id", "=", id)
    .execute();
}

export const position = {
  /**
   * Returns the max chat position for a character, or `-1` if none exist.
   * 캐릭터의 최대 채팅 위치를 반환한다. 채팅이 없으면 `-1`을 반환한다.
   */
  max: async (
    id: string,
    trx: Transaction<SqliteDatabase>,
  ): Promise<number> => {
    const row = await trx
      .selectFrom("chat.chats")
      .select(() =>
        sql<number>`COALESCE(MAX(position), -1)`.as("maxPosition"),
      )
      .where("chat.chats.character_id", "=", id)
      .executeTakeFirstOrThrow();
    return row.maxPosition;
  },
};
