import { loadMssql } from "../../util/runtimeModules.ts";
import { toEpochMillis } from "./assetConvert.ts";
import type { IRecordSet, IResult } from "mssql";
import type { AssetDetailEntry } from "./assetStorageTypes.ts";

/** Loaded mssql module surface. 로드된 mssql 모듈 표면. */
export type MssqlModule = Awaited<ReturnType<typeof loadMssql>>;

/** mssql connection pool type. mssql 연결 풀 타입. */
export type AzurePool = InstanceType<MssqlModule["ConnectionPool"]>;

/** Typed asset detail row returned by Azure SQL listings. Azure SQL 목록 조회가 반환하는 타입된 자산 상세 행. */
export interface AssetDetailRow {
  asset_key: string;
  size?: number | string | null;
  mtime?: Date | number | string | null;
}

/** Reads a typed query result row list. 타입된 쿼리 결과 행 목록을 읽는다. */
export function readRowList<TRow>(
  result: IResult<TRow>,
): IRecordSet<TRow> | undefined {
  return result.recordset;
}

/** Collects a string column across all typed result rows. 모든 타입된 결과 행에서 문자열 컬럼을 수집한다. */
export function collectStringColumn<K extends string>(
  result: IResult<Record<K, string | null | undefined>>,
  column: K,
): string[] {
  const rows = readRowList(result);
  const values: string[] = [];
  if (!rows) return values;
  for (const row of rows) {
    const value = row[column];
    if (typeof value === "string") values.push(value);
  }
  return values;
}

/** Builds an asset detail entry from a typed result row. 타입된 결과 행에서 자산 상세 항목을 생성한다. */
export function toDetailEntry(row: AssetDetailRow): AssetDetailEntry {
  return {
    key: row.asset_key,
    size: Number(row.size) || 0,
    mtime: row.mtime ? toEpochMillis(row.mtime) : Date.now(),
  };
}

/** Returns the loaded mssql module or throws when missing. 로드된 mssql 모듈을 반환하며 없으면 예외를 던진다. */
export function requireSqlModule(sql: MssqlModule | null): MssqlModule {
  if (!sql) throw new Error("Azure SQL driver is not initialized");
  return sql;
}
