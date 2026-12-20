import { objectProperty } from "../../../../../shared/protocol/objectProperty.ts";
import { loadMssql } from "../../util/runtimeModules.ts";
import { toEpochMillis } from "./assetConvert.ts";
import type { IRecordSet, IResult } from "mssql";
import type { AssetDetailEntry } from "./assetStorageTypes.ts";

/** Loaded mssql module surface. 로드된 mssql 모듈 표면입니다. */
export type MssqlModule = Awaited<ReturnType<typeof loadMssql>>;

/** Typed mssql connection pool. 타입 지정된 mssql 연결 풀입니다. */
export type AzurePool = InstanceType<MssqlModule["ConnectionPool"]>;

/**
 * Reads one query result row list without type predicates.
 * 타입 술어 없이 하나의 쿼리 결과 행 목록을 읽습니다.
 */
export function readRowList(
  result: IResult<unknown>,
): IRecordSet<unknown> | undefined {
  return result.recordset;
}

/**
 * Collects one string column across all result rows.
 * 모든 결과 행에서 하나의 문자열 컬럼을 수집합니다.
 */
export function collectStringColumn(
  result: IResult<unknown>,
  column: string,
): string[] {
  const rows = readRowList(result);
  const values: string[] = [];
  if (!rows) return values;
  for (const row of rows) {
    const value =
      row && typeof row === "object" ? objectProperty(row, column) : undefined;
    if (typeof value === "string") values.push(value);
  }
  return values;
}

/**
 * Builds one asset detail entry from a result row.
 * 결과 행에서 자산 상세 항목 하나를 만듭니다.
 */
export function toDetailEntry(row: unknown): AssetDetailEntry | null {
  if (!row || typeof row !== "object") return null;
  const key = objectProperty(row, "asset_key");
  if (typeof key !== "string") return null;
  const size = objectProperty(row, "size");
  const mtime = objectProperty(row, "mtime");
  return {
    key,
    size: Number(size) || 0,
    mtime: mtime ? toEpochMillis(mtime) : Date.now(),
  };
}

/**
 * Returns the loaded mssql module or throws when it is missing.
 * mssql 모듈이 없으면 예외를 던지며 로드된 mssql 모듈을 반환합니다.
 */
export function requireSqlModule(sql: MssqlModule | null): MssqlModule {
  if (!sql) throw new Error("Azure SQL driver is not initialized");
  return sql;
}