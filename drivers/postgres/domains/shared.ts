import { getLogger } from "@logtape/logtape";
import type { Insertable, Kysely, Transaction } from "kysely";
import type { ISqlStorage } from "../../../shared/storage/src/sqlStorage.ts";
import type { PostgresDatabase } from "../type.ts";

/**
 * Helper type allowing domain classes to `implements` a single `ISqlStorage` slice.
 * 도메인 클래스가 `ISqlStorage`의 개별 슬라이스를 직접 `implements`할 수 있게 하는 헬퍼 타입입니다.
 */
export type ISqlStorageDomain<K extends keyof ISqlStorage> = ISqlStorage[K];

/**
 * Shared runtime dependencies passed to every PostgreSQL domain factory.
 * 모든 PostgreSQL 도메인 팩토리에 전달되는 공통 런타임 의존성입니다.
 */
export interface PostgresDomainContext {
  readonly db: Kysely<PostgresDatabase>;
  readonly setCurrentRevision: (revision: number) => void;
}

/**
 * Creates the logger of one storage namespace under the PostgreSQL driver category.
 * PostgreSQL 드라이버 카테고리 아래 저장소 네임스페이스 하나의 로거를 만듭니다.
 *
 * @param namespace - Namespace name appended to the driver category. 드라이버 카테고리에 덧붙일 네임스페이스 이름입니다.
 * @returns The namespace logger. 네임스페이스 로거입니다.
 */
export function namespaceLogger(namespace: string) {
  return getLogger(["haejeok", "storage", "postgres", namespace]);
}

const BULK_INSERT_BATCH_ROWS = Math.max(
  1,
  Number.parseInt(process.env.RISUAI_SQL_BATCH_ROWS || "1000", 10) || 1000,
);

// PostgreSQL limits one query to 65,535 bind parameters.
const MAX_SQL_QUERY_PARAMS = 60_000;

/**
 * Inserts rows in bounded batches; wide rows shrink the batch to stay within
 * the PostgreSQL query parameter limit.
 * 행을 제한된 배치 단위로 삽입하며, 컬럼이 많은 행은 PostgreSQL 쿼리 파라미터
 * 한도를 넘지 않도록 배치 크기를 줄입니다.
 *
 * @param trx - Active database transaction. 활성 데이터베이스 트랜잭션입니다.
 * @param table - Target table name. 대상 테이블 이름입니다.
 * @param rows - Rows to insert. 삽입할 행 목록입니다.
 */
export async function insertBatched<TB extends keyof PostgresDatabase & string>(
  trx: Transaction<PostgresDatabase>,
  table: TB,
  rows: readonly Insertable<PostgresDatabase[TB]>[],
): Promise<void> {
  const columns = Math.max(1, Object.keys(rows[0] ?? {}).length);
  const batchRows = Math.max(
    1,
    Math.min(
      BULK_INSERT_BATCH_ROWS,
      Math.floor(MAX_SQL_QUERY_PARAMS / columns),
    ),
  );

  for (let start = 0; start < rows.length; start += batchRows) {
    await trx
      .insertInto(table)
      .values(rows.slice(start, start + batchRows))
      .execute();
  }
}
