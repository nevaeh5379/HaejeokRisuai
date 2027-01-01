import type { ISqlType, ISqlTypeFactoryWithNoParams } from "mssql";
import { z } from "zod";
import {
  encodeJsonValue,
  decodeJsonValue,
} from "../../../../drivers/postgres/jsonCodec.ts";
import { restoreRecordSchema } from "../../../../drivers/common/domainSchemas.ts";
import type { DbVendor } from "../../../../shared/protocol/storageConfig.ts";
import type { SqlBindValue } from "../../../../drivers/common/sqlDialect.ts";
import type { RestoreRecord } from "../../../../shared/storage/src/sqlStorage.ts";
import { loadMssql, loadOracle } from "./../util/runtimeModules.ts";
import { parseUntrustedJson } from "../boundaries/json.ts";

const oracleErrorSchema = z.strictObject({
  errorNum: z.coerce.number(),
});

const storedRestoreRowSchema = z.strictObject({
  sequence_no: z.coerce.number().refine(Number.isSafeInteger),
  tier: z.coerce.number().refine(Number.isSafeInteger),
  payload: z.string(),
});

const oracleRestoreRowSchema = z.tuple([
  z.coerce.number().refine(Number.isSafeInteger),
  z.coerce.number().refine(Number.isSafeInteger),
  z.string(),
]);

type SqlVendor = DbVendor;

type StoredRestoreDbRow = z.infer<typeof storedRestoreRowSchema>;
type AzureSqlType = ISqlType | ISqlTypeFactoryWithNoParams;
type OracleExecuteManyResult = { rowsAffected?: number };

type QueryResult = { rows?: readonly StoredRestoreDbRow[] };
type PostgresClient = {
  query(sql: string, values?: readonly SqlBindValue[]): Promise<QueryResult>;
  release?(): void;
};
type AzureRequest = {
  input(name: string, value: SqlBindValue): AzureRequest;
  input(name: string, type: AzureSqlType, value: SqlBindValue): AzureRequest;
  query(sql: string): Promise<{ recordset?: readonly StoredRestoreDbRow[] }>;
};
type AzureClient = { request(): AzureRequest };
type OracleResult = { rows?: readonly (readonly SqlBindValue[])[] };
type OracleBindObject = { [key: string]: SqlBindValue };
type OracleBindDef = { type: number; maxSize?: number };
type OracleExecuteOptions = {
  outFormat?: number;
  bindDefs?: Record<string, OracleBindDef>;
};
type OracleClient = {
  execute(
    sql: string,
    binds?: readonly SqlBindValue[] | OracleBindObject,
    options?: OracleExecuteOptions,
  ): Promise<OracleResult>;
  executeMany?(
    sql: string,
    binds: readonly OracleBindObject[],
    options?: OracleExecuteOptions,
  ): Promise<OracleExecuteManyResult | void>;
  commit?(): Promise<void>;
  rollback?(): Promise<void>;
  close?(): Promise<void>;
};

type SqlRestoreStorage = {
  pool?: {
    query(sql: string, values?: SqlBindValue[]): Promise<QueryResult>;
    connect?(): Promise<PostgresClient>;
    getConnection?(): Promise<OracleClient>;
  };
  getPool?(): Promise<AzureClient>;
};

type RestoreRecordAdapter = {
  encodeRecord(record: RestoreRecord): RestoreRecord;
  decodeRecord(value: RestoreRecord): RestoreRecord;
  validateRecord(
    record: RestoreRecord,
    index: number,
    state: { sourceRevision: number | null; entityPhase: boolean },
  ): void;
};

type StoredRow = {
  sequence: number;
  tier: number;
  payload: string;
};

/** Session descriptor accepted by SQL staging validation. SQL 스테이징 검증이 허용하는 세션 서술자. */
export interface LocalBackupSqlStagingSession {
  readonly id?: string;
  readonly status?: string;
}

