import { getLogger } from "@logtape/logtape";
import {
  Kysely,
  PostgresDialect as KyselyPostgresDialect,
  sql,
  type PostgresPool,
  type PostgresPoolClient,
} from "kysely";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import type { Database } from "../../shared/protocol/domain/legacy/database.ts";
import type {
  SqlCommit,
  SqlCommitResult,
} from "../../shared/protocol/src/sqlCommit.ts";
import type {
  IPluginStorage,
  ISqlStorage,
  SqlBackendKind,
  SqlDatabaseSnapshotResult,
  SqlStorageSyncSummary,
  State,
} from "../../shared/storage/src/sqlStorage.ts";
import { AssetCatalogStorage } from "./domains/assetCatalog.ts";
import { AuthorNoteStorage } from "./domains/authorNote.ts";
import { BranchStorage } from "./domains/branch.ts";
import { CharacterStorage } from "./domains/character.ts";
import { GroupStorage } from "./domains/group.ts";
import { ChatStorage } from "./domains/chat.ts";
import { ChatReaders } from "./domains/chatReaders.ts";
import { ColdStorage } from "./domains/coldStorage.ts";
import { LorebookStorage } from "./domains/lorebook.ts";
import { MessageStorage } from "./domains/message.ts";
import { ModuleStorage } from "./domains/module.ts";
import { PersonaStorage } from "./domains/persona.ts";
import { PluginStorage } from "./domains/plugin.ts";
import { PluginCustomStorage } from "./domains/pluginCustomStorage.ts";
import { PresetStorage } from "./domains/preset.ts";
import { PromptStorage } from "./domains/prompt.ts";
import { RestoreStorage } from "./domains/restore.ts";
import { ScriptStorage } from "./domains/script.ts";
import { SettingStorage } from "./domains/setting.ts";
import type { PostgresDomainContext } from "./domains/shared.ts";
import {
  RevisionStorage,
  StatsStorage,
  TableStorage,
} from "./domains/system.ts";
import {
  bindCharacterDomain,
  bindChatDomain,
  bindGroupDomain,
  bindMessageDomain,
  bindModuleDomain,
  bindPersonaDomain,
  bindPresetDomain,
  bindSettingDomain,
} from "../../shared/storage/src/bindDomains.ts";
import {
  bindAuthorNoteDomain,
  bindBranchDomain,
  bindLorebookDomain,
  bindPluginCustomStorageDomain,
  bindPluginDomain,
  bindPromptDomain,
  bindScriptDomain,
} from "../../shared/storage/src/bindExtraDomains.ts";
import type { PostgresDatabase } from "./type.ts";
import { runAttributesFallbackMigration } from "./migrations/attributesFallback.ts";
import * as commitUtils from "./utils/commit.ts";
import * as restoreUtils from "./utils/restore.ts";

const POSTGRES_DIR = path.dirname(fileURLToPath(import.meta.url));
const POSTGRES_SCHEMA_VERSION = 4;
const RELATIONAL_SCHEMA_LAYOUT = "relational-schema-v3";

/**
 * Root logger for the PostgreSQL driver; namespace loggers hang under it.
 * PostgreSQL 드라이버 루트 로거. 네임스페이스 로거가 이 아래에 붙는다.
 */
const driverLog = getLogger(["haejeok", "storage", "postgres"]);

export type PostgresStorageContract = PostgresStorage;

/** Minimal injectable pool for character statement execution. 캐릭터 쿼리 실행용 최소 주입 풀 인터페이스. */
type PoolLike = {
  connect(): Promise<PostgresPoolClient>;
  end(): Promise<void>;
  options?: object;
};

export class PostgresStorage implements ISqlStorage {
  db: Kysely<PostgresDatabase>;

  readonly backendKind: SqlBackendKind = "node";

  private enabled = false;
  private currentRevision = 0;
  private initPromise: Promise<boolean> | null = null;
  private readonly hasConnection: boolean;
  private restoreNamespace: ReturnType<
    typeof restoreUtils.createPostgresRestore
  > | null = null;

