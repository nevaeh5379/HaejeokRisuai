//TODO Files requiring code review
import { z } from "zod";
import type { SqlBindValue } from "../../common/sqlDialect.ts";

/**
 * Scalar or byte-array cell value returned by a SQLite adapter query.
 * SQLite 어댑터 쿼리가 반환하는 스칼라 또는 바이트 배열 셀 값.
 */
export type SqliteCellValue =
  | string
  | number
  | boolean
  | null
  | readonly number[];

/**
 * One normalized row returned by a SQLite adapter query.
 * SQLite 어댑터 쿼리가 반환하는 정규화된 행 하나.
 */
export type SqliteRow = { [key: string]: SqliteCellValue };

/** Result of a non-query SQLite write statement. */
export interface SqliteRunResult {
  changes: number;
}

/**
 * Parameterized SQLite statement included in a batched write call.
 * 배치 쓰기 호출에 포함되는 매개변수화된 SQLite 문장.
 */
export interface SqliteBatchStatement {
  sql: string;
  params?: readonly SqlBindValue[];
}

/**
 * Minimal platform-agnostic SQLite execution contract implemented by each
 * runtime adapter (Node `node:sqlite`, Web WASM, Tauri, and Capacitor Android).
 */
export interface ISqliteExecutor {
  /**
   * Executes a parameterized SELECT query and returns all matching rows.
   *
   * @param sql - SQL query string with `?` placeholders.
   * @param params - Positional bind values.
   * @returns Array of result rows.
   */
  query(
    sql: string,
    params?: readonly SqlBindValue[],
  ): Promise<SqliteRow[]>;

  /**
   * Executes a single parameterized write or PRAGMA statement.
   *
   * @param sql - SQL statement with `?` placeholders.
   * @param params - Positional bind values.
   * @returns Number of affected rows.
   */
  execute(
    sql: string,
    params?: readonly SqlBindValue[],
  ): Promise<SqliteRunResult>;

  /**
   * Optional batch execution hook allowing bridge adapters to send multiple
   * parameterized write statements in bounded chunks.
   * 브리지 어댑터가 여러 매개변수화 쓰기 문장을 제한된 청크로 묶어 보낼 수 있게 하는
   * 선택적 배치 실행 훅.
   *
   * @param statements - Ordered statements to execute inside the current scope. 현재 스코프에서 순서대로 실행할 문장 목록.
   */
  executeBatch?(statements: readonly SqliteBatchStatement[]): Promise<void>;

  /**
   * Executes a multi-statement DDL batch (used for schema initialization).
   *
   * @param sql - Semicolon-delimited SQL script.
   */
  execBatch(sql: string): Promise<void>;

  /**
   * Executes `fn` inside a serialized atomic SQLite transaction.
   *
   * @param fn - Transactional callback receiving a transaction-scoped executor.
   * @returns Value returned by `fn`.
   */
  transaction<T>(fn: (tx: ISqliteExecutor) => Promise<T>): Promise<T>;

  /** Closes the underlying SQLite connection and releases resources. */
  close(): Promise<void>;
}

function toSqlCellValue(value: unknown): SqliteCellValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "bigint") return Number(value);
  return null;
}

/**
 * Shallow-copies SQLite runtime row objects into normalized SQLite row objects
 * at the database boundary without recursing into serialized JSON strings.
 * 직렬화된 JSON 문자열 내부를 재귀 탐색하지 않고 DB 경계에서 SQLite 런타임 행 객체를
 * 정규화된 SQLite 행 객체로 얕게 복사한다.
 *
 * @param rows - Raw row objects returned by a SQLite adapter. SQLite 어댑터가 반환한 원시 행 객체 배열.
 * @returns Copied rows normalized as {@link SqliteRow} values. {@link SqliteRow} 값으로 정규화된 복사 행 배열.
 */
export function copyRows(rows: readonly object[]): SqliteRow[] {
  return rows.map((row) => {
    const copy: SqliteRow = {};
    for (const [key, value] of Object.entries(row)) {
      copy[key] = toSqlCellValue(value);
    }
    return copy;
  });
}