export interface LocalBackupSqlStaging {
  validate(
    session: LocalBackupSqlStagingSession,
    options?: {
      onRecord?: (record: RestoreRecord, index: number) => Promise<void>;
    },
  ): Promise<{
    recordCount: number;
    sourceRevision: number | null;
    counts: Record<string, number>;
  }>;
}

const PAGE_SIZE = 256;

function validateRestoreId(id: string): string {
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(id)) {
    throw new Error("Invalid local backup restore id");
  }

  return id;
}

function recordTier(record: RestoreRecord): number {
  if (record.type === "meta") return 0;
  if (
    [
      "author-note",
      "author-note-settings",
      "setting",
      "plugin-storage",
      "plugin",
      "module",
      "preset",
      "cold-storage",
    ].includes(record.type)
  ) {
    return 1;
  }

  return 2;
}

export class LocalBackupImportRecordStore {
  private schemaReady: Promise<void> | null = null;
  private schemaStorage: SqlRestoreStorage | null = null;
  private schemaVendor: SqlVendor | null = null;

  private readonly getStorage: () => SqlRestoreStorage;
  private readonly getVendor: () => SqlVendor;
  private readonly adapter: RestoreRecordAdapter;
  constructor(
    getStorage: () => SqlRestoreStorage,
    getVendor: () => SqlVendor,
    adapter: RestoreRecordAdapter,
  ) {
    this.getStorage = getStorage;
    this.getVendor = getVendor;
    this.adapter = adapter;
  }

  /**
   * Serializes a staged record to JSONB-safe text. PostgreSQL jsonb cannot
   * store NUL bytes, so a `\u0000` escape in the payload would make the
   * `payload::jsonb` cast fail with "unsupported Unicode escape sequence".
   * NUL-bearing strings/keys are wrapped losslessly (UTF-16LE + base64) via
   * the shared PostgreSQL JSON codec before the cast; `decodePayload`
   * reverses it on read. The order mirrors encode = pgJson(encodeRecord) and
   * decode = decodeRecord(pgJson^-1), applied LIFO.
   */
  private encodePayload(record: RestoreRecord): string {
    return JSON.stringify(encodeJsonValue(this.adapter.encodeRecord(record)));
  }

  private decodePayload(payload: string): RestoreRecord {
    const raw = parseUntrustedJson(payload);
    const decoded = decodeJsonValue(raw);
    return this.adapter.decodeRecord(restoreRecordSchema.parse(decoded));
  }

  private postgresPool(): PostgresClient {
    const pool = this.getStorage().pool;
    if (!pool) {
      throw new Error("PostgreSQL restore staging is unavailable");
    }
    return pool;
  }

  private async azurePool(): Promise<AzureClient> {
    const factory = this.getStorage().getPool;
    if (!factory) throw new Error("Azure SQL restore staging is unavailable");
    return await factory.call(this.getStorage());
  }

  private async oracleConnection(): Promise<OracleClient> {
    const factory = this.getStorage().pool?.getConnection;
    if (!factory) throw new Error("Oracle restore staging is unavailable");
    return await factory.call(this.getStorage().pool);
  }

  private async ensureSchema(): Promise<void> {
    const storage = this.getStorage();
    const vendor = this.getVendor();
    if (this.schemaStorage !== storage || this.schemaVendor !== vendor) {
      this.schemaReady = null;
      this.schemaStorage = storage;
      this.schemaVendor = vendor;
    }
    if (!this.schemaReady) {
      this.schemaReady = (async () => {
        try {
          await this.createSchema();
        } catch (error) {
          this.schemaReady = null;
          throw error;
        }
      })();
    }

    await this.schemaReady;
  }

