import { getLogger } from "@logtape/logtape";
import { sql, type Kysely } from "kysely";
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
import type { ISqliteExecutor } from "./adapters/executor.ts";
import { AssetCatalogStorage } from "./domains/assetCatalog.ts";
import { AuthorNoteStorage } from "./domains/authorNote.ts";
import { BranchStorage } from "./domains/branch.ts";
import { CharacterStorage } from "./domains/character.ts";
import { ChatStorage } from "./domains/chat.ts";
import { ChatReaders } from "./domains/chatReaders.ts";
import { ColdStorage } from "./domains/coldStorage.ts";
import { GroupStorage } from "./domains/group.ts";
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
import type { SqliteDomainContext } from "./domains/shared.ts";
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
import { createSqliteKysely } from "./kysely/kyselyAdapter.ts";
import type { SqliteWriteBatchController } from "./kysely/sqlHelpers.ts";
import type { SqliteDatabase } from "./kysely/type.ts";
import {
  detectAndMigrateSqliteSchema,
  type SqliteMigrationProgress,
  type SqliteMigrationProgressCallback,
} from "./migration/detectAndMigrate.ts";

export type { SqliteMigrationProgress, SqliteMigrationProgressCallback };

/**
 * Optional configuration for {@link SqliteStorage}.
 * {@link SqliteStorage}의 선택적 설정.
 */
export interface SqliteStorageOptions {
  readonly onMigrationProgress?: SqliteMigrationProgressCallback;
}
import * as commitUtils from "./utils/commit.ts";
import * as restoreUtils from "./utils/restore.ts";

/**
 * Root logger for the SQLite driver; namespace loggers hang under it.
 * SQLite 드라이버 루트 로거. 네임스페이스 로거가 이 아래에 붙는다.
 */
const driverLog = getLogger(["haejeok", "storage", "sqlite"]);

/**
 * Normalized Kysely-backed SQLite implementation of {@link ISqlStorage}
 * mirroring PostgreSQL's `relational-schema-v3` (schema version 4, 100 tables
 * using `<schema>__<table>` names inside one SQLite database file).
 * PostgreSQL의 `relational-schema-v3`(스키마 버전 4, 단일 SQLite 파일 내 `<schema>__<table>`
 * 100개 테이블)를 그대로 따르는 정규화 Kysely 기반 SQLite {@link ISqlStorage} 구현체.
 */
export class SqliteStorage implements ISqlStorage {
  readonly db: Kysely<SqliteDatabase>;
  readonly backendKind: SqlBackendKind;

  private readonly executor: ISqliteExecutor;
  private readonly batchController: SqliteWriteBatchController;
  private readonly destroyKysely: () => Promise<void>;
  private readonly onMigrationProgress?: SqliteMigrationProgressCallback;
  private enabled = false;
  private currentRevision = 0;
  private initPromise: Promise<boolean> | null = null;
  private restoreNamespace: ReturnType<
    typeof restoreUtils.createSqliteRestore
  > | null = null;

