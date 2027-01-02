import * as m from "src/paraglide/messages";
import { alertError, alertInput, waitAlert } from "../../gui/alert";
import {
  createNodeSqlStorage,
  type NodeSqlStorage,
} from "../sql/nodeSqlAdmin";
import { NodeS3Storage } from "@risuai/storage-remote/nodeS3Storage";
import { RemoteAssetClient } from "@risuai/storage-remote/remoteAssetClient";
import { RemoteAuthIdentity } from "@risuai/storage-remote/remoteAuthIdentity";
import { RemoteAuthController } from "@risuai/storage-remote/remoteAuthController";
import { RemoteStorageSyncClient } from "@risuai/storage-remote/remoteStorageSyncClient";
import { RemoteSyncAssetReader } from "@risuai/storage-remote/remoteSyncAssetReader";
import { RemoteLocalBackupClient } from "@risuai/storage-remote/remoteLocalBackupClient";
import {
  RemoteComputeClient,
  type NodeVectorCacheStats,
  type NodeVectorCacheClearResult,
} from "@risuai/storage-remote/remoteComputeClient";
import {
  RemoteBulkAssetClient,
  type NodeStorageBulkReadHandlers,
  type NodeStorageBulkReadProgress,
  type NodeStorageBulkWriteProgress,
} from "@risuai/storage-remote/remoteBulkAssetClient";
import {
  createSameOriginNodeApiClient,
  type NodeApiClient,
  type NodeStorageSyncAssetChunkResult,
  type NodeStorageSyncAssetManifestEntry,
  type NodeStorageSyncAssetPlan,
  type NodeStorageSyncFinalizePreflight,
  type NodeStorageSyncFinalizeResult,
  type NodeStorageSyncSqlPlan,
  type NodeStorageSyncSqlPlanInput,
  type NodeStorageSyncSqlValidation,
  type NodeStorageSyncSession,
  type NodeStorageSyncSummary,
  type StorageSyncDirection,
} from "@risuai/storage-remote/nodeApiClient";
import type { FetchTransport } from "../../../api/transport";
import { getNodeClientSessionId } from "../../network/nodeClientSession";
import type { AssetStorageTarget } from "../../../../shared/protocol/storageConfig.ts";
import type {
  NodeChatContinuationDecision,
  NodeChatContinuationRequest,
  NodeChatGenerationPlan,
  NodeChatPlanRequest,
} from "../../../../shared/protocol/chatExecutor.ts";
import type {
  NodeProviderCapabilities,
  NodeProviderExecutionRequest,
  NodeProviderExecutionResult,
  NodeProviderTransportRequest,
  NodeProviderTransportResult,
} from "../../../../shared/protocol/providerExecution.ts";
import type {
  LoreMatchBatchRequest,
  LoreMatchBatchResponse,
  LoreResolveRequest,
  LoreResolveResponse,
  TokenizerEncoding,
  VectorIndexDescriptor,
  VectorIndexEntry,
  VectorIndexSearchResult,
  VectorIndexStatusResponse,
  VectorSearchMetric,
} from "../../../../shared/protocol/compute.ts";

export {
  type AssetStorageTarget,
  type NodeS3ServerConfig,
  type NodeS3ServerConfigUpdate,
  type NodeS3Stats,
  type NodeS3TestResult,
  type NodeS3MigrationResult,
  type NodeS3RollbackResult,
  type NodeS3ThumbnailsResult,
  type NodeS3ProgressEvent,
  type NodeStorageAssetItem,
  type NodeStorageAssetDetails,
  type NodeStorageSummary,
} from "@risuai/storage-remote/nodeS3Storage";

export type {
  NodeStorageBulkReadHandlers,
  NodeStorageBulkReadProgress,
  NodeStorageBulkWriteProgress,
} from "@risuai/storage-remote/remoteBulkAssetClient";

export type {
  NodeVectorCacheStats,
  NodeVectorCacheClearResult,
} from "@risuai/storage-remote/remoteComputeClient";

/**
 * Resolves the raw URL string from a fetch input value.
 * fetch 입력 값에서 원시 URL 문자열을 해석함.
 */
function resolveRawRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

