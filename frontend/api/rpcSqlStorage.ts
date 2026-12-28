//TODO Files requiring code review
import type { z } from "zod";
import type { Database } from "../../shared/protocol/domain/legacy/database.ts";
import type { SettingFields } from "../../shared/protocol/domain/setting.ts";
import type { SqlCommit, SqlCommitResult } from "../../shared/protocol/src/sqlCommit.ts";
import type {
  IPluginStorage,
  ISqlStorage,
  SqlBackendKind,
  SqlDatabaseSnapshotResult,
  SqlStorageSyncSummary,
  State,
} from "../../shared/storage/src/sqlStorage.ts";
import type { JsonObject } from "../../shared/protocol/json.ts";
import { parseJsonObject } from "../../shared/protocol/jsonValue.ts";
import {
  booleanSchema,
  decodeDatabaseSnapshotResult,
  sqlCommitResultSchema,
  stateSchema,
  storageSyncSummarySchema,
  toShallowJsonObject,
} from "./rpc/wireSchemas.ts";
import type { FetchTransport } from "./transport.ts";
import type {
  StorageRpcSocketTransport,
  StorageRpcWireArg,
} from "./storageRpcWebSocket.ts";
import type { RpcDomainContext } from "./rpc/domainContext.ts";
import { HttpRpcSender } from "./rpc/httpRpcSender.ts";
import {
  RecordFieldBatchReader,
  type RecordDomain,
} from "./rpc/recordFieldReader.ts";
import { ReadCoalescer } from "./rpc/readCoalescer.ts";
import { RpcExecutor } from "./rpc/rpcExecutor.ts";
import { SettingBatchReader } from "./rpc/settingBatchReader.ts";
import {
  createAuthorNoteDomain,
  createCharacterDomain,
  createChatDomain,
  createGroupDomain,
  createModuleDomain,
  createPersonaDomain,
  createPresetDomain,
  createSettingDomain,
} from "./rpc/recordDomains.ts";
import {
  createAssetCatalogDomain,
  createBranchDomain,
  createColdStorageDomain,
  createLorebookDomain,
  createMessageDomain,
  createPluginCustomStorageDomain,
  createPluginDomain,
  createPromptDomain,
  createRestoreDomain,
  createRevisionDomain,
  createScriptDomain,
  createStatsDomain,
  createTableDomain,
} from "./rpc/systemDomains.ts";

/**
 * Transport-agnostic {@link ISqlStorage} client that communicates with any
 * `BackendApiRouter` (Dedicated Web Worker, external Node server, or Tauri
 * loopback server) over the unified `/api/v1/storage/rpc` HTTP contract.
 * 통합된 `/api/v1/storage/rpc` HTTP 계약으로 임의의 `BackendApiRouter`(전용 Web
 * Worker, 외부 Node 서버, 또는 Tauri 루프백 서버)와 통신하는 전송 계층 비의존
 * {@link ISqlStorage} 클라이언트.
 */
export class RpcSqlStorage implements ISqlStorage {
  readonly backendKind: SqlBackendKind;
  private readonly executor: RpcExecutor;
  private readonly coalescer: ReadCoalescer;
  private readonly settingReader: SettingBatchReader;
  private readonly recordReader: RecordFieldBatchReader;
  private readonly wsTransport?: StorageRpcSocketTransport;
  private readonly onClose?: () => void;
  private readonly context: RpcDomainContext;
  private enabled = false;
  private currentRevision = 0;

  table: ISqlStorage["table"];
  stats: ISqlStorage["stats"];
  revision: ISqlStorage["revision"];
  character: ISqlStorage["character"];
  group: ISqlStorage["group"];
  chat: ISqlStorage["chat"];
  message: ISqlStorage["message"];
  branch: ISqlStorage["branch"];
  readonly plugin: IPluginStorage;
  authorNote: ISqlStorage["authorNote"];
  persona: ISqlStorage["persona"];
  preset: ISqlStorage["preset"];
  lorebook: ISqlStorage["lorebook"];
  module: ISqlStorage["module"];
  prompt: ISqlStorage["prompt"];
  script: ISqlStorage["script"];
  pluginCustomStorage: ISqlStorage["pluginCustomStorage"];
  setting: ISqlStorage["setting"];
  coldStorage: ISqlStorage["coldStorage"];
  restore: ISqlStorage["restore"];
  assetCatalog: ISqlStorage["assetCatalog"];

