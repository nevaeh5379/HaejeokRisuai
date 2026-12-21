/**
 * Minimal ambient declarations for optional database drivers (`pg` and `oracledb`).
 * Only the surface used by this repository is declared.
 * 선택적 데이터베이스 드라이버(`pg`, `oracledb`)용 최소 앰비언트 선언.
 * 이 저장소에서 실제로 호출하는 표면만 선언한다.
 */

declare module "pg" {
  /** Result of a `pg` query. `pg` 쿼리 결과. */
  export interface QueryResult {
    rows: import("../../shared/protocol/json.ts").JsonObject[];
    rowCount?: number | null;
    command?: string;
  }

  /** Single pooled connection. 풀에서 대여한 연결. */
  export interface PoolClient {
    query(
      text: string,
      values?: readonly import("../../shared/protocol/json.ts").SqlBindValue[],
    ): Promise<QueryResult>;
    release(): void;
  }

  /** Options accepted by the pool constructor. 풀 생성자 옵션. */
  export interface PoolOptions {
    max?: number;
    connectionString?: string;
    connectionTimeoutMillis?: number;
    application_name?: string;
  }

  /** Connection pool. 연결 풀. */
  export class Pool {
    constructor(options?: PoolOptions);
    readonly options?: object;
    connect(): Promise<PoolClient>;
    query(
      text: string,
      values?: readonly import("../../shared/protocol/json.ts").SqlBindValue[],
    ): Promise<QueryResult>;
    end(): Promise<void>;
  }

  /** Default export shape of `pg`. `pg` 기본 내보내기 형태. */
  const defaultExport: { Pool: typeof Pool };
  export default defaultExport;
}

declare module "oracledb" {
  /** Connection returned by the Oracle driver. Oracle 드라이버가 반환하는 연결. */
  export interface OracleConnection {
    execute(
      sql: string,
      binds?:
        | readonly import("../../shared/protocol/json.ts").SqlBindValue[]
        | import("../../shared/protocol/json.ts").JsonObject,
      options?: import("../../shared/protocol/json.ts").JsonObject,
    ): Promise<{
      rows?: import("../../shared/protocol/json.ts").JsonValue[][];
    }>;
    close(): Promise<void>;
  }

  /** Options accepted by `getConnection`. `getConnection` 옵션. */
  export interface GetConnectionOptions {
    user?: string;
    password?: string;
    connectString?: string;
    poolMax?: number;
  }

  export function getConnection(
    options: GetConnectionOptions,
  ): Promise<OracleConnection>;

  /** Constants exposed on the default export. 기본 내보내기에 노출되는 상수. */
  export interface OracleConstants {
    /** Bind type marker for CLOB parameters. CLOB 파라미터 바인드 타입 표식. */
    CLOB: number;
    /** Fetch format returning rows as objects. 행을 객체로 반환하는 페치 형식. */
    OUT_FORMAT_OBJECT: number;
    /** Fetch format returning rows as arrays. 행을 배열로 반환하는 페치 형식. */
    OUT_FORMAT_ARRAY: number;
    /** Fetch type marker for strings. 문자열 페치 타입 표식. */
    STRING: number;
    /** Bind type marker for VARCHAR. VARCHAR 바인드 타입 표식. */
    DB_TYPE_VARCHAR: number;
    /** Bind type marker for NUMBER. NUMBER 바인드 타입 표식. */
    DB_TYPE_NUMBER: number;
    /** Bind type marker for CLOB. CLOB 바인드 타입 표식. */
    DB_TYPE_CLOB: number;
  }

  const defaultExport: OracleConstants & {
    getConnection: typeof getConnection;
  };
  export default defaultExport;
}