  private readonly domainContext: SqliteDomainContext;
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
    executor: ISqliteExecutor,
    backendKind: SqlBackendKind = "web-sqlite",
    options?: SqliteStorageOptions,
  ) {
    this.executor = executor;
    this.backendKind = backendKind;
    this.onMigrationProgress = options?.onMigrationProgress;

    const kyselyRuntime = createSqliteKysely(executor);
    this.db = kyselyRuntime.db;
    this.batchController = kyselyRuntime.batchController;
    this.destroyKysely = kyselyRuntime.destroy;

    const getDb = () => this.db;
    const getBatchController = () => this.batchController;
    this.domainContext = {
      get db() {
        return getDb();
      },
      get batchController() {
        return getBatchController();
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
   * Lazily creates restore queue operations bound to the instance's Kysely handle
   * and transaction write-batch controller.
   * 인스턴스의 Kysely 핸들과 트랜잭션 쓰기 배치 컨트롤러에 바인딩된 복원 큐 작업을 지연 생성한다.
   *
   * @returns Restore queue namespace operations. 복원 큐 네임스페이스 작업 객체.
   */
  private restoreOps() {
    this.restoreNamespace ??= restoreUtils.createSqliteRestore(
      this.db,
      () => this,
      this.batchController,
    );
    return this.restoreNamespace;
  }

  /**
   * Updates the cached storage revision when given a valid non-negative number.
   * 유효한 0 이상의 숫자가 전달되면 캐시된 저장소 리비전을 갱신한다.
   *
   * @param revision - Storage revision number. 저장소 리비전 번호.
   */
  private setCurrentRevision = (revision: number): void => {
    if (Number.isFinite(revision) && revision >= 0) {
      this.currentRevision = revision;
    }
  };

  /**
   * Releases Kysely and underlying SQLite executor resources.
   * Kysely 및 하위 SQLite 실행기 리소스를 해제한다.
   */
  readonly close = async (): Promise<void> => {
    const startedAt = Date.now();
    driverLog.debug("close start");
    this.enabled = false;
    this.initPromise = null;
    await this.destroyKysely();
    driverLog.debug("close done", { ms: Date.now() - startedAt });
  };

  /**
   * Returns whether the storage backend has completed initialization.
   * 저장소 백엔드가 초기화를 완료했는지 반환한다.
   *
   * @returns `true` once initialized. 초기화 완료 후 `true`.
   */
  readonly isEnabled = (): boolean => {
    return this.enabled;
  };

  /**
   * Returns the cached storage revision number.
   * 캐시된 저장소 리비전 번호를 반환한다.
   *
   * @returns Cached revision number. 캐시된 리비전 번호.
   */
  readonly getRevision = (): number => {
    return this.currentRevision;
  };

  /**
   * Reads authoritative metadata (`revision` and `initialized`) from `system.storage_meta`.
   * `system.storage_meta`에서 기준 메타데이터(`revision`, `initialized`)를 읽는다.
   *
   * @returns Current storage state. 현재 저장소 상태.
   */
  readonly getState = async (): Promise<State> => {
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
  };

  /**
   * Detects the existing SQLite schema layout, runs streaming auto-migration from
   * legacy `relational-schema-v3` (`system_storage_meta`) or `sqlite-relational-v1`
   * (`storage_meta`) when present, verifies schema metadata, and loads initial state.
   * 기존 SQLite 스키마 레이아웃을 감지하고, 구버전 `relational-schema-v3`(`system_storage_meta`)
   * 또는 `sqlite-relational-v1`(`storage_meta`)이 존재하면 스트리밍 자동 마이그레이션을 수행한 뒤
   * 스키마 메타데이터를 검증하고 초기 상태를 로드한다.
   *
   * @returns `true` once the database is ready. 데이터베이스가 준비되면 `true`.
   */
  readonly init = async (): Promise<boolean> => {
    if (this.enabled) return true;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      const startedAt = Date.now();
      driverLog.debug("init start");
      await detectAndMigrateSqliteSchema(
        this.executor,
        this.db,
        this.batchController,
        this.onMigrationProgress,
      );
      await this.getState();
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
  };

  /**
   * Returns a lightweight summary of synchronized record counts and revision.
   * 동기화된 저장소 레코드 수와 리비전의 경량 요약을 반환한다.
   *
   * @returns Storage sync summary, or `null` if metadata is absent. 저장소 동기화 요약, 메타데이터가 없으면 `null`.
   */
  readonly getStorageSyncSummary =
    async (): Promise<SqlStorageSyncSummary | null> => {
    const startedAt = Date.now();
    driverLog.debug("getStorageSyncSummary start");
    const result = await sql<{
      revision: number | string;
      initialized: number | boolean;
      settings_count: number | string;
      characters_count: number | string;
      chats_count: number | string;
      messages_count: number | string;
    }>`
      SELECT meta.revision,
             meta.initialized,
             (SELECT COUNT(*) FROM system__settings) AS settings_count,
             (SELECT COUNT(*) FROM character__characters) AS characters_count,
             (SELECT COUNT(*) FROM chat__chats) AS chats_count,
             (SELECT COUNT(*) FROM chat__messages) AS messages_count
      FROM system__storage_meta AS meta
      WHERE meta.singleton = 1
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
  };

  /**
   * Exports an aggregate database snapshot.
   * 전체 데이터베이스 스냅샷을 내보낸다.
   *
   * @returns Aggregate snapshot result, or `null` if uninitialized. 전체 스냅샷 결과, 미초기화 시 `null`.
   */
  readonly exportSnapshot =
    async (): Promise<SqlDatabaseSnapshotResult | null> => {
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
  };

  /**
   * Commits atomic storage mutations using SQLite transaction write batching.
   * SQLite 트랜잭션 쓰기 배치를 사용해 원자적 저장소 변경을 커밋한다.
   *
   * @param commit - Storage mutation commit payload. 저장소 변경 커밋 페이로드.
   * @returns Commit result with updated revision. 갱신된 리비전을 포함한 커밋 결과.
   */
  readonly commit = async (commit: SqlCommit): Promise<SqlCommitResult> => {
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
      this.batchController,
    );
    driverLog.debug("commit done", {
      revision: result.revision,
      ms: Date.now() - startedAt,
    });
    return result;
  };

  /**
   * Replaces database contents entirely from a snapshot.
   * 스냅샷으로 데이터베이스 전체 내용을 교체한다.
   *
   * @param database - Source database snapshot. 원본 데이터베이스 스냅샷.
   * @param onProgress - Optional progress callback. 선택적 진행률 콜백.
   * @returns `true` once replacement succeeds. 교체 성공 시 `true`.
   */
  readonly replace = async (
    database: Database,
    onProgress?: (status: string, progress?: number) => void,
  ): Promise<boolean> => {
    const startedAt = Date.now();
    driverLog.debug("replace start");
    const replaced = await commitUtils.replaceDatabase(this.db, database, {
      onProgress,
      onRevision: this.setCurrentRevision,
      batchController: this.batchController,
    });
    driverLog.debug("replace done", {
      replaced,
      revision: this.currentRevision,
      ms: Date.now() - startedAt,
    });
    return replaced;
  };
}
