type SqlTokenKind = "word" | "symbol";

interface SqlToken {
  readonly kind: SqlTokenKind;
  readonly value: string;
}

interface SqlScanStep {
  readonly nextIndex: number;
  readonly nextDepth: number;
  readonly token?: SqlToken;
}

/**
 * Routing flags derived from top-level SQL classification.
 * 최상위 SQL 분류 결과에서 도출된 라우팅 플래그.
 */
export interface SqlRoutingInfo {
  readonly returnsRows: boolean;
  readonly batchableWrite: boolean;
}

/**
 * Checks whether a single character is SQL whitespace.
 * 단일 문자가 SQL 공백 문자인지 확인한다.
 *
 * @param ch - Single character. 단일 문자.
 * @returns True when whitespace. 공백이면 true.
 */
function isWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f";
}

/**
 * Checks whether a character can appear in an unquoted SQL keyword/identifier.
 * 문자가 따옴표 없는 SQL 키워드 또는 식별자에 포함될 수 있는지 확인한다.
 *
 * @param ch - Single character. 단일 문자.
 * @returns True when identifier character. 식별자 문자이면 true.
 */
function isWordChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95
  );
}

/**
 * Advances past a line comment (`--`) or block comment (`/* ... *\/`).
 * 한 줄 주석(`--`) 또는 블록 주석(`/* ... *\/`)을 건너뛴 다음 인덱스를 반환한다.
 *
 * @param sql - Full SQL string. 전체 SQL 문자열.
 * @param start - Starting index. 시작 인덱스.
 * @returns Next index if a comment started at `start`, otherwise `-1`. 주석을 건너뛴 경우 다음 인덱스, 아니면 `-1`.
 */
function skipComment(sql: string, start: number): number {
  const ch = sql[start];
  const next = sql[start + 1];
  if (ch === "-" && next === "-") {
    const end = sql.indexOf("\n", start + 2);
    return end === -1 ? sql.length : end + 1;
  }
  if (ch === "/" && next === "*") {
    const end = sql.indexOf("*/", start + 2);
    return end === -1 ? sql.length : end + 2;
  }
  return -1;
}

/**
 * Advances past a quoted SQL segment supporting doubled-quote escapes.
 * 이중 따옴표 이스케이프를 지원하는 따옴표 SQL 구간을 건너뛴다.
 *
 * @param sql - Full SQL string. 전체 SQL 문자열.
 * @param start - Index of the opening quote. 여는 따옴표 인덱스.
 * @param quote - Quote character. 따옴표 문자.
 * @returns Index immediately after the closing quote. 닫는 따옴표 직후 인덱스.
 */
function skipQuotedSegment(sql: string, start: number, quote: string): number {
  let index = start + 1;
  while (index < sql.length) {
    if (sql[index] === quote) {
      if (sql[index + 1] === quote) {
        index += 2;
        continue;
      }
      return index + 1;
    }
    index += 1;
  }
  return sql.length;
}

/**
 * Advances past a quoted literal/identifier or bracket-quoted identifier.
 * 따옴표 리터럴·식별자 또는 대괄호 식별자를 건너뛴 다음 인덱스를 반환한다.
 *
 * @param sql - Full SQL string. 전체 SQL 문자열.
 * @param start - Starting index. 시작 인덱스.
 * @returns Next index if skipped, otherwise `-1`. 건너뛴 경우 다음 인덱스, 아니면 `-1`.
 */
function skipLiteralOrBracket(sql: string, start: number): number {
  const ch = sql[start];
  if (ch === "'" || ch === '"' || ch === "`") {
    return skipQuotedSegment(sql, start, ch);
  }
  if (ch === "[") {
    const end = sql.indexOf("]", start + 1);
    return end === -1 ? sql.length : end + 1;
  }
  return -1;
}

/**
 * Advances past a line comment, block comment, or quoted literal/identifier.
 * 한 줄 주석, 블록 주석 또는 따옴표 리터럴·식별자를 건너뛴 다음 인덱스를 반환한다.
 *
 * @param sql - Full SQL string. 전체 SQL 문자열.
 * @param start - Starting index. 시작 인덱스.
 * @returns Next index if skipped, otherwise `-1`. 건너뛴 경우 다음 인덱스, 아니면 `-1`.
 */
function skipCommentOrLiteral(sql: string, start: number): number {
  const commentEnd = skipComment(sql, start);
  if (commentEnd !== -1) return commentEnd;
  return skipLiteralOrBracket(sql, start);
}

/**
 * Reads an unquoted SQL keyword/identifier starting at `start` and returns its
 * uppercase text along with the next index.
 * `start` 위치에서 따옴표 없는 SQL 키워드 또는 식별자를 읽어 대문자 텍스트와 다음 인덱스를 반환한다.
 *
 * @param sql - Full SQL string. 전체 SQL 문자열.
 * @param start - Starting index. 시작 인덱스.
 * @returns Uppercase word and end index. 대문자 단어와 끝 인덱스.
 */
function readSqlWord(
  sql: string,
  start: number,
): { readonly word: string; readonly nextIndex: number } {
  let end = start;
  while (end < sql.length && isWordChar(sql[end])) end += 1;
  return { word: sql.slice(start, end).toUpperCase(), nextIndex: end };
}

/**
 * Scans a single step at `index`, tracking parenthesis depth and optionally emitting a top-level token.
 * `index` 위치에서 한 단계를 스캔하여 괄호 깊이를 추적하고 최상위 토큰을 선택적으로 반환한다.
 *
 * @param sql - Full SQL string. 전체 SQL 문자열.
 * @param index - Current scan offset. 현재 스캔 오프셋.
 * @param depth - Current parenthesis depth. 현재 괄호 깊이.
 * @returns Next index, next depth, and optional emitted token. 다음 인덱스, 깊이 및 선택적 토큰.
 */