  /**
   * Creates an {@link RpcSqlStorage} client backed by the given {@link FetchTransport}.
   * 지정된 {@link FetchTransport}에 기반한 {@link RpcSqlStorage} 클라이언트를 생성함.
   *
   * @param transport - HTTP or Web Worker fetch transport. HTTP 또는 Web Worker fetch 전송 계층.
   * @param backendKind - Backend kind reported to the frontend. 프론트엔드에 보고할 백엔드 종류.
   * @param onClose - Optional teardown callback (e.g. terminating a Web Worker). 선택적 정리 콜백(예: Web Worker 종료).
   * @param wsTransport - Optional WebSocket transport for RPC multiplexing. RPC 멀티플렉싱용 선택적 WebSocket 전송 계층.
   */
  constructor(
    transport: FetchTransport,
    backendKind: SqlBackendKind = "web-sqlite",
    onClose?: () => void,
    wsTransport?: StorageRpcSocketTransport,
  ) {
    this.backendKind = backendKind;
    this.onClose = onClose;
    this.wsTransport = wsTransport;
    this.coalescer = new ReadCoalescer();
    this.recordReader = new RecordFieldBatchReader(async (domain, id, fields) => {
      const raw = await this.rpcRaw(domain, "read", [id, ...fields]);
      return raw === undefined ? undefined : toShallowJsonObject(raw);
    });
    this.settingReader = new SettingBatchReader(async (keys) => {
      const raw = await this.rpcRaw("setting", "getMany", [keys]);
      return parseJsonObject(raw) ?? {};
    });
    this.executor = new RpcExecutor({
      http: new HttpRpcSender(transport),
      wsTransport,
      coalescer: this.coalescer,
      recordReader: this.recordReader,
      invalidateReadCache: (domain, changedKey) =>
        this.invalidateReadCache(domain, changedKey),
      evictDomainReadsOnly: (root) => this.coalescer.evictDomain(root),
    });
    this.context = this.buildContext();
    this.table = createTableDomain(this.context);
    this.stats = createStatsDomain(this.context);
    this.revision = createRevisionDomain(this.context);
    this.character = createCharacterDomain(this.context);
    this.group = createGroupDomain(this.context);
    this.chat = createChatDomain(this.context);
    this.message = createMessageDomain(this.context);
    this.branch = createBranchDomain(this.context);
    this.plugin = createPluginDomain(this.context);
    this.authorNote = createAuthorNoteDomain(this.context);
    this.persona = createPersonaDomain(this.context);
    this.preset = createPresetDomain(this.context);
    this.lorebook = createLorebookDomain(this.context);
    this.module = createModuleDomain(this.context);
    this.prompt = createPromptDomain(this.context);
    this.script = createScriptDomain(this.context);
    this.pluginCustomStorage = createPluginCustomStorageDomain(this.context);
    this.setting = createSettingDomain(this.context);
    this.coldStorage = createColdStorageDomain(this.context);
    this.restore = createRestoreDomain(this.context);
    this.assetCatalog = createAssetCatalogDomain(this.context);
  }

  /**
   * Builds the shared RPC context handed to every domain factory.
   * 모든 도메인 팩토리에 전달되는 공유 RPC 컨텍스트를 생성함.
   */
  private buildContext(): RpcDomainContext {
    return {
      rpc: <T>(
        domain: string,
        method: string,
        schema: z.ZodType<T>,
        args?: StorageRpcWireArg[],
      ): Promise<T> => this.rpc(domain, method, schema, args),
      rpcVoid: (
        domain: string,
        method: string,
        args?: StorageRpcWireArg[],
      ): Promise<void> => this.rpcVoid(domain, method, args),
      rpcRaw: (
        domain: string,
        method: string,
        args?: StorageRpcWireArg[],
      ): Promise<unknown> => this.rpcRaw(domain, method, args),
      readSettingsBatched: <K extends keyof SettingFields>(
        keys: readonly K[],
      ): Promise<Partial<Pick<SettingFields, K>>> =>
        this.readSettingsBatched(keys),
      readRecordFields: (
        domain: RecordDomain,
        id: string,
        keys: readonly string[],
      ): Promise<JsonObject> => this.readRecordFieldsBatched(domain, id, keys),
      forgetSetting: (key: string) => {
        this.settingReader.forget(key);
      },
      noteRevision: (revision: number) => {
        this.currentRevision = revision;
      },
    };
  }