/**
 * Converts an absolute or relative request URL into a node API path.
 * 절대 또는 상대 요청 URL을 노드 API 경로로 변환함.
 */
function toStorageRequestPath(rawUrl: string): string {
  if (rawUrl.startsWith("http://") || rawUrl.startsWith("https://")) {
    const parsed = new URL(rawUrl);
    return `${parsed.pathname}${parsed.search}`;
  }
  if (rawUrl.startsWith("/")) return rawUrl;
  return `/${rawUrl}`;
}

/**
 * Builds the node storage transport that attaches the current auth headers.
 * 현재 인증 헤더를 첨부하는 노드 저장소 전송 계층을 만듦.
 */
function createNodeStorageTransport(
  apiClient: NodeApiClient,
  getAuth: () => Promise<string>,
): FetchTransport {
  return async (input, init) => {
    const auth = await getAuth();
    const path = toStorageRequestPath(resolveRawRequestUrl(input));
    const inheritedHeaders =
      input instanceof Request ? input.headers : undefined;
    const headers = new Headers(init?.headers ?? inheritedHeaders);
    if (!headers.has("risu-auth")) headers.set("risu-auth", auth);
    if (!headers.has("authorization")) {
      headers.set("authorization", `Bearer ${auth}`);
    }
    if (!headers.has("x-risu-client-id")) {
      headers.set("x-risu-client-id", getNodeClientSessionId());
    }
    return await apiClient.request(path, { ...init, headers });
  };
}

export class NodeStorage {
  readonly sql: NodeSqlStorage;
  readonly s3: NodeS3Storage;
  readonly backup: RemoteLocalBackupClient;
  private readonly assetClient: RemoteAssetClient;
  private readonly authIdentity: RemoteAuthIdentity;
  private readonly authController: RemoteAuthController;
  private readonly syncClient!: RemoteStorageSyncClient;
  private readonly computeClient: RemoteComputeClient;
  private readonly bulkAssetClient: RemoteBulkAssetClient;
  private readonly syncAssetReader: RemoteSyncAssetReader;

  constructor(
    readonly apiClient: NodeApiClient = createSameOriginNodeApiClient(),
  ) {
    const getAuth = () => this.getCachedAuth();
    this.authIdentity = new RemoteAuthIdentity(apiClient);
    this.authController = new RemoteAuthController(
      apiClient,
      this.authIdentity,
      {
        createAuth: () => this.createAuth(),
        requestPassword: (reason) =>
          alertInput(
            reason === "set-password"
              ? m.setNodePassword()
              : m.inputNodePassword(),
          ),
        reportError: async (message, waitForDismissal) => {
          void alertError(message);
          if (waitForDismissal) await waitAlert();
        },
      },
    );
    // The node server requires the current auth token on every request, so the
    // transport resolves it per call instead of capturing one at construction.
    // The base comes from the API client so a remote profile reaches its own
    // server instead of the page origin. The server reads the token from the
    // `risu-auth` header only, while the generic HTTP transport attaches it as
    // a bearer authorization header, so this wrapper adds the header the server
    // actually checks; without it every storage RPC fails and startup loops.
    // 노드 서버는 모든 요청에 현재 인증 토큰을 요구하므로, 전송 계층이 생성 시점의
    // 토큰을 붙잡지 않고 호출마다 해석함. 베이스는 API 클라이언트에서 가져오므로,
    // 원격 프로필은 페이지 출처가 아니라 자신의 서버로 요청함. 서버는 토큰을
    // `risu-auth` 헤더에서만 읽는데, 일반 HTTP 전송 계층은 이를 bearer
    // authorization 헤더로 붙이므로, 이 래퍼가 서버가 실제로 검사하는 헤더를
    // 추가함. 없으면 모든 저장소 RPC가 실패하고 시작 과정이 루프에 빠짐.
    const storageTransport = createNodeStorageTransport(apiClient, getAuth);
    this.sql = createNodeSqlStorage(
      storageTransport,
      apiClient,
      getAuth,
      getNodeClientSessionId(),
    );
    this.s3 = new NodeS3Storage(getAuth, apiClient);
    this.backup = new RemoteLocalBackupClient(
      apiClient,
      getAuth,
      getNodeClientSessionId(),
    );
    this.assetClient = new RemoteAssetClient(apiClient, () =>
      this.getCachedAuth(),
    );
    this.computeClient = new RemoteComputeClient(apiClient, () =>
      this.getCachedAuth(),
    );
    this.bulkAssetClient = new RemoteBulkAssetClient(apiClient, () =>
      this.getCachedAuth(),
    );
    this.syncAssetReader = new RemoteSyncAssetReader(
      apiClient,
      () => this.getCachedAuth(),
      this.s3,
    );
  }

