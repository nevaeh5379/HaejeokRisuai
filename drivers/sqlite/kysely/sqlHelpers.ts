import { sql, type RawBuilder, type Transaction } from "kysely";
import type { SqliteDatabase } from "./type.ts";

/**
 * Controller exposed by the SQLite Kysely connection so bulk commit, restore,
 * and migration flows can coalesce non-returning writes via `ISqliteExecutor.executeBatch`.
 * 대량 커밋·복원·마이그레이션 흐름이 반환 없는 쓰기를 `ISqliteExecutor.executeBatch`로 병합할 수 있도록
 * SQLite Kysely 연결이 노출하는 컨트롤러.
 */
export interface SqliteWriteBatchController {
  withBatchedWrites<T>(fn: () => Promise<T>): Promise<T>;
  /**
   * Flushes any buffered writes and executes a multi-statement DDL batch inside
   * the currently active SQLite transaction.
   * 버퍼링된 쓰기를 플러시하고 현재 활성 SQLite 트랜잭션 안에서 다중 문 DDL 배치를 실행한다.
   *
   * @param sql - Semicolon-delimited SQL DDL script. 세미콜론으로 구분된 SQL DDL 스크립트.
   */
  execBatchInTransaction(sql: string): Promise<void>;
}

/**
 * Returns a SQLite SQL expression evaluating to the current UTC ISO-8601 timestamp.
 * 현재 UTC ISO-8601 타임스탬프로 평가되는 SQLite SQL 식을 반환한다.
 *
 * @returns Raw SQL timestamp expression. Raw SQL 타임스탬프 식.
 */
export function sqliteNow(): RawBuilder<string> {
  return sql<string>`strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;
}

/**
 * Builds a case-insensitive LIKE predicate compatible with SQLite 3.9+ using
 * backslash (`\`) escaping.
 * 역슬래시(`\`) 이스케이프를 사용하는 SQLite 3.9+ 호환 대소문자 무시 LIKE 조건식을 생성한다.
 *
 * @param columnExpr - Column expression to match. 검사할 컬럼 식.
 * @param pattern - Already-escaped LIKE pattern. 이미 이스케이프된 LIKE 패턴.
 * @returns Boolean raw SQL expression. 불리언 raw SQL 식.
 */
export function sqliteIlike(
  columnExpr: RawBuilder<unknown>,
  pattern: string,
): RawBuilder<boolean> {
  return sql<boolean>`LOWER(${columnExpr}) LIKE LOWER(${pattern}) ESCAPE '\\'`;
}

/**
 * Toggles a named SQLite write guard inside `system__write_guards` (used to
 * defer `last_message_time` trigger execution during bulk writes).
 * `system__write_guards`의 이름 있는 SQLite 쓰기 가드를 토글한다
 * (대량 쓰기 중 `last_message_time` 트리거 실행을 지연하기 위해 사용).
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param key - Guard key (e.g., `"last_message_time"`). 가드 키(예: `"last_message_time"`).
 * @param suppressed - Whether triggers checking this guard should skip work. 이 가드를 검사하는 트리거를 건너뛸지 여부.
 */
export async function setSqliteWriteGuard(
  trx: Transaction<SqliteDatabase>,
  key: string,
  suppressed: boolean,
): Promise<void> {
  await sql`
    INSERT INTO system__write_guards (key, suppressed)
    VALUES (${key}, ${suppressed ? 1 : 0})
    ON CONFLICT (key) DO UPDATE SET suppressed = excluded.suppressed
  `.execute(trx);
}

/**
 * Recomputes `chat__chats.last_message_time` for the provided chat IDs inside
 * the active SQLite transaction.
 * 활성 SQLite 트랜잭션 안에서 지정된 채팅 ID들의 `chat__chats.last_message_time`을 재계산한다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param chatIds - Target chat IDs. 대상 채팅 ID 목록.
 */
export async function recomputeSqliteLastMessageTime(
  trx: Transaction<SqliteDatabase>,
  chatIds: readonly string[],
): Promise<void> {
  const uniqueIds = [...new Set(chatIds.filter((id) => id.length > 0))];
  for (const chatId of uniqueIds) {
    await sql`
      UPDATE chat__chats
         SET last_message_time = (
           SELECT m.sent_time
             FROM chat__messages AS m
            WHERE m.chat_id = chat__chats.id
            ORDER BY m.position DESC, (m.sent_time IS NULL) ASC, m.sent_time DESC, m.id DESC
            LIMIT 1
         ),
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = ${chatId}
    `.execute(trx);
  }
}

/**
 * Reads the last auto-incremented row ID inserted on the active SQLite connection.
 * 활성 SQLite 연결에서 마지막으로 삽입된 자동 증가 행 ID를 읽는다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @returns Numeric row ID. 숫자 행 ID.
 */
export async function sqliteLastInsertId(
  trx: Transaction<SqliteDatabase>,
): Promise<number> {
  const result = await sql<{ id: number | string }>`
    SELECT last_insert_rowid() AS id
  `.execute(trx);
  return Number(result.rows[0]?.id ?? 0);
}

/**
 * Stores or clears the active audit revision ID inside `system__audit_context`.
 * `system__audit_context`에 활성 감사 리비전 ID를 저장하거나 지운다.
 *
 * @param trx - Active transaction. 활성 트랜잭션.
 * @param revisionId - Audit revision ID or `null` to clear. 감사 리비전 ID 또는 해제 시 `null`.
 */
export async function setSqliteAuditRevisionId(
  trx: Transaction<SqliteDatabase>,
  revisionId: number | null,
): Promise<void> {
  await sql`
    INSERT INTO system__audit_context (singleton, revision_id)
    VALUES (1, ${revisionId})
    ON CONFLICT (singleton) DO UPDATE SET revision_id = excluded.revision_id
  `.execute(trx);
}