  /**
   * Disables internal read-cache storage for domains already cached by an
   * outer storage facade (such as `StorageReadCacheContext`) so values are
   * never retained twice in memory while keeping RPC batching and in-flight
   * deduplication active.
   * 상위 저장소 파사드(`StorageReadCacheContext` 등)가 이미 캐시하는 도메인에
   * 대해 내부 읽기 캐시 저장을 비활성화하여 RPC 배치와 진행 중 중복 제거는
   * 유지하면서 메모리에 값이 이중 보관되지 않도록 함.
   *
   * @param domains - Root domain names owned by the outer cache. 상위 캐시가 담당하는 루트 도메인 이름 집합.
   */
  setExternallyCachedDomains(domains: ReadonlySet<string>): void {
    this.coalescer.setUncachedDomains(domains);
    this.recordReader.setUncachedDomains(domains);
    this.settingReader.setCachingEnabled(!domains.has("setting"));
  }

  /**
   * Returns current entry counts across the RPC client's internal read caches.
   * RPC 클라이언트 내부 읽기 캐시들의 현재 항목 수를 반환함.
   *
   * @returns Entry counts for coalescer, record field, and setting caches.
   * 코얼레서, 레코드 필드, 설정 캐시의 항목 수.
   */
  getInternalCacheEntryCounts(): {
    coalescer: number;
    recordFields: number;
    settings: number;
  } {
    return {
      coalescer: this.coalescer.getCachedEntryCount(),
      recordFields: this.recordReader.getCachedEntryCount(),
      settings: this.settingReader.getCachedEntryCount(),
    };
  }

  /**
   * Invalidates short-lived read coalescing entries for a storage domain (or all domains when omitted).
   * When `domain` is `"setting"` and `changedKey` is provided, only that setting key is evicted
   * so unrelated cached settings remain warm.
   *
   * 지정한 저장소 도메인(생략 시 전체 도메인)의 단기 읽기 병합 항목을 무효화함.
   * `domain`이 `"setting"`이고 `changedKey`가 주어지면 해당 설정 키만 제거하여
   * 관련 없는 캐시된 설정을 그대로 유지함.
   *
   * @param domain - Optional root domain name to invalidate. 무효화할 루트 도메인 이름.
   * @param changedKey - Optional single setting key to evict instead of clearing all settings. 전체 설정을 비우는 대신 제거할 단일 설정 키.
   */
  invalidateReadCache(domain?: string, changedKey?: string): void {
    if (!domain) {
      this.coalescer.invalidateAll();
      this.settingReader.clearAll();
      this.recordReader.clearCache();
      return;
    }
    const root = domain.split(".")[0];
    if (root === "message" || root === "branch") {
      this.coalescer.evictMessageReads();
    }
    if (root === "setting") {
      if (changedKey) {
        this.settingReader.forget(changedKey);
      } else {
        this.settingReader.clearAll();
      }
    }
    if (root === "character" && changedKey === "lastInteraction") {
      this.coalescer.evictDomain("character");
      this.coalescer.evictDomain("group");
      this.recordReader.removeDomainField("character", "lastInteraction");
      this.recordReader.removeDomainField("group", "lastInteraction");
      return;
    }
    this.coalescer.evictDomain(root);
    this.recordReader.invalidateDomain(root);
  }

  /**
   * Batches concurrent `setting.get` and `setting.getMany` calls into a single
   * `setting.getMany` RPC per turn while keeping lightweight scalar keys
   * coalesced by key (never caching heavy deferred payloads) and deduplicating
   * overlapping in-flight reads for the same key.
   *
   * 동시 발생하는 `setting.get`과 `setting.getMany` 호출을 턴당 단일
   * `setting.getMany` RPC로 병합하며, 대용량 지연 페이로드를 제외한 경량 설정
   * 키만 키 단위로 코얼레싱하고 동일 키의 진행 중 조회를 중복 제거함.
   *
   * @param keys - Setting keys to read. 읽을 설정 키 목록.
   * @returns Partial map of found keys to their values. 조회된 키-값 부분 맵.
   */
  private readSettingsBatched<K extends keyof SettingFields>(
    keys: readonly K[],
  ): Promise<Partial<Pick<SettingFields, K>>> {
    return this.settingReader.readBatched(keys);
  }

