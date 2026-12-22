import type { ColumnType } from "kysely";
import type { CharacterTables } from "../../../shared/protocol/tables/character.ts";
import type { ChatTables } from "../../../shared/protocol/tables/chat.ts";
import type { ColdTables } from "../../../shared/protocol/tables/cold.ts";
import type { SystemTables } from "../../../shared/protocol/tables/system.ts";

type SqliteNullableBinaryColumn = ColumnType<
  Uint8Array | null,
  Uint8Array | null | undefined,
  Uint8Array | null
>;

type SqliteChatTables = Omit<ChatTables, "chat.messages"> & {
  "chat.messages": Omit<ChatTables["chat.messages"], "content_binary"> & {
    content_binary: SqliteNullableBinaryColumn;
  };
};

type SqliteColdTables = Omit<ColdTables, "cold.messages"> & {
  "cold.messages": Omit<ColdTables["cold.messages"], "content_binary"> & {
    content_binary: SqliteNullableBinaryColumn;
  };
};

/**
 * Kysely database schema matching `relational-schema-v3` (100 tables across
 * `system`, `character`, `chat`, and `cold` logical namespaces), using
 * browser/mobile-safe `Uint8Array` for the two `content_binary` columns.
 * `relational-schema-v3`와 일치하는 Kysely 데이터베이스 스키마
 * (`system`, `character`, `chat`, `cold` 4개 논리 네임스페이스 총 100개 테이블).
 * 두 `content_binary` 컬럼은 브라우저/모바일 안전 타입인 `Uint8Array`를 사용한다.
 */
export type SqliteDatabase = CharacterTables &
  SystemTables &
  SqliteChatTables &
  SqliteColdTables;

/** Alias kept solely for internal ported module signatures inside `drivers/sqlite/`. */
export type PostgresDatabase = SqliteDatabase;
