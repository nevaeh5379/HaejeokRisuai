import {
  CommonAuthorNoteStorage,
  type AuthorNoteTables,
} from "../../common/domains/authorNote.ts";
import type { WriteTables } from "../../common/writes/records.ts";
import type { PostgresDatabase } from "../type.ts";
import {
  namespaceLogger,
  writeBatch,
  type PostgresDomainContext,
} from "./shared.ts";

const authorNoteLog = namespaceLogger("authorNote");

/**
 * PostgreSQL `ISqlStorage["authorNote"]` implementation.
 * PostgreSQL `ISqlStorage["authorNote"]` 구현체다.
 */
export class AuthorNoteStorage extends CommonAuthorNoteStorage<PostgresDatabase> {
  constructor(ctx: PostgresDomainContext) {
    super({
      db: ctx.db,
      log: authorNoteLog,
      newId: () => crypto.randomUUID(),
      pickTables: (db) => db.$pickTables<keyof AuthorNoteTables>(),
      pickTrxTables: (trx) => trx.$pickTables<keyof AuthorNoteTables>(),
      pickWriteTables: (trx) => trx.$pickTables<keyof WriteTables>(),
      writeBatch: (action, run) => writeBatch(ctx, action, run),
    });
  }
}
