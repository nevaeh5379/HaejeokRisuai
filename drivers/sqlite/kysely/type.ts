import type { ColumnType } from "kysely";
import type { CharacterTables } from "../../../shared/protocol/tables/character.ts";
import type { ChatTables } from "../../../shared/protocol/tables/chat.ts";
import type { ColdTables } from "../../../shared/protocol/tables/cold.ts";
import type { SystemTables } from "../../../shared/protocol/tables/system.ts";

type SqliteScalar = string | number | boolean | Uint8Array;

type IsDateType<T> = [Exclude<T, null | undefined>] extends [never]
  ? false
  : [Exclude<T, null | undefined>] extends [Date]
    ? true
    : false;

type IsSqliteScalar<T> = [Exclude<T, null | undefined>] extends [SqliteScalar]
  ? true
  : false;

type WidenSqliteWrite<V> =
  IsDateType<V> extends true
    ? V | string
    : IsSqliteScalar<V> extends true
      ? V
      : V | string;

type SqliteColumn<C> = C extends ColumnType<infer S, infer I, infer U>
  ? IsDateType<S> extends true
    ? ColumnType<S, I | string, U | string>
    : IsSqliteScalar<S> extends true
      ? C
      : ColumnType<S, I | string, U | string>
  : IsDateType<C> extends true
    ? ColumnType<C, C | string, C | string>
    : IsSqliteScalar<C> extends true
      ? C
      : ColumnType<C, WidenSqliteWrite<C>, WidenSqliteWrite<C>>;

type SqliteTable<T> = {
  [K in keyof T]: SqliteColumn<T[K]>;
};

type SqliteSchema<S> = {
  [T in keyof S]: SqliteTable<S[T]>;
};

type SqliteNullableBinaryColumn = ColumnType<
  Uint8Array | null,
  Uint8Array | null | undefined,
  Uint8Array | null
>;

type SqliteChatTables = Omit<SqliteSchema<ChatTables>, "chat.messages"> & {
  "chat.messages": Omit<
    SqliteTable<ChatTables["chat.messages"]>,
    "content_binary"
  > & {
    content_binary: SqliteNullableBinaryColumn;
  };
};

type SqliteColdTables = Omit<SqliteSchema<ColdTables>, "cold.messages"> & {
  "cold.messages": Omit<
    SqliteTable<ColdTables["cold.messages"]>,
    "content_binary"
  > & {
    content_binary: SqliteNullableBinaryColumn;
  };
};

/**
 * Kysely database schema matching `relational-schema-v3` (100 tables across
 * `system`, `character`, `chat`, and `cold` logical namespaces), using
 * SQLite text storage for JSON/timestamp columns and browser/mobile-safe
 * `Uint8Array` for the two `content_binary` columns.
 * `relational-schema-v3`와 일치하는 Kysely 데이터베이스 스키마
 * (`system`, `character`, `chat`, `cold` 4개 논리 네임스페이스 총 100개 테이블).
 * JSON/타임스탬프 컬럼은 SQLite 텍스트 저장 타입을, 두 `content_binary` 컬럼은
 * 브라우저/모바일 안전 타입인 `Uint8Array`를 사용한다.
 */
export type SqliteDatabase = SqliteSchema<CharacterTables> &
  SqliteSchema<SystemTables> &
  SqliteChatTables &
  SqliteColdTables;

/** Alias kept solely for internal ported module signatures inside `drivers/sqlite/`. */
export type PostgresDatabase = SqliteDatabase;
