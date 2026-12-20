declare module "@sqlite.org/sqlite-wasm" {
  export interface SqliteWasmOptions {
    sql: string;
    bind?: import("../../../shared/protocol/json.ts").SqlBindValue[];
    rowMode?: "object";
    resultRows?: import("../../../shared/protocol/json.ts").JsonObject[];
  }

  export interface SqliteWasmDatabase {
    exec(options: SqliteWasmOptions): void;
    changes(): number;
    close(): void;
  }

  export interface SqliteWasmModule {
    oo1: {
      OpfsDb?: new (name: string) => SqliteWasmDatabase;
      DB: new (name: string, mode?: string) => SqliteWasmDatabase;
    };
  }

  const sqliteWasm: {
    default: () => Promise<SqliteWasmModule>;
  };
  export default sqliteWasm;
}
