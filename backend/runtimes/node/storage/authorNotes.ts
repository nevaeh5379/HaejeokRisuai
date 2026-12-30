import { z } from "zod";
import { loadMssql, loadOracle } from "./../util/runtimeModules.ts";
import type { PoolClient } from "pg";
import * as notes from "../../../../shared/protocol/src/authorNoteSql.ts";
import type { AuthorNoteSql } from "../../../../shared/protocol/src/authorNoteSql.ts";

/** Bind value accepted by the author note SQL adapters. 노트 SQL 어댑터가 허용하는 바인드 값. */
type SqlBindValue = string | number | boolean | bigint | Uint8Array | null;

/** Scalar value stored in one author note SQL result row. 노트 SQL 결과 행 하나에 저장되는 스칼라 값. */
const authorNoteRowValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.bigint(),
  z.instanceof(Uint8Array),
  z.null(),
]);

/** Concrete shape of one author note SQL result row. 노트 SQL 결과 행 하나의 구체 형태. */
const authorNoteRowSchema = z.record(z.string(), authorNoteRowValueSchema);
type SqlRow = z.infer<typeof authorNoteRowSchema>;

/**
 * Parses raw SQL driver rows into concrete author note rows.
 * 원시 SQL 드라이버 행을 구체적인 노트 행으로 파싱한다.
 */
function parseRows(rows: unknown): SqlRow[] {
  return z.array(authorNoteRowSchema).parse(rows);
}

/** Vendor union accepted by the note adapter. 노트 어댑터가 허용하는 벤더 유니온. */
export type AuthorNoteVendor = "postgres" | "oracle" | "azure";

/** Bind marker carrying a CLOB value and its driver type constant. CLOB 값과 드라이버 타입 상수를 담은 바인드 표식. */
interface OracleClobBind {
  val: SqlBindValue;
  type: number;
}

/** Bind value accepted by the Oracle note client. Oracle 노트 클라이언트가 허용하는 바인드 값. */
type OracleBind = SqlBindValue | OracleClobBind;

/** Oracle note connection view. Oracle 노트 연결 뷰. */
export interface OracleNoteClient {
  /** Legacy raw-connection escape hatch. 레거시 원시 연결 우회 경로. */
  __risuRawConnection?: OracleNoteClient;
  execute(
    sql: string,
    binds: readonly OracleBind[],
    options: OracleNoteExecuteOptions,
  ): Promise<{ rows?: SqlRow[] }>;
  close(): Promise<void>;
}

/** Oracle note execution options. Oracle 노트 실행 옵션. */
interface OracleNoteExecuteOptions {
  outFormat: number;
  fetchInfo: {
    CONTENT: { type: number };
    NAME: { type: number };
    NOTE_COMMIT_RESULT: { type: number };
  };
}

/** Azure SQL note request view. Azure SQL 노트 요청 뷰. */
export interface AzureNoteRequest {
  input(name: string, type: object, value: SqlBindValue): AzureNoteRequest;
  query(): Promise<{ recordset?: SqlRow[] }>;
}

/** Azure SQL note pool view. Azure SQL 노트 풀 뷰. */
export interface AzureNotePool {
  request(): AzureNoteRequest;
}

/** Storage handle view from which connections are borrowed. 연결을 대여하는 저장소 핸들 뷰. */
export interface AuthorNoteStorage {
  assertEnabled?(): void;
  pool: {
    connect(): Promise<PoolClient>;
    getConnection(): Promise<OracleNoteClient>;
  };
  getPool(): Promise<AzureNotePool>;
}

/** Loaded mssql module surface. 로드된 mssql 모듈 표면. */
type MssqlModule = Awaited<ReturnType<typeof loadMssql>>;

/** Builds the per-vendor placeholder for a bind position. 바인드 위치의 벤더별 자리표시자를 생성한다. */
function bindPlaceholder(vendor: AuthorNoteVendor, index: number): string {
  if (vendor === "postgres") return `$${index}`;
  if (vendor === "oracle") return `:${index}`;
  return `@p${index}`;
}

/** Rewrites every `?` placeholder into the vendor's bind syntax. 모든 `?` 자리표시자를 벤더의 바인드 문법으로 변환한다. */
function convertPlaceholders(sql: string, vendor: AuthorNoteVendor): string {
  let index = 0;
  return sql.replace(/\?/g, () => bindPlaceholder(vendor, ++index));
}

/** Reports whether a bind value is stored as a CLOB. 바인드 값이 CLOB으로 저장되는지 반환한다. */
function isClobBind(sql: string, index: number): boolean {
  if (/INSERT INTO global_author_notes/.test(sql)) {
    return index === 1 || index === 2;
  }
  if (/UPDATE global_author_notes SET (?:name|content) =/.test(sql)) {
    return index === 0;
  }
  return (
    /UPDATE system_revisions SET note_commit_key/.test(sql) && index === 2
  );
}

