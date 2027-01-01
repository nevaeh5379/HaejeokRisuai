import {
  CommonAuthorNoteStorage,
  type AuthorNoteTables,
} from "../../common/domains/authorNote.ts";
import type { WriteTables } from "../../common/writes/records.ts";
import { randomUuid } from "../kysely/binaryEncoding.ts";
import type { SqliteDatabase } from "../kysely/type.ts";
import {
  namespaceLogger,
  writeBatch,
  type PostgresDomainContext,
} from "./shared.ts";

const authorNoteLog = namespaceLogger("authorNote");

/**
 * SQLite `ISqlStorage["authorNote"]` implementation.
 * SQLite `ISqlStorage["authorNote"]` 구현체다.
 */
export class AuthorNoteStorage extends CommonAuthorNoteStorage<SqliteDatabase> {
  constructor(ctx: PostgresDomainContext) {
    super({
      db: ctx.db,
      log: authorNoteLog,
      newId: randomUuid,
      pickTables: (db) => db.$pickTables<keyof AuthorNoteTables>(),
      pickTrxTables: (trx) => trx.$pickTables<keyof AuthorNoteTables>(),
      pickWriteTables: (trx) => trx.$pickTables<keyof WriteTables>(),
      writeBatch: (action, run) => writeBatch(ctx, action, run),
    });
  }
}
