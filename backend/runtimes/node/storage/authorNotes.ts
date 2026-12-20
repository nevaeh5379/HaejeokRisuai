import { loadMssql, loadOracle } from "./../util/runtimeModules.ts";
import type { PoolClient } from "pg";
import type {
  JsonObject,
  SqlBindValue,
} from "../../../../shared/protocol/json.ts";
import * as notes from "../../../../shared/protocol/src/authorNoteSql.ts";
import type { AuthorNoteSql } from "../../../../shared/protocol/src/authorNoteSql.ts";

/** Vendor union accepted by the note adapter. 노트 어댑터가 받아들이는 벤더 유니온입니다. */
export type AuthorNoteVendor = "postgres" | "oracle" | "azure";

/** Bind marker carrying one CLOB value and its driver type constant. 드라이버 타입 상수와 CLOB 값을 담은 바인드 표식입니다. */
interface OracleClobBind {
  val: SqlBindValue;
  type: number;
}

/** One bind value accepted by the Oracle note client. Oracle 노트 클라이언트가 받아들이는 하나의 바인드 값입니다. */
type OracleBind = SqlBindValue | OracleClobBind;

/** Typed view of one Oracle note connection. 타입 지정 Oracle 노트 연결 뷰입니다. */
export interface OracleNoteClient {
  /** Legacy raw-connection escape hatch. 레거시 원시 연결 우회 경로입니다. */
  __risuRawConnection?: OracleNoteClient;
  execute(
    sql: string,
    binds: readonly OracleBind[],
    options: JsonObject,
  ): Promise<{ rows?: JsonObject[] }>;
  close(): Promise<void>;
}

/** Typed view of one Azure SQL note request. 타입 지정 Azure SQL 노트 요청 뷰입니다. */
export interface AzureNoteRequest {
  input(name: string, type: object, value: SqlBindValue): AzureNoteRequest;
  query(): Promise<{ recordset?: JsonObject[] }>;
}

/** Typed view of one Azure SQL note pool. 타입 지정 Azure SQL 노트 풀 뷰입니다. */
export interface AzureNotePool {
  request(): AzureNoteRequest;
}

/** Typed view of the storage handle connections are borrowed from. 연결을 대여받는 저장소 핸들의 타입 지정 뷰입니다. */
export interface AuthorNoteStorage {
  assertEnabled?(): void;
  pool: {
    connect(): Promise<PoolClient>;
    getConnection(): Promise<OracleNoteClient>;
  };
  getPool(): Promise<AzureNotePool>;
}

/** Typed surface of the loaded mssql module. 로드된 mssql 모듈의 타입 지정 표면입니다. */
type MssqlModule = Awaited<ReturnType<typeof loadMssql>>;

/** Builds the per-vendor placeholder for one bind position. 하나의 바인드 위치에 대한 벤더별 자리표시자를 만듭니다. */
function bindPlaceholder(vendor: AuthorNoteVendor, index: number): string {
  if (vendor === "postgres") return `$${index}`;
  if (vendor === "oracle") return `:${index}`;
  return `@p${index}`;
}

/** Rewrites every `?` placeholder into the vendor's bind syntax. 모든 `?` 자리표시자를 벤더의 바인드 문법으로 다시 씁니다. */
function convertPlaceholders(sql: string, vendor: AuthorNoteVendor): string {
  let index = 0;
  return sql.replace(/\?/g, () => bindPlaceholder(vendor, ++index));
}

/** Reports whether one bind value is stored as a CLOB. 하나의 바인드 값이 CLOB으로 저장되는지 보고합니다. */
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

/** Maps one bind value to its T-SQL parameter type. 하나의 바인드 값을 T-SQL 파라미터 타입에 매핑합니다. */
function mssqlInputType(mssql: MssqlModule, value: SqlBindValue): object {
  if (typeof value === "number") return mssql.BigInt;
  if (typeof value === "boolean") return mssql.Bit;
  return mssql.NVarChar(mssql.MAX);
}

/** Lower-cases every column key of one result row. 하나의 결과 행에서 모든 컬럼 키를 소문자로 변환합니다. */
function lowerCaseRowKeys(row: JsonObject): JsonObject {
  const lowerRow: JsonObject = {};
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
): Promise<JsonObject[]> {
  return (await client.query<JsonObject>(converted, values)).rows;
}

async function runAzureNotes(
  pool: AzureNotePool,
  converted: string,
  values: SqlBindValue[],
): Promise<JsonObject[]> {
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
): Promise<JsonObject[]> {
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

/** Union of the three vendor client shapes. 세 벤더 클라이언트 형태의 유니온입니다. */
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
  ): Promise<JsonObject[]> => {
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