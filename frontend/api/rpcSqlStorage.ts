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
import type { FetchTransport } from "./transport.ts";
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
import {
  createStorageTrpcClient,
  type StorageTrpcClient,
  type StorageTrpcConnection,
  type StorageTrpcWebSocketOptions,
} from "./rpc/trpcClient.ts";

export type { StorageTrpcWebSocketOptions } from "./rpc/trpcClient.ts";

/**
 * Transport-agnostic {@link ISqlStorage} client backed by tRPC over HTTP batching
 * or WebSocket across Web Worker, external Node server, Tauri, and Android.
 * Web Worker·외부 Node 서버·Tauri·Android 전역에서 HTTP 배치 또는 WebSocket 기반
 * tRPC로 통신하는 전송 계층 비의존 {@link ISqlStorage} 클라이언트.
 */
export class RpcSqlStorage implements ISqlStorage {
  readonly backendKind: SqlBackendKind;
  private readonly connection: StorageTrpcConnection;
  private readonly trpc: StorageTrpcClient;
  private readonly onClose?: () => void;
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
   * Creates an {@link RpcSqlStorage} client backed by tRPC.
   * tRPC에 기반한 {@link RpcSqlStorage} 클라이언트를 생성함.
   *
   * @param transport - HTTP or Web Worker fetch transport. HTTP 또는 Web Worker fetch 전송 계층.
   * @param backendKind - Backend kind reported to the frontend. 프론트엔드에 보고할 백엔드 종류.
   * @param onClose - Optional teardown callback (e.g. terminating a Web Worker). 선택적 정리 콜백(예: Web Worker 종료).
   * @param wsOptions - Optional WebSocket tRPC link configuration. 선택적 WebSocket tRPC 링크 설정.
   */
  constructor(
    transport: FetchTransport,
    backendKind: SqlBackendKind = "web-sqlite",
    onClose?: () => void,
    wsOptions?: StorageTrpcWebSocketOptions,
  ) {
    this.backendKind = backendKind;
    this.onClose = onClose;
    this.connection = createStorageTrpcClient(transport, wsOptions);
    this.trpc = this.connection.client;

    const noteRevision = (revision: number): void => {
      this.currentRevision = revision;
    };

    this.table = createTableDomain(this.trpc);
    this.stats = createStatsDomain(this.trpc);
    this.revision = createRevisionDomain(this.trpc, noteRevision);
    this.character = createCharacterDomain(this.trpc);
    this.group = createGroupDomain(this.trpc);
    this.chat = createChatDomain(this.trpc);
    this.message = createMessageDomain(this.trpc);
    this.branch = createBranchDomain(this.trpc);
    this.plugin = createPluginDomain(this.trpc);
    this.authorNote = createAuthorNoteDomain(this.trpc);
    this.persona = createPersonaDomain(this.trpc);
    this.preset = createPresetDomain(this.trpc);
    this.lorebook = createLorebookDomain(this.trpc);
    this.module = createModuleDomain(this.trpc);
    this.prompt = createPromptDomain(this.trpc);
    this.script = createScriptDomain(this.trpc);
    this.pluginCustomStorage = createPluginCustomStorageDomain(this.trpc);
    this.setting = createSettingDomain(this.trpc);
    this.coldStorage = createColdStorageDomain(this.trpc);
    this.restore = createRestoreDomain(this.trpc, noteRevision);
    this.assetCatalog = createAssetCatalogDomain(this.trpc);
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  getRevision(): number {
    return this.currentRevision;
  }

  async getState(): Promise<State> {
    const state = await this.trpc.root.getState.query();
    this.currentRevision = state.revision;
    return state;
  }

  async init(): Promise<boolean> {
    if (this.enabled) return true;
    const ok = await this.trpc.root.init.mutate();
    if (ok) {
      await this.getState();
      this.enabled = true;
    }
    return ok;
  }

  async close(): Promise<void> {
    this.enabled = false;
    this.connection.close();
    try {
      await this.trpc.root.close.mutate();
    } catch {
      // Ignore transport failures while closing the storage backend.
      // 저장소 백엔드를 닫는 동안의 전송 실패는 무시함.
    }
    this.onClose?.();
  }

  async getStorageSyncSummary(): Promise<SqlStorageSyncSummary | null> {
    const summary = await this.trpc.root.getStorageSyncSummary.query();
    if (summary) this.currentRevision = summary.revision;
    return summary;
  }

  async exportSnapshot(): Promise<SqlDatabaseSnapshotResult | null> {
    const snap = await this.trpc.root.exportSnapshot.query();
    if (snap) this.currentRevision = snap.revision;
    return snap;
  }

  async commit(commit: SqlCommit): Promise<SqlCommitResult> {
    const res = await this.trpc.root.commit.mutate(commit);
    this.currentRevision = res.revision;
    return res;
  }

  async replace(
    database: Database,
    onProgress?: (status: string, progress?: number) => void,
  ): Promise<boolean> {
    onProgress?.("Replacing database...", 0.1);
    const ok = await this.trpc.root.replace.mutate(database);
    await this.getState();
    onProgress?.("Database replacement complete", 1);
    return ok;
  }
}