/**
 * Executes a parameterized SELECT query and validates each row with `schema`
 * at the database boundary.
 * 매개변수화된 SELECT 쿼리를 실행하고 DB 경계에서 `schema`로 각 행을 검증한다.
 *
 * @param db - SQLite executor. SQLite 실행기.
 * @param schema - Zod schema describing one result row. 단일 결과 행을 설명하는 Zod 스키마.
 * @param sql - SQL query string with `?` placeholders. `?` 플레이스홀더가 포함된 SQL 쿼리 문자열.
 * @param params - Positional bind values. 위치 기반 바인드 값.
 * @returns Parsed rows matching `schema`. `schema`에 맞는 파싱된 행 배열.
 */
export async function queryRows<T>(
  db: ISqliteExecutor,
  schema: z.ZodType<T>,
  sql: string,
  params?: readonly SqlBindValue[],
): Promise<T[]> {
  const rows = await db.query(sql, params);
  return rows.map((row) => schema.parse(row));
}

/**
 * Executes parameterized write statements using `executor.executeBatch` when
 * available, falling back to sequential `executor.execute` calls.
 * `executor.executeBatch`가 있으면 배치로 실행하고, 없으면 순차 `executor.execute`로 폴백한다.
 *
 * @param executor - Active SQLite executor or transaction handle. 활성 SQLite 실행기 또는 트랜잭션 핸들.
 * @param statements - Ordered parameterized write statements. 순서대로 실행할 매개변수화 쓰기 문장 목록.
 */
export async function executeStatements(
  executor: ISqliteExecutor,
  statements: readonly SqliteBatchStatement[],
): Promise<void> {
  if (statements.length === 0) return;
  if (executor.executeBatch) {
    await executor.executeBatch(statements);
    return;
  }
  for (const statement of statements) {
    await executor.execute(statement.sql, statement.params);
  }
}

/**
 * Serializes write transactions on a single SQLite connection to prevent
 * `SQLITE_BUSY` lock contention across concurrent domain store flushes.
 */
export class SqliteWriteQueue {
  private tail: Promise<unknown> = Promise.resolve();

  /**
   * Enqueues an asynchronous operation to run strictly after all prior queued tasks.
   *
   * @param fn - Operation to run exclusively.
   * @returns Promise resolving to the return value of `fn`.
   */
  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.tail.then(fn, fn);
    this.tail = next.catch(() => {});
    return next;
  }
}

/**
 * Returns whether a character belongs to an unquoted SQL word token.
 * 문자가 따옴표 없는 SQL 단어 토큰에 속하는지 반환한다.
 *
 * @param character - Single character to check. 검사할 단일 문자.
 * @returns `true` for ASCII letters, digits, and underscores. ASCII 영문자, 숫자, 밑줄이면 `true`.
 */
function isSqlWordChar(character: string): boolean {
  const code = character.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95
  );
}

/**
 * Returns whether the first three SQL words start a `CREATE [TEMP|TEMPORARY] TRIGGER` statement.
 * 문장 첫 세 단어가 `CREATE [TEMP|TEMPORARY] TRIGGER` 구문을 시작하는지 반환한다.
 *
 * @param headWords - Lowercased leading keywords of the current statement. 현재 문장의 소문자 선두 키워드 목록.
 * @returns `true` when the statement declares a trigger. 트리거 선언 문장이면 `true`.
 */
function isCreateTriggerHeader(headWords: readonly string[]): boolean {
  if (headWords[0] !== "create") return false;
  if (headWords[1] === "trigger") return true;
  const isTemp = headWords[1] === "temp" || headWords[1] === "temporary";
  return isTemp && headWords[2] === "trigger";
}

/**
 * Splits a multi-statement SQL script into individual statements, stripping leading comments
 * while preserving semicolons inside quotes, comments, and `CREATE TRIGGER ... BEGIN ... END` bodies.
 * 다중 문 SQL 스크립트를 개별 문장으로 분할한다. 선행 주석은 제거하고 따옴표, 주석,
 * `CREATE TRIGGER ... BEGIN ... END` 본문 내부의 세미콜론은 보존한다.
 */