  async createAuth(): Promise<string> {
    return await this.authIdentity.createAuth();
  }

  get authChecked(): boolean {
    return this.authController.authChecked;
  }

  set authChecked(value: boolean) {
    this.authController.authChecked = value;
  }

  private get authValidatedAt(): number {
    return this.authController.authValidatedAt;
  }

  private set authValidatedAt(value: number) {
    this.authController.authValidatedAt = value;
  }

  private async ensureAuthFresh(): Promise<void> {
    await this.authController.ensureFresh();
  }

  async getCachedAuth(): Promise<string> {
    return await this.authController.getCachedAuth();
  }

  async getDirectUrl(
    key: string,
    options?: {
      thumbnail?: boolean;
      size?: "thumb" | "display" | "full";
      width?: number;
      height?: number;
      target?: AssetStorageTarget;
    },
  ): Promise<string> {
    return await this.assetClient.getDirectUrl(key, options);
  }

  async getProxyAuth() {
    await this.ensureAuthFresh();
    const auth = await this.createAuth();
    if (typeof localStorage !== "undefined") {
      localStorage.setItem("risuauth", auth);
    }

    return auth;
  }

  async getNodeProviderCapabilities(
    abortSignal?: AbortSignal | null,
  ): Promise<NodeProviderCapabilities> {
    return await this.computeClient.getNodeProviderCapabilities(abortSignal);
  }

  async executeChatProvider(
    request: NodeProviderExecutionRequest,
    abortSignal?: AbortSignal | null,
  ): Promise<NodeProviderExecutionResult> {
    return await this.computeClient.executeChatProvider(request, abortSignal);
  }

  async executeChatProviderTransport(
    request: NodeProviderTransportRequest,
    abortSignal?: AbortSignal | null,
  ): Promise<NodeProviderTransportResult> {
    return await this.computeClient.executeChatProviderTransport(
      request,
      abortSignal,
    );
  }

  async planChatContinuation(
    request: NodeChatContinuationRequest,
  ): Promise<NodeChatContinuationDecision> {
    return await this.computeClient.planChatContinuation(request);
  }

  async planChatGeneration(
    request: NodeChatPlanRequest,
  ): Promise<NodeChatGenerationPlan> {
    return await this.computeClient.planChatGeneration(request);
  }

  async tokenizeCountBatch(
    texts: string[],
    encoding: TokenizerEncoding,
  ): Promise<number[]> {
    return await this.computeClient.tokenizeCountBatch(texts, encoding);
  }

  async loreMatchBatch(
    payload: LoreMatchBatchRequest,
  ): Promise<LoreMatchBatchResponse["results"]> {
    return await this.computeClient.loreMatchBatch(payload);
  }

  async loreResolve(payload: LoreResolveRequest): Promise<LoreResolveResponse> {
    return await this.computeClient.loreResolve(payload);
  }

  async vectorIndexStatus(
    indexId: string,
    descriptors?: VectorIndexDescriptor[],
    revision?: string,
  ): Promise<VectorIndexStatusResponse> {
    return await this.computeClient.vectorIndexStatus(
      indexId,
      descriptors,
      revision,
    );
  }

  async vectorIndexUpsert(
    indexId: string,
    entries: VectorIndexEntry[],
  ): Promise<void> {
    await this.computeClient.vectorIndexUpsert(indexId, entries);
  }

  async vectorIndexSearch(
    indexId: string,
    queries: number[][],
    metric: VectorSearchMetric = "cosine",
    topK?: number,
  ): Promise<VectorIndexSearchResult> {
    return await this.computeClient.vectorIndexSearch(
      indexId,
      queries,
      metric,
      topK,
    );
  }

  async vectorCacheStats(): Promise<NodeVectorCacheStats> {
    return await this.computeClient.vectorCacheStats();
  }

