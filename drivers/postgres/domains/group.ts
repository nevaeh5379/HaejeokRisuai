import { sql } from "kysely";
import {
  CommonGroupStorage,
  type GroupDomainTables,
} from "../../common/domains/group.ts";
import type { WriteTables } from "../../common/writes/records.ts";
import { Relation } from "../patch/character/relation.ts";
import { CHARACTER_RELATIONS } from "../relationalCodec.ts";
import type { PostgresDatabase } from "../type.ts";
import { insertCharacterInTrx } from "../utils/insertRecords.ts";
import { beginRevision } from "../utils/revision.ts";
import {
  insertBatched,
  namespaceLogger,
  writeBatch,
  type PostgresDomainContext,
} from "./shared.ts";

const groupLog = namespaceLogger("group");

/**
 * PostgreSQL `ISqlStorage["group"]` implementation.
 * PostgreSQL `ISqlStorage["group"]` 구현체다.
 */
export class GroupStorage extends CommonGroupStorage<PostgresDatabase> {
  constructor(ctx: PostgresDomainContext) {
    super({
      db: ctx.db,
      log: groupLog,
      newId: () => crypto.randomUUID(),
      setCurrentRevision: ctx.setCurrentRevision,
      pickTables: (db) => db.$pickTables<keyof GroupDomainTables>(),
      pickTrxTables: (trx) => trx.$pickTables<keyof GroupDomainTables>(),
      pickWriteTables: (trx) => trx.$pickTables<keyof WriteTables>(),
      writeBatch: (action, run) => writeBatch(ctx, action, run),
      beginRevision,
      insertCharacterInTrx,
      updateCharacterColumns: async (trx, id, columnPatch) => {
        await trx
          .updateTable("character.characters")
          .set({ ...columnPatch, updated_at: sql`now()` })
          .where("id", "=", id)
          .execute();
      },
      insertRelationRows: async (trx, id, relationKeys, relationPatch) => {
        const encoded = Relation.fromPatch(id, relationPatch);
        for (const key of relationKeys) {
          const rows = encoded[key];
          if (rows?.length) {
            await insertBatched(trx, CHARACTER_RELATIONS[key].table, rows);
          }
        }
      },
      insertGroupMembers: (trx, rows) =>
        insertBatched(trx, "character.group_members", rows),
      attributeDistinctOperator: "is distinct from",
    });
  }
}