  /**
   * Coalesces concurrent `character.read` or `chat.read` calls targeting the
   * same record ID within a single microtask into one RPC requesting the union
   * of their columns, then slices each caller's requested keys.
   *
   * 단일 마이크로태스크 내에서 동일 레코드 ID를 대상으로 발생하는 동시
   * `character.read` 또는 `chat.read` 호출을 컬럼 합집합 단일 RPC로 병합한 뒤
   * 각 호출자가 요청한 키만 잘라 반환함.
   *
   * @param domain - Target record domain (`"character"` or `"chat"`). 대상 레코드 도메인(`"character"` 또는 `"chat"`).
   * @param id - Record identifier. 레코드 식별자.
   * @param keys - Requested field names. 요청한 필드 이름 목록.
   * @returns Partial record containing only the requested keys. 요청한 키만 담은 부분 레코드.
   */
  private readRecordFieldsBatched(
    domain: RecordDomain,
    id: string,
    keys: readonly string[],
  ): Promise<JsonObject> {
    return this.recordReader.readFields(domain, id, keys);
  }

  /**
   * Invokes one storage RPC through the executor and validates the result with
   * `schema`.
   * 실행기를 통해 하나의 저장소 RPC를 호출하고 스키마로 결과를 검증함.
   */
  private async rpc<T>(
    domain: string,
    method: string,
    schema: z.ZodType<T>,
    args: StorageRpcWireArg[] = [],
  ): Promise<T> {
    return schema.parse(await this.executor.call(domain, method, args));
  }

  /**
   * Invokes one storage RPC through the executor, discarding its return value.
   * 실행기를 통해 하나의 저장소 RPC를 호출하고 반환값을 무시함.
   */
  private async rpcVoid(
    domain: string,
    method: string,
    args: StorageRpcWireArg[] = [],
  ): Promise<void> {
    await this.executor.call(domain, method, args);
  }

  /**
   * Invokes one storage RPC through the executor and returns the raw decoded
   * wire value.
   * 실행기를 통해 하나의 저장소 RPC를 호출하고 원시 디코딩 와이어 값을 반환함.
   */
  private rpcRaw(
    domain: string,
    method: string,
    args: StorageRpcWireArg[] = [],
  ): Promise<unknown> {
    return this.executor.call(domain, method, args);
  }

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

  getRevision(): number {
    return this.readCachedRevision();
  }

  async getState(): Promise<State> {
    const state = await this.rpc("root", "getState", stateSchema);
    this.currentRevision = state.revision;
    return state;
  }

  async init(): Promise<boolean> {
    if (this.enabled) return true;
    const ok = await this.rpc("root", "init", booleanSchema);
    if (ok) {
      await this.getState();
      this.enabled = true;
    }
    return ok;
  }

  async close(): Promise<void> {
    this.enabled = false;
    this.wsTransport?.close();
    await this.rpcVoid("root", "close").catch(() => {});
    this.onClose?.();
  }

  async getStorageSyncSummary(): Promise<SqlStorageSyncSummary | null> {
    const summary = await this.rpc(
      "root",
      "getStorageSyncSummary",
      storageSyncSummarySchema,
    );
    if (summary) this.currentRevision = summary.revision;
    return summary;
  }

  async exportSnapshot(): Promise<SqlDatabaseSnapshotResult | null> {
    const snap = decodeDatabaseSnapshotResult(
      await this.rpcRaw("root", "exportSnapshot"),
    );
    if (snap) this.currentRevision = snap.revision;
    return snap;
  }

  async commit(commit: SqlCommit): Promise<SqlCommitResult> {
    const res = await this.rpc("root", "commit", sqlCommitResultSchema, [
      commit,
    ]);
    this.currentRevision = res.revision;
    return res;
  }

  async replace(
    database: Database,
    onProgress?: (status: string, progress?: number) => void,
  ): Promise<boolean> {
    onProgress?.("Replacing database...", 0.1);
    const ok = await this.rpc("root", "replace", booleanSchema, [database]);
    await this.getState();
    onProgress?.("Database replacement complete", 1);
    return ok;
  }
}