/** Maps a bind value to its T-SQL parameter type. 바인드 값을 T-SQL 파라미터 타입에 매핑한다. */
function mssqlInputType(mssql: MssqlModule, value: SqlBindValue): object {
  if (typeof value === "number") return mssql.BigInt;
  if (typeof value === "boolean") return mssql.Bit;
  return mssql.NVarChar(mssql.MAX);
}

/** Lower-cases every column key of a result row. 결과 행의 모든 컬럼 키를 소문자로 변환한다. */
function lowerCaseRowKeys(row: SqlRow): SqlRow {
  const lowerRow: SqlRow = {};
  const keys = Object.keys(row);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    lowerRow[key.toLowerCase()] = row[key];
  }
  return lowerRow;
}

async function runPostgresNotes(
  client: PoolClient,
  converted: string,
  values: SqlBindValue[],
): Promise<SqlRow[]> {
  const result = await client.query(converted, values);
  return parseRows(result.rows);
}

async function runAzureNotes(
  pool: AzureNotePool,
  converted: string,
  values: SqlBindValue[],
): Promise<SqlRow[]> {
  const request = pool.request();
  const mssql = await loadMssql();
  values.forEach((value, i) =>
    request.input(`p${i + 1}`, mssqlInputType(mssql, value), value),
  );
  return (await request.query()).recordset ?? [];
}

async function runOracleNotes(
  client: OracleNoteClient,
  sql: string,
  converted: string,
  values: SqlBindValue[],
): Promise<SqlRow[]> {
  const oracle = await loadOracle();
  // Author note CLOBs must retain actual bytes, including NUL and empty content.
  // Bypass the legacy connection's empty-string sentinel adapter.
  const rawClient = client.__risuRawConnection ?? client;
  const binds = values.map((value, i) => {
    const clob = isClobBind(sql, i);
    return clob
      ? { val: value === "" ? null : value, type: oracle.CLOB }
      : value;
  });
  const result = await rawClient.execute(converted, binds, {
    outFormat: oracle.OUT_FORMAT_OBJECT,
    fetchInfo: {
      CONTENT: { type: oracle.STRING },
      NAME: { type: oracle.STRING },
      NOTE_COMMIT_RESULT: { type: oracle.STRING },
    },
  });
  return (result.rows ?? []).map(lowerCaseRowKeys);
}

/** Union of the three vendor client shapes. 세 벤더 클라이언트 형태의 유니온. */
export type AuthorNoteClient = PoolClient | OracleNoteClient | AzureNotePool;

function requirePostgresClient(
  client: AuthorNoteClient | undefined,
): PoolClient {
  if (!client || !("query" in client)) {
    throw new Error("PostgreSQL author-note client is required");
  }
  return client;
}

function requireOracleClient(
  client: AuthorNoteClient | undefined,
): OracleNoteClient {
  if (!client || !("execute" in client)) {
    throw new Error("Oracle author-note client is required");
  }
  return client;
}

function requireAzurePool(client: AuthorNoteClient | undefined): AzureNotePool {
  if (!client || !("request" in client)) {
    throw new Error("Azure author-note pool is required");
  }
  return client;
}

/** All values are bound; this adapter owns only dialect conversion, never transaction lifetime. */
function authorNoteDatabase(
  vendor: AuthorNoteVendor,
  client?: AuthorNoteClient,
): AuthorNoteSql {
  const run = async (
    sql: string,
    values: SqlBindValue[] = [],
  ): Promise<SqlRow[]> => {
    const converted = convertPlaceholders(sql, vendor);
    if (vendor === "postgres") {
      return runPostgresNotes(requirePostgresClient(client), converted, values);
    }
    if (vendor === "azure") {
      return runAzureNotes(requireAzurePool(client), converted, values);
    }
    return runOracleNotes(
      requireOracleClient(client),
      sql,
      converted,
      values,
    );
  };
  return {
    dialect: vendor,
    query: run,
    execute: async (sql, bind) => {
      await run(sql, bind);
    },
  };
}
async function withAuthorNoteDatabase<T>(
  storage: AuthorNoteStorage,
  vendor: AuthorNoteVendor,
  task: (db: AuthorNoteSql) => Promise<T>,
): Promise<T> {
  storage.assertEnabled?.();
  if (vendor === "postgres") {
    const client = await storage.pool.connect();
    try {
      return await task(authorNoteDatabase(vendor, client));
    } finally {
      client.release();
    }
  }
  if (vendor === "oracle") {
    const client = await storage.pool.getConnection();
    try {
      return await task(authorNoteDatabase(vendor, client));
    } finally {
      await client.close();
    }
  }
  const pool = await storage.getPool();
  return await task(authorNoteDatabase(vendor, pool));
}
export type AuthorNotesAdapter = {
  notes: typeof notes;
  authorNoteDatabase: typeof authorNoteDatabase;
  withAuthorNoteDatabase: typeof withAuthorNoteDatabase;
};
export { notes, authorNoteDatabase, withAuthorNoteDatabase };