  private async createSchema(): Promise<void> {
    const vendor = this.getVendor();
    if (vendor === "postgres") {
      const pool = await this.postgresPool();
      await pool.query(`
        CREATE TABLE IF NOT EXISTS system.local_backup_import_records (
          restore_id VARCHAR(128) NOT NULL,
          sequence_no BIGINT NOT NULL,
          tier SMALLINT NOT NULL,
          payload JSONB NOT NULL,
          PRIMARY KEY (restore_id, sequence_no)
        )
      `);
      return;
    }
    if (vendor === "azure") {
      const pool = await this.azurePool();
      await pool.request().query(`
        IF OBJECT_ID(N'[system].[local_backup_import_records]', N'U') IS NULL
        BEGIN
          CREATE TABLE [system].[local_backup_import_records] (
            restore_id NVARCHAR(128) NOT NULL,
            sequence_no BIGINT NOT NULL,
            tier INT NOT NULL,
            payload NVARCHAR(MAX) NOT NULL,
            CONSTRAINT PK_local_backup_import_records
              PRIMARY KEY (restore_id, sequence_no)
          );
        END
      `);
      return;
    }
    const connection = await this.oracleConnection();
    try {
      await connection.execute(`
        CREATE TABLE system_local_backup_import_records (
          restore_id VARCHAR2(128) NOT NULL,
          sequence_no NUMBER(19) NOT NULL,
          tier NUMBER(2) NOT NULL,
          payload CLOB NOT NULL,
          CONSTRAINT local_backup_import_records_pk
            PRIMARY KEY (restore_id, sequence_no)
        )
      `);
      await connection.commit?.();
    } catch (error) {
      const parsedError = oracleErrorSchema.safeParse(error);
      const errorNumber = parsedError.success
        ? parsedError.data.errorNum
        : Number.NaN;
      if (errorNumber !== 955) {
        throw error;
      }
    } finally {
      await connection.close?.();
    }
  }

  async append(
    id: string,
    sequence: number,
    records: readonly RestoreRecord[],
  ): Promise<number> {
    validateRestoreId(id);
    if (!Number.isSafeInteger(sequence) || sequence < 0) {
      throw new Error("Invalid restore record sequence");
    }
    if (records.length === 0) return sequence;
    await this.ensureSchema();
    const rows: StoredRow[] = records.map((record, index) => ({
      sequence: sequence + index,
      tier: recordTier(record),
      payload: this.encodePayload(record),
    }));
    const vendor = this.getVendor();
    if (vendor === "postgres") {
      return this.appendPostgres(id, sequence, rows);
    }
    if (vendor === "azure") {
      return this.appendAzure(id, sequence, rows);
    }
    return this.appendOracle(id, sequence, rows);
  }

  private async appendPostgres(
    id: string,
    sequence: number,
    rows: StoredRow[],
  ): Promise<number> {
    const pool = this.postgresPool();
    // The payload is NUL-safe (see encodePayload), so the ::jsonb cast is
    // safe: a raw \u0000 escape would otherwise make jsonb reject the row.
    await pool.query(
      `INSERT INTO system.local_backup_import_records
         (restore_id, sequence_no, tier, payload)
       SELECT $1, row.sequence_no, row.tier, row.payload::jsonb
         FROM jsonb_to_recordset($2::jsonb)
           AS row(sequence_no bigint, tier smallint, payload text)`,
      [
        id,
        JSON.stringify(
          rows.map((row) => ({
            sequence_no: row.sequence,
            tier: row.tier,
            payload: row.payload,
          })),
        ),
      ],
    );
    return sequence + rows.length;
  }

  private async appendAzure(
    id: string,
    sequence: number,
    rows: StoredRow[],
  ): Promise<number> {
    const sql = await loadMssql();
    const pool = await this.azurePool();
    const request = pool.request();
    request.input("restore_id", sql.NVarChar(128), id);
    request.input("rows", sql.NVarChar(sql.MAX), JSON.stringify(rows));
    await request.query(`
      INSERT INTO [system].[local_backup_import_records]
        (restore_id, sequence_no, tier, payload)
      SELECT @restore_id, sequence_no, tier, payload
        FROM OPENJSON(@rows)
        WITH (
          sequence_no BIGINT '$.sequence',
          tier INT '$.tier',
          payload NVARCHAR(MAX) '$.payload'
        )
    `);
    return sequence + rows.length;
  }

