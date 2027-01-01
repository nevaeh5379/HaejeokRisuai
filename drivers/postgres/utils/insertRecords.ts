import { sql } from "kysely";
import {
  createRecordInserters,
  type ChatInsertInput,
  type RecordInsertDbTables,
} from "../../common/writes/insertRecords.ts";
import { insertBatched } from "../domains/shared.ts";
import { encodeJsonValue } from "../jsonCodec.ts";
import type { PostgresDatabase } from "../type.ts";

export type { ChatInsertInput };

const BULK_INSERT_BATCH_ROWS = Math.max(
  1,
  Number.parseInt(process.env.HAEJEOK_SQL_BATCH_ROWS || "1000", 10) || 1000,
);
const MAX_SQL_QUERY_PARAMS = 60_000;

const postgresRecordInserters = createRecordInserters<PostgresDatabase>({
  pickTrxTables: (trx) => trx.$pickTables<keyof RecordInsertDbTables>(),
  batchSizeForColumns: (columns) =>
    Math.min(BULK_INSERT_BATCH_ROWS, Math.floor(MAX_SQL_QUERY_PARAMS / columns)),
  insertCharacterCore: async (trx, core) => {
    await trx
      .insertInto("character.characters")
      .values({ ...core, updated_at: sql`now()` })
      .execute();
  },
  insertCharacterScripts: async (trx, scripts) => {
    if (scripts.length === 0) return;
    await insertBatched(
      trx,
      "character.scripts",
      scripts.map((r) => ({
        ...r,
        trigger_payload:
          r.trigger_payload === null
            ? null
            : sql<
                PostgresDatabase["character.scripts"]["trigger_payload"]
              >`${JSON.stringify(encodeJsonValue(r.trigger_payload))}::jsonb`,
      })),
    );
  },
  insertChatCore: async (trx, core) => {
    await trx
      .insertInto("chat.chats")
      .values({ ...core, updated_at: sql`now()` })
      .execute();
  },
});

export const { insertCharacterInTrx, insertChatInTrx } = postgresRecordInserters;