  async clearVectorCache(): Promise<NodeVectorCacheClearResult> {
    return await this.computeClient.clearVectorCache();
  }

  async startHypaMemorySession(
    request: object,
  ): Promise<
    Awaited<ReturnType<RemoteComputeClient["startHypaMemorySession"]>>
  > {
    return await this.computeClient.startHypaMemorySession(request);
  }

  async continueHypaMemorySession(
    sessionId: string,
    actionId: string,
    value: Parameters<RemoteComputeClient["continueHypaMemorySession"]>[2],
  ): Promise<
    Awaited<ReturnType<RemoteComputeClient["continueHypaMemorySession"]>>
  > {
    return await this.computeClient.continueHypaMemorySession(
      sessionId,
      actionId,
      value,
    );
  }

  async cancelHypaMemorySession(sessionId: string): Promise<void> {
    await this.computeClient.cancelHypaMemorySession(sessionId);
  }

  // async getKeyPair(): Promise<RemoteAuthKeyPair> {
  //   return await this.authIdentity.getKeyPair();
  // }

  async setItem(key: string, value: Uint8Array) {
    await this.assetClient.setItem(key, value);
    await this.bulkAssetClient.invalidateCache([key]);
  }

  async setItems(
    items: ReadonlyMap<string, Uint8Array>,
    onProgress?: (progress: NodeStorageBulkWriteProgress) => void,
  ): Promise<void> {
    await this.bulkAssetClient.setItems(items, onProgress);
  }

  async getItemWithMetadata(
    key: string,
    options?: {
      thumbnail?: boolean;
      size?: "thumb" | "display" | "full";
      width?: number;
      height?: number;
      target?: AssetStorageTarget;
    },
  ): Promise<{ data: Buffer; contentType: string } | null> {
    const result = await this.assetClient.getItemWithMetadata(key, options);
    return result
      ? { data: Buffer.from(result.data), contentType: result.contentType }
      : null;
  }

  async getItem(
    key: string,
    options?: {
      thumbnail?: boolean;
      size?: "thumb" | "display" | "full";
      width?: number;
      height?: number;
      target?: AssetStorageTarget;
    },
  ): Promise<Buffer | null> {
    const result = await this.getItemWithMetadata(key, options);
    return result?.data ?? null;
  }

  async getItemFromBrowserCache(
    key: string,
    options?: { thumbnail?: boolean; target?: AssetStorageTarget },
  ): Promise<Buffer | null> {
    const data = await this.assetClient.getItemFromBrowserCache(key, options);
    return data ? Buffer.from(data) : null;
  }

  async getItems(
    keys: string[],
    onProgress?: (progress: NodeStorageBulkReadProgress) => void,
    options?: {
      thumbnail?: boolean;
      size?: "thumb" | "display" | "full";
      width?: number;
      height?: number;
    },
  ): Promise<Map<string, Buffer>> {
    const items = await this.bulkAssetClient.getItems(
      keys,
      onProgress,
      options,
    );
    return new Map([...items].map(([key, value]) => [key, Buffer.from(value)]));
  }

  async streamItems(
    keys: string[],
    handlers: NodeStorageBulkReadHandlers,
    onProgress?: (progress: NodeStorageBulkReadProgress) => void,
    options?: {
      thumbnail?: boolean;
      prefix?: string;
      size?: "thumb" | "display" | "full";
      width?: number;
      height?: number;
    },
  ): Promise<void> {
    await this.bulkAssetClient.streamItems(keys, handlers, onProgress, options);
  }

  async listSyncAssetKeys(prefix = "assets/"): Promise<string[]> {
    return await this.syncAssetReader.listKeys(prefix);
  }

  async getSyncAssetSize(key: string): Promise<number> {
    return await this.syncAssetReader.getSize(key);
  }

  async readSyncAssetChunk(
    key: string,
    offset: number,
    length: number,
  ): Promise<Uint8Array> {
    return await this.syncAssetReader.readChunk(key, offset, length);
  }

  async keys(prefix = ""): Promise<string[]> {
    return await this.assetClient.keys(prefix);
  }