  private readonly domainContext: PostgresDomainContext;
  readonly table: ISqlStorage["table"];
  readonly stats: ISqlStorage["stats"];
  readonly revision: ISqlStorage["revision"];
  readonly chat: ISqlStorage["chat"];
  readonly message: ISqlStorage["message"];
  readonly branch: ISqlStorage["branch"];
  readonly plugin: IPluginStorage;
  readonly character: ISqlStorage["character"];
  readonly group: ISqlStorage["group"];
  readonly authorNote: ISqlStorage["authorNote"];
  readonly persona: ISqlStorage["persona"];
  readonly preset: ISqlStorage["preset"];
  readonly lorebook: ISqlStorage["lorebook"];
  readonly module: ISqlStorage["module"];
  readonly prompt: ISqlStorage["prompt"];
  readonly script: ISqlStorage["script"];
  readonly pluginCustomStorage: ISqlStorage["pluginCustomStorage"];
  readonly setting: ISqlStorage["setting"];
  readonly coldStorage: ISqlStorage["coldStorage"];
  readonly restore: ISqlStorage["restore"];
  readonly assetCatalog: ISqlStorage["assetCatalog"];

  constructor(
    connectionString: string,
    poolMax = 10,
    options?: {
      pool?: PoolLike;
    },
  ) {
    this.hasConnection =
      Boolean(options?.pool) ||
      (typeof connectionString === "string" &&
        connectionString.trim().length > 0);
    this.db = this.createDatabase(connectionString, poolMax, options?.pool);

    const getDb = () => this.db;
    this.domainContext = {
      get db() {
        return getDb();
      },
      setCurrentRevision: (revision: number) => this.setCurrentRevision(revision),
    };

    const chatReaders = new ChatReaders(this.domainContext);
    this.table = new TableStorage(this.domainContext);
    this.stats = new StatsStorage(this.domainContext);
    this.revision = new RevisionStorage(this.domainContext);
    this.chat = bindChatDomain(new ChatStorage(this.domainContext, chatReaders));
    this.message = bindMessageDomain(new MessageStorage(this.domainContext));
    this.branch = bindBranchDomain(new BranchStorage(this.domainContext));
    this.plugin = bindPluginDomain(new PluginStorage(this.domainContext));
    this.character = bindCharacterDomain(new CharacterStorage(this.domainContext));
    this.group = bindGroupDomain(new GroupStorage(this.domainContext));
    this.authorNote = bindAuthorNoteDomain(new AuthorNoteStorage(this.domainContext));
    this.persona = bindPersonaDomain(new PersonaStorage(this.domainContext));
    this.preset = bindPresetDomain(new PresetStorage(this.domainContext));
    this.lorebook = bindLorebookDomain(new LorebookStorage(this.domainContext));
    this.module = bindModuleDomain(new ModuleStorage(this.domainContext));
    this.prompt = bindPromptDomain(new PromptStorage(this.domainContext));
    this.script = bindScriptDomain(new ScriptStorage(this.domainContext));
    this.pluginCustomStorage = bindPluginCustomStorageDomain(
      new PluginCustomStorage(this.domainContext),
    );
    this.setting = bindSettingDomain(new SettingStorage(this.domainContext));
    this.coldStorage = new ColdStorage(this.domainContext);
    this.restore = new RestoreStorage(() => this.restoreOps());
    this.assetCatalog = new AssetCatalogStorage(this.domainContext);
  }

  /**
   * Lazily creates restore queue operations using the instance's Kysely handle.
   * 인스턴스의 Kysely 핸들을 사용해 복원 큐 작업을 지연 생성한다.
   */
  private restoreOps() {
    this.restoreNamespace ??= restoreUtils.createPostgresRestore(
      this.db,
      () => this,
    );
    return this.restoreNamespace;
  }

  private setCurrentRevision = (revision: number): void => {
    if (Number.isFinite(revision) && revision >= 0) {
      this.currentRevision = revision;
    }
  };

  private createDatabase(
    connectionString: string,
    poolMax: number,
    injected?: PoolLike,
  ) {
    const pool = injected ?? new Pool({ max: poolMax, connectionString });
    const pgPool: PostgresPool = {
      connect: () => pool.connect(),
      end: () => pool.end(),
      options: pool.options ?? {},
    };
    return new Kysely<PostgresDatabase>({
      dialect: new KyselyPostgresDialect({ pool: pgPool }),
    });
  }

