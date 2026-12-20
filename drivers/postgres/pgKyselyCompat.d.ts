/**
 * Type-compatibility shim for the ambient `pg` declarations.
 *
 * `drivers/common/vendorModules.d.ts` declares a loose `PoolClient`, while
 * kysely's `PostgresPool` expects a `PostgresPoolClient`. These two added
 * overloads let `storage.ts` hand the pg pool to `KyselyPostgresDialect`
 * without type assertions. Runtime behavior is unchanged: kysely only ever
 * invokes the string-SQL overload, which the original declaration keeps.
 *
 * 앰비언트 `pg` 선언을 위한 타입 호환 셸임. 실행 동작은 변경하지 않는다.
 */
import type { PostgresCursor, PostgresQueryResult } from "kysely";

declare module "pg" {
  interface PoolClient {
    query<R>(
      sql: string,
      parameters: ReadonlyArray<unknown>,
    ): Promise<PostgresQueryResult<R>>;
    query<R>(cursor: PostgresCursor<R>): PostgresCursor<R>;
  }
}