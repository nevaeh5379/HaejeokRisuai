//TODO Files requiring code review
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
import type { JsonObject, JsonValue } from "../../shared/protocol/json.ts";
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
 * {@link ISqlStorage} 클라이언트입니다.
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
   * 지정된 {@link FetchTransport}에 기반한 {@link RpcSqlStorage} 클라이언트를 생성합니다.
   *
   * @param transport - HTTP or Web Worker fetch transport. HTTP 또는 Web Worker fetch 전송 계층입니다.
   * @param backendKind - Backend kind reported to the frontend. 프론트엔드에 보고할 백엔드 종류입니다.
   * @param onClose - Optional teardown callback (e.g. terminating a Web Worker). 선택적 정리 콜백(예: Web Worker 종료)입니다.
   * @param wsTransport - Optional WebSocket transport for RPC multiplexing. RPC 멀티플렉싱용 선택적 WebSocket 전송 계층입니다.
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
    this.recordReader = new RecordFieldBatchReader((domain, id, fields) =>
      this.rpc<JsonValue | undefined>(domain, "read", [id, ...fields]),
    );
    this.settingReader = new SettingBatchReader((keys) =>
      this.rpc<JsonObject>("setting", "getMany", [keys]),
    );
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
   * 모든 도메인 팩토리에 전달되는 공유 RPC 컨텍스트를 생성합니다.
   */
  private buildContext(): RpcDomainContext {
    return {
      rpc: <T>(
        domain: string,
        method: string,
        args?: StorageRpcWireArg[],
      ): Promise<T> => this.rpc<T>(domain, method, args),
      readSettingsBatched: <K extends keyof SettingFields>(
        keys: readonly K[],
      ): Promise<Partial<Pick<SettingFields, K>>> =>
        this.readSettingsBatched(keys),
      readRecordFields: <T extends object>(
        domain: RecordDomain,
        id: string,
        keys: readonly string[],
      ): Promise<T> => this.readRecordFieldsBatched<T>(domain, id, keys),
      forgetSetting: (key: string) => {
        this.settingReader.forget(key);
      },
      noteRevision: (revision: number) => {
        this.currentRevision = revision;
      },
    };
  }

  /**
   * Invalidates short-lived read coalescing entries for a storage domain (or all domains when omitted).
   * When `domain` is `"setting"` and `changedKey` is provided, only that setting key is evicted
   * so unrelated cached settings remain warm.
   *
   * 지정한 저장소 도메인(생략 시 전체 도메인)의 단기 읽기 병합 항목을 무효화합니다.
   * `domain`이 `"setting"`이고 `changedKey`가 주어지면 해당 설정 키만 제거하여
   * 관련 없는 캐시된 설정을 그대로 유지합니다.
   *
   * @param domain - Optional root domain name to invalidate. 무효화할 루트 도메인 이름입니다.
   * @param changedKey - Optional single setting key to evict instead of clearing all settings. 전체 설정을 비우는 대신 제거할 단일 설정 키입니다.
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
   * 키만 키 단위로 코얼레싱하고 동일 키의 진행 중 조회를 중복 제거합니다.
   *
   * @param keys - Setting keys to read. 읽을 설정 키 목록입니다.
   * @returns Partial map of found keys to their values. 조회된 키-값 부분 맵입니다.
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
   * 각 호출자가 요청한 키만 잘라 반환합니다.
   *
   * @param domain - Target record domain (`"character"` or `"chat"`). 대상 레코드 도메인(`"character"` 또는 `"chat"`)입니다.
   * @param id - Record identifier. 레코드 식별자입니다.
   * @param keys - Requested field names. 요청한 필드 이름 목록입니다.
   * @returns Partial record containing only the requested keys. 요청한 키만 담은 부분 레코드입니다.
   */
  private readRecordFieldsBatched<T extends object>(
    domain: RecordDomain,
    id: string,
    keys: readonly string[],
  ): Promise<T> {
    return this.recordReader.readFields<T>(domain, id, keys);
  }

  /**
   * Invokes one storage RPC through the executor (coalescing, WebSocket, and
   * HTTP batch routing).
   * 실행기를 통해 하나의 저장소 RPC를 호출합니다(병합, WebSocket, HTTP 배치
   * 라우팅).
   *
   * @param domain - Target storage domain. 대상 저장소 도메인입니다.
   * @param method - Target method name. 대상 메서드 이름입니다.
   * @param args - Raw wire arguments. 원시 와이어 인수입니다.
   * @returns Decoded RPC result projected to `T`. `T`로 투영된 복원된 RPC 결과입니다.
   */
  private async rpc<T>(
    domain: string,
    method: string,
    args: StorageRpcWireArg[] = [],
  ): Promise<T> {
    return this.executor.call<T>(domain, method, args);
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  getRevision(): number {
    return this.currentRevision;
  }

  async getState(): Promise<State> {
    const state = await this.rpc<State>("root", "getState");
    this.currentRevision = state.revision;
    return state;
  }

  async init(): Promise<boolean> {
    if (this.enabled) return true;
    const ok = await this.rpc<boolean>("root", "init");
    if (ok) {
      await this.getState();
      this.enabled = true;
    }
    return ok;
  }

  async close(): Promise<void> {
    this.enabled = false;
    this.wsTransport?.close();
    await this.rpc<void>("root", "close").catch(() => {});
    this.onClose?.();
  }

  async getStorageSyncSummary(): Promise<SqlStorageSyncSummary | null> {
    const summary = await this.rpc<SqlStorageSyncSummary | null>(
      "root",
      "getStorageSyncSummary",
    );
    if (summary) this.currentRevision = summary.revision;
    return summary;
  }

  async exportSnapshot(): Promise<SqlDatabaseSnapshotResult | null> {
    const snap = await this.rpc<SqlDatabaseSnapshotResult | null>(
      "root",
      "exportSnapshot",
    );
    if (snap) this.currentRevision = snap.revision;
    return snap;
  }

  async commit(commit: SqlCommit): Promise<SqlCommitResult> {
    const res = await this.rpc<SqlCommitResult>("root", "commit", [commit]);
    this.currentRevision = res.revision;
    return res;
  }

  async replace(
    database: Database,
    onProgress?: (status: string, progress?: number) => void,
  ): Promise<boolean> {
    onProgress?.("Replacing database...", 0.1);
    const ok = await this.rpc<boolean>("root", "replace", [database]);
    await this.getState();
    onProgress?.("Database replacement complete", 1);
    return ok;
  }
}