  async removeItem(key: string | string[]) {
    await this.assetClient.removeItem(key);
    await this.bulkAssetClient.invalidateCache(
      Array.isArray(key) ? key : [key],
    );
  }

  private async authorizeKey(password: string): Promise<void> {
    await this.authController.authorizeKey(password);
  }

  getStorageSyncServerOrigin(): string {
    return this.syncClient.serverOrigin;
  }

  async getStorageSyncSummary(
    signal?: AbortSignal,
  ): Promise<NodeStorageSyncSummary> {
    return await this.syncClient.getSummary(signal);
  }

  async createStorageSyncSession(
    options: {
      direction: StorageSyncDirection;
      expectedRevision: number;
      peerRevision?: number | null;
    },
    signal?: AbortSignal,
  ): Promise<NodeStorageSyncSession> {
    return await this.syncClient.createSession(options, signal);
  }

  async getStorageSyncSession(
    id: string,
    signal?: AbortSignal,
  ): Promise<NodeStorageSyncSession> {
    return await this.syncClient.getSession(id, signal);
  }

  async planStorageSyncAssets(
    id: string,
    assets: NodeStorageSyncAssetManifestEntry[],
    signal?: AbortSignal,
  ): Promise<NodeStorageSyncAssetPlan> {
    return await this.syncClient.planAssets(id, assets, signal);
  }

  async getStorageSyncAssetPlan(
    id: string,
    signal?: AbortSignal,
  ): Promise<NodeStorageSyncAssetPlan> {
    return await this.syncClient.getAssetPlan(id, signal);
  }

  async uploadStorageSyncAssetChunk(
    ...args: [
      id: string,
      assetId: string,
      offset: number,
      data: Uint8Array,
      signal?: AbortSignal,
    ]
  ): Promise<NodeStorageSyncAssetChunkResult> {
    const [id, assetId, offset, data, signal] = args;
    return await this.syncClient.uploadAssetChunk(
      { id, assetId, offset, data },
      signal,
    );
  }

  async planStorageSyncSql(
    id: string,
    plan: NodeStorageSyncSqlPlanInput,
    signal?: AbortSignal,
  ): Promise<NodeStorageSyncSqlPlan> {
    return await this.syncClient.planSql(id, plan, signal);
  }

  async getStorageSyncSqlPlan(
    id: string,
    signal?: AbortSignal,
  ): Promise<NodeStorageSyncSqlPlan> {
    return await this.syncClient.getSqlPlan(id, signal);
  }

  async uploadStorageSyncSqlChunk(
    id: string,
    offset: number,
    data: Uint8Array,
    signal?: AbortSignal,
  ): Promise<NodeStorageSyncSqlPlan> {
    return await this.syncClient.uploadSqlChunk(
      { id, offset, data },
      signal,
    );
  }

  async validateStorageSyncSql(
    id: string,
    signal?: AbortSignal,
  ): Promise<NodeStorageSyncSqlValidation> {
    return await this.syncClient.validateSql(id, signal);
  }

  async preflightStorageSyncFinalize(
    id: string,
    signal?: AbortSignal,
  ): Promise<NodeStorageSyncFinalizePreflight> {
    return await this.syncClient.preflightFinalize(id, signal);
  }

  async finalizeStorageSync(
    id: string,
    signal?: AbortSignal,
  ): Promise<NodeStorageSyncFinalizeResult> {
    return await this.syncClient.finalize(id, signal);
  }

  async cancelStorageSyncSession(id: string): Promise<void> {
    await this.syncClient.cancelSession(id);
  }

  async connectWithPassword(password: string): Promise<void> {
    await this.authController.connectWithPassword(password);
  }

  private async checkAuth(force = false): Promise<void> {
    await this.authController.checkAuth(force);
  }

  listItem = this.keys;
}

const sharedNodeStorage = new NodeStorage();

export async function getNodeServerProxyAuth() {
  try {
    const { getActiveStorageRuntime } =
      await import("../runtime/activeStorageRuntime");
    const storage = getActiveStorageRuntime().assets.realStorage;
    if (storage instanceof NodeStorage) return await storage.getProxyAuth();
  } catch {
    // Some early Node-only callers run before the active runtime is installed.
  }
  return await sharedNodeStorage.getProxyAuth();
}