function scanSqlStep(sql: string, index: number, depth: number): SqlScanStep {
  const ch = sql[index];
  if (isWhitespace(ch)) {
    return { nextIndex: index + 1, nextDepth: depth };
  }
  const skipped = skipCommentOrLiteral(sql, index);
  if (skipped !== -1) {
    return { nextIndex: skipped, nextDepth: depth };
  }
  if (ch === "(" || ch === ")") {
    const nextDepth = ch === "(" ? depth + 1 : Math.max(0, depth - 1);
    return { nextIndex: index + 1, nextDepth };
  }
  if (isWordChar(ch)) {
    const { word, nextIndex } = readSqlWord(sql, index);
    return {
      nextIndex,
      nextDepth: depth,
      token: depth === 0 ? { kind: "word", value: word } : undefined,
    };
  }
  return {
    nextIndex: index + 1,
    nextDepth: depth,
    token: depth === 0 ? { kind: "symbol", value: ch } : undefined,
  };
}

/**
 * Tokenizes SQL outside comments and quoted literals while tracking top-level tokens.
 * 주석과 따옴표 리터럴을 제외한 SQL을 토큰화하여 최상위 토큰만 반환한다.
 *
 * @param sql - Full SQL string. 전체 SQL 문자열.
 * @returns Top-level SQL tokens at parenthesis depth 0. 괄호 깊이 0의 최상위 SQL 토큰 목록.
 */
function tokenizeTopLevelSql(sql: string): SqlToken[] {
  const tokens: SqlToken[] = [];
  let index = 0;
  let depth = 0;
  while (index < sql.length) {
    const step = scanSqlStep(sql, index, depth);
    if (step.token) tokens.push(step.token);
    index = step.nextIndex;
    depth = step.nextDepth;
  }
  return tokens;
}

/**
 * Checks whether a top-level word after a `WITH` clause begins the main query verb.
 * `WITH` 절 뒤의 최상위 단어가 주 쿼리 동사인지 확인한다.
 *
 * @param word - Uppercase SQL keyword. 대문자 SQL 키워드.
 * @returns True for main DML/query verbs. 주 DML·조회 동사이면 true.
 */
function isMainVerbAfterCte(word: string): boolean {
  return (
    word === "SELECT" ||
    word === "VALUES" ||
    word === "INSERT" ||
    word === "UPDATE" ||
    word === "DELETE" ||
    word === "REPLACE"
  );
}

/**
 * Scans past leading `WITH [RECURSIVE]` CTE headers to locate the main query verb.
 * 선행 `WITH [RECURSIVE]` CTE 헤더를 건너뛰어 주 쿼리 동사를 찾는다.
 *
 * @param tokens - Top-level SQL tokens starting with `WITH`. `WITH`로 시작하는 최상위 SQL 토큰 목록.
 * @returns Uppercase main verb, or `"WITH"` when none is found. 대문자 주 동사, 없으면 `"WITH"`.
 */
function findVerbAfterWithClause(tokens: readonly SqlToken[]): string {
  let index = tokens[1]?.value === "RECURSIVE" ? 2 : 1;
  while (index < tokens.length) {
    const token = tokens[index];
    if (token.kind === "word" && isMainVerbAfterCte(token.value)) {
      return token.value;
    }
    if (tokens[index + 1]?.value === "AS") {
      index += tokens[index + 2]?.value === "," ? 3 : 2;
      continue;
    }
    index += 1;
  }
  return "WITH";
}

/**
 * Finds the main SQL statement verb, skipping leading `WITH [RECURSIVE]` CTE headers.
 * 선행 `WITH [RECURSIVE]` CTE 헤더를 건너뛰고 주 SQL 문장 동사를 찾는다.
 *
 * @param tokens - Top-level SQL tokens. 최상위 SQL 토큰 목록.
 * @returns Uppercase statement verb, or empty string when absent. 대문자 문장 동사(없으면 빈 문자열).
 */
function findMainVerb(tokens: readonly SqlToken[]): string {
  const first = tokens.find((token) => token.kind === "word")?.value ?? "";
  if (first !== "WITH") return first;
  return findVerbAfterWithClause(tokens);
}

/**
 * Classifies a SQL statement for read/write routing and write-batch eligibility.
 * 읽기·쓰기 라우팅 및 쓰기 배치 가능 여부를 위해 SQL 문장을 분류한다.
 *
 * @param sql - SQL statement text. SQL 문장 문자열.
 * @returns Routing metadata. 라우팅 메타데이터.
 */
export function classifySqlStatement(sql: string): SqlRoutingInfo {
  const tokens = tokenizeTopLevelSql(sql);
  const verb = findMainVerb(tokens);
  if (verb === "SELECT" || verb === "EXPLAIN" || verb === "VALUES") {
    return { returnsRows: true, batchableWrite: false };
  }
  if (verb === "PRAGMA") {
    const isSetter = tokens.some(
      (token) => token.kind === "symbol" && token.value === "=",
    );
    return { returnsRows: !isSetter, batchableWrite: false };
  }
  const isDml =
    verb === "INSERT" ||
    verb === "UPDATE" ||
    verb === "DELETE" ||
    verb === "REPLACE";
  if (!isDml) return { returnsRows: false, batchableWrite: false };
  const hasReturning = tokens.some(
    (token) => token.kind === "word" && token.value === "RETURNING",
  );
  return {
    returnsRows: hasReturning,
    batchableWrite: !hasReturning,
  };
}
