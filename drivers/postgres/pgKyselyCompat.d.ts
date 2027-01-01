/**
 * Type-compatibility shim for the ambient `pg` declarations.
 * Adds the query overloads expected by Kysely's `PostgresPoolClient` without changing runtime behavior.
 * 앰비언트 `pg` 선언을 위한 타입 호환 셸이다. 런타임 동작은 변경하지 않고 Kysely `PostgresPoolClient`가 기대하는 쿼리 오버로드를 추가한다.
 */
import type { PostgresCursor, PostgresQueryResult } from "kysely";

declare module "pg" {
  interface PoolClient {
    query<R>(
      sql: string,
      parameters: ReadonlyArray<PgBindValue>,
    ): Promise<PostgresQueryResult<R>>;
    query<R>(cursor: PostgresCursor<R>): PostgresCursor<R>;
  }
}