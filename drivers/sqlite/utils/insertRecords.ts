import {
  createRecordInserters,
  type ChatInsertInput,
  type RecordInsertDbTables,
} from "../../common/writes/insertRecords.ts";
import { insertBatched } from "../domains/shared.ts";
import { safeInsertBatchRows } from "../kysely/schemaMetadata.ts";
import type { PostgresDatabase } from "../kysely/type.ts";

export type { ChatInsertInput };

const sqliteRecordInserters = createRecordInserters<PostgresDatabase>({
  pickTrxTables: (trx) => trx.$pickTables<keyof RecordInsertDbTables>(),
  batchSizeForColumns: (columns) => safeInsertBatchRows("sqlite", columns),
  insertCharacterCore: async (trx, core) => {
    await trx.insertInto("character.characters").values(core).execute();
  },
  insertCharacterScripts: async (trx, scripts) => {
    await insertBatched(trx, "character.scripts", scripts);
  },
  insertChatCore: async (trx, core) => {
    await trx.insertInto("chat.chats").values(core).execute();
  },
});

export const { insertCharacterInTrx, insertChatInTrx } = sqliteRecordInserters;