  /**
   * Releases backend resources before reload or shutdown.
   * 리로드나 종료 전에 백엔드 리소스를 해제한다.
   */
  async close(): Promise<void> {
    const startedAt = Date.now();
    driverLog.debug("close start");
    this.enabled = false;
    this.initPromise = null;
    await this.db.destroy();
    driverLog.debug("close done", { ms: Date.now() - startedAt });
  }

  /**
   * Returns whether the storage backend is enabled.
   * 저장소 백엔드 활성화 여부를 반환한다.
   */
  isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * Returns the cached storage revision number.
   * 캐시된 저장소 리비전 번호를 반환한다.
   */
  private readCachedRevision(): number {
    return this.currentRevision;
  }

  /**
   * Returns the current storage revision.
   * 현재 저장소 리비전을 반환한다.
   */
  getRevision(): number {
    return this.readCachedRevision();
  }

  /**
   * Reads authoritative metadata for initial loading and consistency checks.
   * 초기 로드와 일관성 검증을 위한 기준 메타데이터를 읽는다.
   */
  async getState(): Promise<State> {
    const startedAt = Date.now();
    driverLog.debug("getState start");
    const row = await this.db
      .selectFrom("system.storage_meta")
      .select(["revision", "initialized"])
      .where("singleton", "=", true)
      .executeTakeFirstOrThrow();

    const revision = Number(row.revision || 0);
    this.setCurrentRevision(revision);
    driverLog.debug("getState done", {
      revision,
      initialized: Boolean(row.initialized),
      ms: Date.now() - startedAt,
    });
    return {
      revision,
      initialized: Boolean(row.initialized),
    };
  }

  /** Applies `schema.sql` and verifies the stored schema version/layout. `schema.sql`을 적용하고 스키마 버전·레이아웃을 검증한다. */
  private async initSchema() {
    const schemaSql = await fs.readFile(
      path.join(POSTGRES_DIR, "schema.sql"),
      "utf8",
    );
    await sql.raw(schemaSql).execute(this.db);

    const meta = await this.db
      .selectFrom("system.storage_meta")
      .select(["schema_version", "schema_layout", "revision"])
      .where("singleton", "=", true)
      .executeTakeFirstOrThrow();

    if (
      Number(meta.schema_version) !== POSTGRES_SCHEMA_VERSION ||
      meta.schema_layout !== RELATIONAL_SCHEMA_LAYOUT
    ) {
      throw new Error(
        `Unsupported PostgreSQL schema ${meta.schema_version}/${meta.schema_layout}; ` +
          `expected ${POSTGRES_SCHEMA_VERSION}/${RELATIONAL_SCHEMA_LAYOUT}.`,
      );
    }
    driverLog.debug("init schema checked", {
      schemaVersion: Number(meta.schema_version),
      schemaLayout: meta.schema_layout,
    });
    return meta;
  }

  /** Creates the `last_message_time` trigger and function if missing. `last_message_time` 트리거와 함수가 없으면 생성한다. */
  private async initMessageTrigger(): Promise<void> {
    const existingTrigger = await sql`
      SELECT 1 FROM pg_trigger
      WHERE tgrelid = 'chat.messages'::regclass
        AND tgname = 'messages_last_message_time_after_insert'
        AND NOT tgisinternal
    `.execute(this.db);

    if (existingTrigger.rows.length === 0) {
      await sql`
        UPDATE chat.chats AS ch
        SET last_message_time = (
          SELECT m.sent_time
          FROM chat.messages AS m
          WHERE m.chat_id = ch.id
          ORDER BY m.position DESC, m.sent_time DESC NULLS LAST, m.id DESC
          LIMIT 1
        ),
        updated_at = NOW()
      `.execute(this.db);
      driverLog.debug("init messages trigger created");
    }

    const lastMessageTimeSql = await fs.readFile(
      path.join(POSTGRES_DIR, "last-message-time.sql"),
      "utf8",
    );
    await sql.raw(lastMessageTimeSql).execute(this.db);
  }