  private async appendOracle(
    id: string,
    sequence: number,
    rows: StoredRow[],
  ): Promise<number> {
    const connection = await this.oracleConnection();
    try {
      if (!connection.executeMany) {
        throw new Error("Oracle batch restore staging is unavailable");
      }
      const oracle = await loadOracle();
      await connection.executeMany(
        `INSERT INTO system_local_backup_import_records
           (restore_id, sequence_no, tier, payload)
         VALUES (:restore_id, :sequence_no, :tier, :payload)`,
        rows.map((row) => ({
          restore_id: id,
          sequence_no: row.sequence,
          tier: row.tier,
          payload: row.payload,
        })),
        {
          bindDefs: {
            restore_id: {
              type: oracle.DB_TYPE_VARCHAR,
              maxSize: 128,
            },
            sequence_no: { type: oracle.DB_TYPE_NUMBER },
            tier: { type: oracle.DB_TYPE_NUMBER },
            payload: { type: oracle.DB_TYPE_CLOB },
          },
        },
      );
      await connection.commit?.();
      return sequence + rows.length;
    } catch (error) {
      if (connection.rollback) {
        try {
          await connection.rollback();
        } catch {
          // Rollback is best effort after the primary append failure.
        }
      }
      throw error;
    } finally {
      await connection.close?.();
    }
  }

  private async readPage(
    client: PostgresClient | AzureClient | OracleClient,
    id: string,
    lastTier: number,
    lastSequence: number,
  ): Promise<StoredRow[]> {
    const vendor = this.getVendor();
    if (vendor === "postgres") {
      if (!("query" in client)) {
        throw new Error("PostgreSQL restore staging client is unavailable");
      }
      return this.readPostgresPage(client, id, lastTier, lastSequence);
    }
    if (vendor === "azure") {
      if (!("request" in client)) {
        throw new Error("Azure SQL restore staging client is unavailable");
      }
      return this.readAzurePage(client, id, lastTier, lastSequence);
    }
    if (!("execute" in client)) {
      throw new Error("Oracle restore staging client is unavailable");
    }
    return this.readOraclePage(client, id, lastTier, lastSequence);
  }

  private async readPostgresPage(
    client: PostgresClient,
    id: string,
    lastTier: number,
    lastSequence: number,
  ): Promise<StoredRow[]> {
    const result = await client.query(
      `SELECT sequence_no, tier, payload::text AS payload
         FROM system.local_backup_import_records
        WHERE restore_id = $1
          AND (tier > $2 OR (tier = $2 AND sequence_no > $3))
        ORDER BY tier, sequence_no
        LIMIT $4`,
      [id, lastTier, lastSequence, PAGE_SIZE],
    );
    return (result.rows ?? []).map((row) => {
      const parsed = storedRestoreRowSchema.parse(row);
      return {
        sequence: parsed.sequence_no,
        tier: parsed.tier,
        payload: parsed.payload,
      };
    });
  }

  private async readAzurePage(
    client: AzureClient,
    id: string,
    lastTier: number,
    lastSequence: number,
  ): Promise<StoredRow[]> {
    const sql = await loadMssql();
    const request = client.request();
    request.input("restore_id", sql.NVarChar(128), id);
    request.input("last_tier", sql.Int, lastTier);
    request.input("last_sequence", sql.BigInt, lastSequence);
    request.input("page_size", sql.Int, PAGE_SIZE);
    const result = await request.query(`
      SELECT TOP (@page_size) sequence_no, tier, payload
        FROM [system].[local_backup_import_records]
       WHERE restore_id = @restore_id
         AND (tier > @last_tier OR
              (tier = @last_tier AND sequence_no > @last_sequence))
       ORDER BY tier, sequence_no
    `);
    return (result.recordset ?? []).map((row) => {
      const parsed = storedRestoreRowSchema.parse(row);
      return {
        sequence: parsed.sequence_no,
        tier: parsed.tier,
        payload: parsed.payload,
      };
    });
  }

