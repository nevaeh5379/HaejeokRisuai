//TODO Files requiring code review
import type { z } from "zod";
import type { Database } from "../../shared/protocol/domain/legacy/database.ts";
import type { SqlCommit, SqlCommitResult } from "../../shared/protocol/src/sqlCommit.ts";
import type {
  StorageRpcCallArgs,
  StorageRpcDomain,
  StorageRpcMethod,
  StorageRpcResult,
} from "../../shared/protocol/src/storageRpc.ts";
import type {
  IPluginStorage,
  ISqlStorage,
  SqlBackendKind,
  SqlDatabaseSnapshotResult,
  SqlStorageSyncSummary,
  State,
} from "../../shared/storage/src/sqlStorage.ts";
import {
  booleanSchema,
  decodeDatabaseSnapshotResult,
  sqlCommitResultSchema,
  stateSchema,
  storageSyncSummarySchema,
} from "./rpc/wireSchemas.ts";
import type { FetchTransport } from "./transport.ts";
import type { StorageRpcSocketTransport } from "./storageRpcWebSocket.ts";
import type { RpcDomainContext } from "./rpc/domainContext.ts";
import { HttpRpcSender } from "./rpc/httpRpcSender.ts";
import { ReadCoalescer } from "./rpc/readCoalescer.ts";
import { RpcExecutor } from "./rpc/rpcExecutor.ts";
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
    this.executor = new RpcExecutor({
      http: new HttpRpcSender(transport),
      wsTransport,
      coalescer: this.coalescer,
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
      rpc: <
        D extends StorageRpcDomain,
        M extends StorageRpcMethod<D>,
        T,
      >(
        domain: D,
        method: M,
        schema: z.ZodType<T>,
        ...args: StorageRpcCallArgs<D, M>
      ): Promise<T> => this.rpc(domain, method, schema, ...args),
      rpcVoid: <
        D extends StorageRpcDomain,
        M extends StorageRpcMethod<D>,
      >(
        domain: D,
        method: M,
        ...args: StorageRpcCallArgs<D, M>
      ): Promise<void> => this.rpcVoid(domain, method, ...args),
      rpcRaw: <
        D extends StorageRpcDomain,
        M extends StorageRpcMethod<D>,
      >(
        domain: D,
        method: M,
        ...args: StorageRpcCallArgs<D, M>
      ): Promise<StorageRpcResult> => this.rpcRaw(domain, method, ...args),
      noteRevision: (revision: number) => {
        this.currentRevision = revision;
      },
    };
  }

  /**
   * Invokes one storage RPC through the executor and validates the result with
   * `schema`.
   * 실행기를 통해 하나의 저장소 RPC를 호출하고 스키마로 결과를 검증함.
   */
  private async rpc<
    D extends StorageRpcDomain,
    M extends StorageRpcMethod<D>,
    T,
  >(
    domain: D,
    method: M,
    schema: z.ZodType<T>,
    ...args: StorageRpcCallArgs<D, M>
  ): Promise<T> {
    return schema.parse(await this.executor.call(domain, method, ...args));
  }

  /**
   * Invokes one storage RPC through the executor, discarding its return value.
   * 실행기를 통해 하나의 저장소 RPC를 호출하고 반환값을 무시함.
   */
  private async rpcVoid<
    D extends StorageRpcDomain,
    M extends StorageRpcMethod<D>,
  >(
    domain: D,
    method: M,
    ...args: StorageRpcCallArgs<D, M>
  ): Promise<void> {
    await this.executor.call(domain, method, ...args);
  }

  /**
   * Invokes one storage RPC through the executor and returns the raw decoded
   * wire value.
   * 실행기를 통해 하나의 저장소 RPC를 호출하고 원시 디코딩 와이어 값을 반환함.
   */
  private rpcRaw<
    D extends StorageRpcDomain,
    M extends StorageRpcMethod<D>,
  >(
    domain: D,
    method: M,
    ...args: StorageRpcCallArgs<D, M>
  ): Promise<StorageRpcResult> {
    return this.executor.call(domain, method, ...args);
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
    try {
      await this.rpcVoid("root", "close");
    } catch {
      // Ignore transport failures while closing the storage backend.
      // 저장소 백엔드를 닫는 동안의 전송 실패는 무시함.
    }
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
