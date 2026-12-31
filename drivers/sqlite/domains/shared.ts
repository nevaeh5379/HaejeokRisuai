import { beginRevision, lockStorageRevision } from "../utils/revision.ts";
import { getLogger } from "@logtape/logtape";
import type { Insertable, Kysely, Transaction } from "kysely";
import type { ISqlStorage } from "../../../shared/storage/src/sqlStorage.ts";
import { safeInsertBatchRows } from "../kysely/schemaMetadata.ts";
import type { SqliteWriteBatchController } from "../kysely/sqlHelpers.ts";
import type { SqliteDatabase } from "../kysely/type.ts";

/**
 * Helper type allowing domain classes to `implements` a single `ISqlStorage` slice.
 * 도메인 클래스가 `ISqlStorage`의 개별 슬라이스를 `implements`할 수 있게 하는 헬퍼 타입.
 */
export type ISqlStorageDomain<K extends keyof ISqlStorage> = ISqlStorage[K];

/**
 * Shared runtime dependencies passed to every SQLite Kysely domain factory.
 * 모든 SQLite Kysely 도메인 팩토리에 전달되는 공통 런타임 의존성.
 */
export interface SqliteDomainContext {
  readonly db: Kysely<SqliteDatabase>;
  readonly batchController: SqliteWriteBatchController;
  readonly setCurrentRevision: (revision: number) => void;
}

/** Alias kept for ported domain constructors inside `drivers/sqlite/`. */
export type PostgresDomainContext = SqliteDomainContext;

/**
 * Creates a logger for one storage namespace under the SQLite driver category.
 * SQLite 드라이버 카테고리 아래 저장소 네임스페이스 로거를 만든다.
 *
 * @param namespace - Namespace name appended to the driver category. 드라이버 카테고리에 덧붙일 네임스페이스 이름.
 * @returns The namespace logger. 네임스페이스 로거.
 */
export function namespaceLogger(namespace: string) {
  return getLogger(["haejeok", "storage", "sqlite", namespace]);
}

/**
 * Inserts rows in bounded batches honoring SQLite's 999 bind-variable limit.
 * SQLite의 999 바인드 변수 한도를 지키는 제한된 배치 단위로 행을 삽입한다.
 *
 * @param trx - Active database transaction. 활성 데이터베이스 트랜잭션.
 * @param table - Target table name. 대상 테이블 이름.
 * @param rows - Rows to insert. 삽입할 행 목록.
 */
export async function insertBatched<TB extends keyof SqliteDatabase & string>(
  trx: Transaction<SqliteDatabase>,
  table: TB,
  rows: readonly Insertable<SqliteDatabase[TB]>[],
): Promise<void> {
  if (rows.length === 0) return;
  const columns = Math.max(1, Object.keys(rows[0] ?? {}).length);
  const batchRows = safeInsertBatchRows("sqlite", columns);

  for (let start = 0; start < rows.length; start += batchRows) {
    await trx
      .insertInto(table)
      .values(rows.slice(start, start + batchRows))
      .execute();
  }
}

/** Publishes the revision only after the whole batch succeeds. 전체 배치가 성공한 뒤에만 리비전을 공개한다. */
export async function writeBatch(
  ctx: PostgresDomainContext,
  action: string,
  write: (trx: Transaction<SqliteDatabase>) => Promise<void>,
): Promise<void> {
  const revision = await ctx.db.transaction().execute(async (trx) => {
    await lockStorageRevision(trx);
    const next = await beginRevision(trx, action);
    await ctx.batchController.withBatchedWrites(() => write(trx));
    return next;
  });
  ctx.setCurrentRevision(revision);
}
