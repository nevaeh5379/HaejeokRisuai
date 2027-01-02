import { sql, type RawBuilder } from "kysely";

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
