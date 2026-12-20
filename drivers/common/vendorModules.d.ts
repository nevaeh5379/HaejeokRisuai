/**
 * Minimal ambient declarations for the optional database drivers.
 *
 * `pg` ships no type declarations in this workspace and `oracledb` resolves to a
 * CommonJS entry without any. Only the surface this repository actually calls is
 * declared, so the storage drivers stay type-safe without adding a dependency on
 * third-party type packages.
 * 선택적 데이터베이스 드라이버를 위한 최소 앰비언트 선언입니다. 이 워크스페이스에서
 * `pg`는 타입 선언을 제공하지 않고 `oracledb`는 타입이 없는 CommonJS 엔트리로
 * 해석됩니다. 이 저장소가 실제로 호출하는 표면만 선언하여, 서드파티 타입 패키지에
 * 의존하지 않고도 저장소 드라이버의 타입 안전성을 유지합니다.
 */

declare module "pg" {
  /** Result of one `pg` query. `pg` 쿼리 한 번의 결과입니다. */
  export interface QueryResult {
    rows: import("../../shared/protocol/json.ts").JsonObject[];
    rowCount?: number | null;
    command?: string;
  }

  /** Single pooled connection. 풀에서 대여한 연결 하나입니다. */
  export interface PoolClient {
    query(
      text: string,
      values?: readonly import("../../shared/protocol/json.ts").SqlBindValue[],
    ): Promise<QueryResult>;
    release(): void;
  }

  /** Options accepted by the pool constructor. 풀 생성자가 받는 옵션입니다. */
  export interface PoolOptions {
    max?: number;
    connectionString?: string;
    connectionTimeoutMillis?: number;
    application_name?: string;
  }

  /** Connection pool. 연결 풀입니다. */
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

  /** Named export shape used by `import("pg").then((m) => m.default)`. `import("pg")`가 반환하는 기본 내보내기 형태입니다. */
  const defaultExport: { Pool: typeof Pool };
  export default defaultExport;
}

declare module "oracledb" {
  /** Connection returned by the Oracle driver. Oracle 드라이버가 반환하는 연결입니다. */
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

  /** Options accepted by `getConnection`. `getConnection`이 받는 옵션입니다. */
  export interface GetConnectionOptions {
    user?: string;
    password?: string;
    connectString?: string;
    poolMax?: number;
  }

  export function getConnection(
    options: GetConnectionOptions,
  ): Promise<OracleConnection>;

  /** Constants the driver exposes on its default export. 드라이버가 기본 내보내기에 노출하는 상수입니다. */
  export interface OracleConstants {
    /** Bind type marker for CLOB parameters. CLOB 파라미터용 바인드 타입 표식입니다. */
    CLOB: number;
    /** Fetch format that returns rows as objects. 행을 객체로 반환하는 페치 형식입니다. */
    OUT_FORMAT_OBJECT: number;
    /** Fetch format that returns rows as arrays. 행을 배열로 반환하는 페치 형식입니다. */
    OUT_FORMAT_ARRAY: number;
    /** Fetch type marker for strings. 문자열용 페치 타입 표식입니다. */
    STRING: number;
    /** Bind type marker for VARCHAR. VARCHAR용 바인드 타입 표식입니다. */
    DB_TYPE_VARCHAR: number;
    /** Bind type marker for NUMBER. NUMBER용 바인드 타입 표식입니다. */
    DB_TYPE_NUMBER: number;
    /** Bind type marker for CLOB. CLOB용 바인드 타입 표식입니다. */
    DB_TYPE_CLOB: number;
  }

  const defaultExport: OracleConstants & {
    getConnection: typeof getConnection;
  };
  export default defaultExport;
}
