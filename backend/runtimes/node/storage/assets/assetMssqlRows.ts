import { z } from "zod";
import { loadMssql } from "../../util/runtimeModules.ts";
import { toEpochMillis } from "./assetConvert.ts";
import type { IRecordSet, IResult } from "mssql";
import type { AssetDetailEntry } from "./assetStorageTypes.ts";

/** Loaded mssql module surface. 로드된 mssql 모듈 표면. */
export type MssqlModule = Awaited<ReturnType<typeof loadMssql>>;

/** mssql connection pool type. mssql 연결 풀 타입. */
export type AzurePool = InstanceType<MssqlModule["ConnectionPool"]>;

/** Reads a query result row list. 쿼리 결과 행 목록을 읽는다. */
export function readRowList(
  result: IResult<unknown>,
): IRecordSet<unknown> | undefined {
  return result.recordset;
}

/** Schema for an asset detail result row. 자산 상세 결과 행 스키마. */
const detailEntryRowSchema = z.strictObject({
  asset_key: z.string(),
  size: z.unknown().optional(),
  mtime: z.unknown().optional(),
});

/** Reads a string column value from one row object. 단일 행 객체에서 문자열 컬럼 값을 읽는다. */
function readStringColumn(row: unknown, column: string): string | undefined {
  if (!row || typeof row !== "object") return undefined;
  for (const [key, value] of Object.entries(row)) {
    if (key === column && typeof value === "string") return value;
  }
  return undefined;
}

/** Collects a string column across all result rows. 모든 결과 행에서 문자열 컬럼을 수집한다. */
export function collectStringColumn(
  result: IResult<unknown>,
  column: string,
): string[] {
  const rows = readRowList(result);
  const values: string[] = [];
  if (!rows) return values;
  for (const row of rows) {
    const value = readStringColumn(row, column);
    if (value !== undefined) values.push(value);
  }
  return values;
}

/** Builds an asset detail entry from a result row. 결과 행에서 자산 상세 항목을 생성한다. */
export function toDetailEntry(row: unknown): AssetDetailEntry | null {
  const parsed = detailEntryRowSchema.safeParse(row);
  if (!parsed.success) return null;
  const { asset_key: key, size, mtime } = parsed.data;
  return {
    key,
    size: Number(size) || 0,
    mtime: mtime ? toEpochMillis(mtime) : Date.now(),
  };
}

/** Returns the loaded mssql module or throws when missing. 로드된 mssql 모듈을 반환하며 없으면 예외를 던진다. */
export function requireSqlModule(sql: MssqlModule | null): MssqlModule {
  if (!sql) throw new Error("Azure SQL driver is not initialized");
  return sql;
}