  /**
   * Initializes the backend (opens DB, applies schema, connects).
   * 백엔드를 초기화한다(DB 연결, 스키마 적용).
   */
  async init(): Promise<boolean> {
    if (this.enabled) return true;
    if (!this.hasConnection) return false;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      const startedAt = Date.now();
      driverLog.debug("init start");
      const meta = await this.initSchema();
      await this.initMessageTrigger();
      await runAttributesFallbackMigration(this.db);
      this.setCurrentRevision(Number(meta.revision || 0));
      this.enabled = true;
      driverLog.debug("init done", {
        revision: this.currentRevision,
        ms: Date.now() - startedAt,
      });
      return true;
    })().finally(() => {
      this.initPromise = null;
    });

    return this.initPromise;
  }

  /**
   * Returns a summary of synchronized storage records and revision.
   * 동기화된 저장소 레코드와 리비전 요약을 반환한다.
   */
  async getStorageSyncSummary(): Promise<SqlStorageSyncSummary | null> {
    const startedAt = Date.now();
    driverLog.debug("getStorageSyncSummary start");
    const result = await sql<{
      revision: string;
      initialized: boolean;
      settings_count: string;
      characters_count: string;
      chats_count: string;
      messages_count: string;
    }>`
      SELECT meta.revision,
             meta.initialized,
             (SELECT COUNT(*)::bigint FROM system.settings) AS settings_count,
             (SELECT COUNT(*)::bigint FROM character.characters) AS characters_count,
             (SELECT COUNT(*)::bigint FROM chat.chats) AS chats_count,
             (SELECT COUNT(*)::bigint FROM chat.messages) AS messages_count
      FROM system.storage_meta meta
      WHERE meta.singleton = TRUE
    `.execute(this.db);

    if (result.rows.length === 0) {
      driverLog.debug("getStorageSyncSummary done", {
        found: false,
        ms: Date.now() - startedAt,
      });
      return null;
    }
    const row = result.rows[0];

    const revision = Number(row.revision || 0);
    this.setCurrentRevision(revision);
    const settings = Number(row.settings_count || 0);
    const characters = Number(row.characters_count || 0);
    const chats = Number(row.chats_count || 0);
    const messages = Number(row.messages_count || 0);

    const summary: SqlStorageSyncSummary = {
      revision,
      initialized: Boolean(row.initialized),
      records: {
        settings,
        characters,
        chats,
        messages,
        total: settings + characters + chats + messages,
      },
    };
    driverLog.debug("getStorageSyncSummary done", {
      ...summary,
      ms: Date.now() - startedAt,
    });
    return summary;
  }

  /**
   * Exports an aggregate database snapshot.
   * 전체 데이터베이스 스냅샷을 내보낸다.
   */
  async exportSnapshot(): Promise<SqlDatabaseSnapshotResult | null> {
    const startedAt = Date.now();
    driverLog.debug("exportSnapshot start");
    const snapshot = await commitUtils.exportDatabaseSnapshot(this.db);
    if (snapshot) {
      this.setCurrentRevision(snapshot.revision);
    }
    driverLog.debug("exportSnapshot done", {
      found: Boolean(snapshot),
      revision: snapshot?.revision ?? null,
      ms: Date.now() - startedAt,
    });
    return snapshot;
  }

  /**
   * Commits atomic storage mutations.
   * 원자적 저장소 변경을 커밋한다.
   */
  async commit(commit: SqlCommit): Promise<SqlCommitResult> {
    const startedAt = Date.now();
    driverLog.debug("commit start", {
      baseRevision: commit.baseRevision,
      action: commit.action ?? null,
      replaceAll: commit.replaceAll ?? false,
      characters: commit.characters.length,
      chats: commit.chats.length,
      messages: commit.messages.length,
    });
    const result = await commitUtils.commitChanges(
      this.db,
      commit,
      this.setCurrentRevision,
    );
    driverLog.debug("commit done", {
      revision: result.revision,
      ms: Date.now() - startedAt,
    });
    return result;
  }

  /**
   * Replaces database contents entirely from a snapshot.
   * 스냅샷으로 데이터베이스 전체 내용을 교체한다.
   */
  async replace(
    database: Database,
    onProgress?: (status: string, progress?: number) => void,
  ): Promise<boolean> {
    const startedAt = Date.now();
    driverLog.debug("replace start");
    const replaced = await commitUtils.replaceDatabase(
      this.db,
      database,
      onProgress,
      this.setCurrentRevision,
    );
    driverLog.debug("replace done", {
      replaced,
      ms: Date.now() - startedAt,
    });
    return replaced;
  }
}