class SqlStatementSplitter {
  private readonly statements: string[] = [];
  private index = 0;
  private current = "";
  private quote: string | null = null;
  private inLineComment = false;
  private inBlockComment = false;
  private headWords: string[] = [];
  private currentWord = "";
  private isTriggerStatement = false;
  private inTriggerBody = false;
  private caseDepth = 0;

  /**
   * Resets per-statement trigger and header tracking state.
   * 문장별 트리거 및 헤더 추적 상태를 초기화한다.
   */
  private resetStatementState(): void {
    this.headWords = [];
    this.currentWord = "";
    this.isTriggerStatement = false;
    this.inTriggerBody = false;
    this.caseDepth = 0;
  }

  /**
   * Updates `inTriggerBody` and `caseDepth` for a completed SQL keyword inside a trigger.
   * 트리거 문장 내 확정된 SQL 키워드에 따라 `inTriggerBody`와 `caseDepth`를 갱신한다.
   *
   * @param word - Lowercased SQL keyword token. 소문자 SQL 키워드 토큰.
   */
  private updateTriggerState(word: string): void {
    if (!this.isTriggerStatement) return;
    if (!this.inTriggerBody) {
      if (word === "begin") {
        this.inTriggerBody = true;
        this.caseDepth = 0;
      }
      return;
    }
    if (word === "case") {
      this.caseDepth += 1;
      return;
    }
    if (word === "end") {
      if (this.caseDepth > 0) this.caseDepth -= 1;
      else this.inTriggerBody = false;
    }
  }

  /**
   * Flushes the accumulated SQL word token and updates trigger body nesting depth.
   * 누적된 SQL 단어 토큰을 확정하고 트리거 본문 중첩 깊이를 갱신한다.
   */
  private flushWord(): void {
    if (this.currentWord.length === 0) return;
    const word = this.currentWord.toLowerCase();
    this.currentWord = "";
    if (this.headWords.length < 3) {
      this.headWords.push(word);
      this.isTriggerStatement = isCreateTriggerHeader(this.headWords);
    }
    this.updateTriggerState(word);
  }

  private pushCurrent(): void {
    const trimmed = this.current.trim();
    if (trimmed.length > 0) this.statements.push(trimmed);
    this.current = "";
    this.resetStatementState();
  }

  private consumeComment(character: string, next: string | undefined): boolean {
    if (this.inLineComment) {
      if (character !== "\n") return true;
      this.inLineComment = false;
      if (this.current.length > 0) this.current += "\n";
      return true;
    }
    if (this.inBlockComment) {
      if (character === "*" && next === "/") {
        this.inBlockComment = false;
        this.index += 1;
      }
      return true;
    }
    return false;
  }

  private consumeQuote(character: string, next: string | undefined): boolean {
    if (!this.quote) return false;
    this.current += character;
    if (character === this.quote && next === character) {
      this.current += next;
      this.index += 1;
      return true;
    }
    if (character === this.quote) this.quote = null;
    return true;
  }

  private startToken(character: string, next: string | undefined): boolean {
    if (character === "-" && next === "-") {
      this.flushWord();
      this.inLineComment = true;
      this.index += 1;
      return true;
    }
    if (character === "/" && next === "*") {
      this.flushWord();
      this.inBlockComment = true;
      this.index += 1;
      return true;
    }
    if (character === "'" || character === '"') {
      this.flushWord();
      this.quote = character;
      this.current += character;
      return true;
    }
    return false;
  }

  run(script: string): string[] {
    for (this.index = 0; this.index < script.length; this.index++) {
      const character = script[this.index];
      const next = script[this.index + 1];
      if (this.consumeComment(character, next)) continue;
      if (this.consumeQuote(character, next)) continue;
      if (this.startToken(character, next)) continue;
      if (isSqlWordChar(character)) {
        this.currentWord += character;
        this.current += character;
        continue;
      }
      this.flushWord();
      if (character === ";" && !this.inTriggerBody) {
        this.pushCurrent();
        continue;
      }
      this.current += character;
    }
    this.flushWord();
    this.pushCurrent();
    return this.statements;
  }
}

export function splitSqlStatements(script: string): string[] {
  return new SqlStatementSplitter().run(script);
}