  private async readOraclePage(
    client: OracleClient,
    id: string,
    lastTier: number,
    lastSequence: number,
  ): Promise<StoredRow[]> {
    const result = await client.execute(
      `SELECT sequence_no, tier, payload
         FROM system_local_backup_import_records
        WHERE restore_id = :restore_id
          AND (tier > :last_tier OR (tier = :last_tier AND sequence_no > :last_sequence))
        ORDER BY tier, sequence_no
        FETCH FIRST ${PAGE_SIZE} ROWS ONLY`,
      { restore_id: id, last_tier: lastTier, last_sequence: lastSequence },
      { outFormat: (await loadOracle()).OUT_FORMAT_ARRAY },
    );
    return (result.rows ?? []).map((row) => {
      const parsed = oracleRestoreRowSchema.parse(row);
      return {
        sequence: parsed[0],
        tier: parsed[1],
        payload: parsed[2],
      };
    });
  }

  createSqlStaging(
    id: string,
    client: PostgresClient | AzureClient | OracleClient,
    expectedRecordCount: number,
    expectedSourceRevision: number,
  ): LocalBackupSqlStaging {
    validateRestoreId(id);
    return {
      validate: async (_session, options = {}) => {
        const state: {
          sourceRevision: number | null;
          entityPhase: boolean;
        } = { sourceRevision: null, entityPhase: false };
        const counts: Record<string, number> = {};
        let recordCount = 0;
        let lastTier = -1;
        let lastSequence = -1;
        let rows = await this.readPage(client, id, lastTier, lastSequence);
        while (rows.length > 0) {
          for (const row of rows) {
            const record = this.decodePayload(row.payload);
            this.adapter.validateRecord(record, recordCount, state);
            counts[record.type] = (counts[record.type] ?? 0) + 1;
            await options.onRecord?.(record, recordCount);
            recordCount++;
            lastTier = row.tier;
            lastSequence = row.sequence;
          }
          rows = await this.readPage(client, id, lastTier, lastSequence);
        }
        if (recordCount !== expectedRecordCount) {
          throw new Error(
            `Restore record count mismatch: expected ${expectedRecordCount}, got ${recordCount}`,
          );
        }

        if (state.sourceRevision !== expectedSourceRevision) {
          throw new Error(
            `Restore source revision mismatch: expected ${expectedSourceRevision}, got ${String(state.sourceRevision)}`,
          );
        }

        return { recordCount, sourceRevision: state.sourceRevision, counts };
      },
    };
  }

  async cleanup(id: string): Promise<void> {
    validateRestoreId(id);
    await this.ensureSchema();
    const vendor = this.getVendor();
    if (vendor === "postgres") {
      const pool = await this.postgresPool();
      await pool.query(
        "DELETE FROM system.local_backup_import_records WHERE restore_id = $1",
        [id],
      );
      return;
    }
    if (vendor === "azure") {
      const sql = await loadMssql();
      const pool = await this.azurePool();
      const request = pool.request();
      request.input("restore_id", sql.NVarChar(128), id);
      await request.query(
        "DELETE FROM [system].[local_backup_import_records] WHERE restore_id = @restore_id",
      );
      return;
    }
    const connection = await this.oracleConnection();
    try {
      await connection.execute(
        "DELETE FROM system_local_backup_import_records WHERE restore_id = :1",
        [id],
      );
      await connection.commit?.();
    } finally {
      await connection.close?.();
    }
  }

  async cleanupAll(): Promise<void> {
    await this.ensureSchema();
    const vendor = this.getVendor();
    if (vendor === "postgres") {
      const pool = await this.postgresPool();
      await pool.query("DELETE FROM system.local_backup_import_records");
      return;
    }
    if (vendor === "azure") {
      const pool = await this.azurePool();
      await pool
        .request()
        .query("DELETE FROM [system].[local_backup_import_records]");
      return;
    }
    const connection = await this.oracleConnection();
    try {
      await connection.execute(
        "DELETE FROM system_local_backup_import_records",
      );
      await connection.commit?.();
    } finally {
      await connection.close?.();
    }
  }
}
