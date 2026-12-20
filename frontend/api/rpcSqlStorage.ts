//TODO Files requiring code review
import type {
  NodePostgresBotChatStats,
  NodePostgresCharacterSearchResult,
  NodePostgresMessageSearchResult,
  NodePostgresRestorePreview,
  NodePostgresRevision,
  NodePostgresRevisionDetails,
  NodePostgresRevisionDiff,
  NodePostgresTableData,
  NodePostgresTableInfo,
  NodePostgresTokenUsage,
} from "../../shared/protocol/databaseApi.ts";
import {
  AuthorNote,
  type AuthorNoteFields,
  type AuthorNoteUpdate,
} from "../../shared/protocol/domain/authorNote.ts";
import {
  Character,
  type CharacterFields,
  type CharacterUpdate,
} from "../../shared/protocol/domain/character.ts";
import {
  GroupChat,
  type GroupChatFields,
  type GroupChatUpdate,
} from "../../shared/protocol/domain/groupChat.ts";
import {
  Chat,
  type ChatFields,
  type ChatFolder,
  type ChatFolderUpdate,
  type ChatUpdate,
} from "../../shared/protocol/domain/chat.ts";
import type {
  customscript,
  Message,
} from "../../shared/protocol/domain/database.ts";
import type { Database } from "../../shared/protocol/domain/legacy/database.ts";
import type {
  LorebookFields,
  LorebookUpdate,
} from "../../shared/protocol/domain/lorebook.ts";
import {
  Module,
  type ModuleFields,
  type ModuleUpdate,
} from "../../shared/protocol/domain/module.ts";
import {
  Persona,
  type PersonaFields,
  type PersonaUpdate,
} from "../../shared/protocol/domain/persona.ts";
import type {
  PluginMetadata,
  PluginScript,
  PluginStorageValue,
} from "../../shared/protocol/domain/pluginTypes.ts";
import {
  Preset,
  type PresetFields,
  type PresetUpdate,
} from "../../shared/protocol/domain/preset.ts";
import type {
  PromptFields,
  PromptUpdate,
} from "../../shared/protocol/domain/prompt.ts";
import type { SettingFields } from "../../shared/protocol/domain/setting.ts";
import type {
  SqlCommit,
  SqlCommitResult,
} from "../../shared/protocol/src/sqlCommit.ts";
import type {
  IPluginStorage,
  ISqlStorage,
  PluginLoadOptions,
  RecentChat,
  SqlBackendKind,
  SqlCharacterListItem,
  SqlChatListItem,
  SqlChatBranchGraphData,
  SqlChatBranchGraphPage,
  SqlChatBranchSummary,
  SqlCreateChatBranchInput,
  SqlDatabaseSnapshotResult,
  SqlMessagePage,
  RestoreApplyResult,
  RestoreRecord,
  RestoreStagingStatus,
  AssetCatalogInput,
  AssetCatalogPage,
  AssetCatalogState,
  AssetCatalogStats,
  SqlStorageSyncSummary,
  State,
} from "../../shared/storage/src/sqlStorage.ts";
import protocolSettings from "../../shared/protocol/settings.ts";
import type { FetchTransport } from "./transport.ts";
import type { JsonObject, JsonValue } from "../../shared/protocol/json.ts";
import {
  StorageRpcWebSocketDisconnectedError,
  type StorageRpcSocketTransport,
  type StorageRpcWireArg,
} from "./storageRpcWebSocket.ts";

const HEAVY_SETTING_KEYS: ReadonlySet<string> = new Set<string>(
  protocolSettings.DEFERRED_SETTING_KEYS.filter(
    (key) => key !== "customTokenizer",
  ),
);

const SETTING_KEY_CACHE_MAX = 256;
const SETTING_BATCH_CHUNK_SIZE = 256;

const READ_RPC_METHODS: ReadonlySet<string> = new Set([
  "get",
  "getMany",
  "keys",
  "read",
  "readMany",
  "list",
  "listMany",
  "listRecent",
  "count",
  "page",
  "graph",
  "graphPage",
  "messages",
  "getState",
  "max",
  "load",
  "loadAll",
  "state",
  "stats",
  "status",
]);

const COALESCE_DOMAINS: ReadonlySet<string> = new Set([
  "setting",
  "character",
  "group",
  "chat",
  "preset",
  "preset.active",
  "persona",
  "persona.active",
  "module",
  "prompt",
]);

const COALESCE_TTL_MS = 60_000;
const MESSAGE_COALESCE_TTL_MS = 5_000;
const COALESCE_MAX_ENTRIES = 64;
const MESSAGE_COALESCE_MAX_ENTRIES = 4;
const RECORD_FIELD_CACHE_MAX = 16;
const RPC_BATCH_WINDOW_MS = 8;
const RPC_BATCH_MAX_SIZE = 32;
const UNBATCHED_ROOT_METHODS: ReadonlySet<string> = new Set([
  "init",
  "close",
  "commit",
  "replace",
]);

interface PendingHttpBatchItem {
  domain: string;
  method: string;
  encodedArgs: StorageRpcWireArg[];
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
}

interface RpcWirePayload {
  result?: unknown;
  __type?: string;
  entries?: [unknown, unknown][];
  error?: string;
}

interface BatchRpcWireItem extends RpcWirePayload {
  ok?: boolean;
  code?: string;
  status?: number;
}

interface RecordFieldCacheEntry {
  domainRoot: string;
  expiresAt: number;
  fields: Map<string, JsonValue | undefined>;
}

interface CoalescedEntry {
  domainRoot: string;
  expiresAt: number;
  value: unknown;
}

/**
 * Transport-agnostic {@link ISqlStorage} client that communicates with any
 * `BackendApiRouter` (Dedicated Web Worker, external Node server, or Tauri
 * loopback server) over the unified `/api/v1/storage/rpc` HTTP contract.
 */
export class RpcSqlStorage implements ISqlStorage {
  readonly backendKind: SqlBackendKind;
  private readonly transport: FetchTransport;
  private readonly wsTransport?: StorageRpcSocketTransport;
  private readonly onClose?: () => void;
  private enabled = false;
  private currentRevision = 0;
  private readonly inFlightReads = new Map<string, Promise<unknown>>();
  private readonly recentReads = new Map<string, CoalescedEntry>();
  private readonly recentMessageReads = new Map<string, CoalescedEntry>();
  private readonly recordFieldCache = new Map<string, RecordFieldCacheEntry>();
  private readonly settingKeyCache = new Map<string, JsonValue | undefined>();
  private readonly inFlightSettingKeys = new Map<
    string,
    Promise<JsonValue | undefined>
  >();
  private pendingSettingKeys = new Set<string>();
  private pendingSettingResolvers: Array<{
    keys: readonly string[];
    resolve: (result: JsonObject) => void;
    reject: (reason: unknown) => void;
  }> = [];
  private settingBatchScheduled = false;
  private readonly pendingRecordReads = new Map<
    string,
    {
      domain: "character" | "group" | "chat";
      id: string;
      fields: Set<string>;
      waiters: Array<{
        keys: readonly string[];
        resolve: (result: JsonObject) => void;
        reject: (reason: unknown) => void;
      }>;
    }
  >();
  private recordBatchScheduled = false;
  private httpBatchSupported = true;
  private pendingHttpBatch: PendingHttpBatchItem[] = [];
  private httpBatchTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Creates an {@link RpcSqlStorage} client backed by the given {@link FetchTransport}.
   *
   * @param transport - HTTP or Web Worker fetch transport.
   * @param backendKind - Backend kind reported to the frontend.
   * @param onClose - Optional teardown callback (e.g. terminating a Web Worker).
   */
  constructor(
    transport: FetchTransport,
    backendKind: SqlBackendKind = "web-sqlite",
    onClose?: () => void,
    wsTransport?: StorageRpcSocketTransport,
  ) {
    this.transport = transport;
    this.backendKind = backendKind;
    this.onClose = onClose;
    this.wsTransport = wsTransport;
  }

  /**
   * Evicts `recentReads` and `inFlightReads` for a domain without dropping
   * unaffected fields in `recordFieldCache` (used for targeted write-through patches).
   * 대상 레코드의 영향받지 않은 `recordFieldCache` 필드는 유지한 채 지정 도메인의
   * `recentReads`와 `inFlightReads`만 비웁니다(부분 패치 write-through 용도).
   *
   * @param root - Root domain name. 루트 도메인 이름입니다.
   */
  private invalidateDomainRpcReadsOnly(root: string): void {
    for (const [key, entry] of this.recentReads) {
      if (entry.domainRoot === root) {
        this.recentReads.delete(key);
      }
    }
    for (const key of this.inFlightReads.keys()) {
      if (key.startsWith(`${root}.`) || key.startsWith(`${root}:`)) {
        this.inFlightReads.delete(key);
      }
    }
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
      this.inFlightReads.clear();
      this.recentReads.clear();
      this.recentMessageReads.clear();
      this.recordFieldCache.clear();
      this.settingKeyCache.clear();
      this.inFlightSettingKeys.clear();
      return;
    }
    const root = domain.split(".")[0];
    if (root === "message" || root === "branch") {
      this.recentMessageReads.clear();
    }
    if (root === "setting") {
      if (changedKey) {
        this.settingKeyCache.delete(changedKey);
        this.inFlightSettingKeys.delete(changedKey);
      } else {
        this.settingKeyCache.clear();
        this.inFlightSettingKeys.clear();
      }
    }
    for (const [key, entry] of this.recentReads) {
      if (entry.domainRoot === root) {
        this.recentReads.delete(key);
      }
    }
    for (const [key, entry] of this.recordFieldCache) {
      if (entry.domainRoot === root) {
        this.recordFieldCache.delete(key);
      }
    }
    for (const key of this.inFlightReads.keys()) {
      if (key.startsWith(`${root}.`) || key.startsWith(`${root}:`)) {
        this.inFlightReads.delete(key);
      }
    }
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
    if (keys.length === 0) {
      return Promise.resolve({} as Partial<Pick<SettingFields, K>>);
    }

    const result: JsonObject = {};
    const inFlightEntries: Array<[string, Promise<JsonValue | undefined>]> = [];
    const missing: string[] = [];
    for (const key of keys) {
      const k = key as string;
      if (!HEAVY_SETTING_KEYS.has(k) && this.settingKeyCache.has(k)) {
        const cached = this.settingKeyCache.get(k);
        if (cached !== undefined) result[k] = cached;
      } else {
        const existingInFlight = this.inFlightSettingKeys.get(k);
        if (existingInFlight) {
          inFlightEntries.push([k, existingInFlight]);
        } else {
          missing.push(k);
        }
      }
    }

    if (missing.length === 0 && inFlightEntries.length === 0) {
      return Promise.resolve(result as Partial<Pick<SettingFields, K>>);
    }

    const inFlightPromise =
      inFlightEntries.length > 0
        ? Promise.all(
            inFlightEntries.map(async ([k, promise]) => {
              const val = await promise;
              if (val !== undefined) result[k] = val;
            }),
          )
        : Promise.resolve();

    if (missing.length === 0) {
      return inFlightPromise.then(
        () => result as Partial<Pick<SettingFields, K>>,
      );
    }

    const batchPromise = new Promise<void>((resolve, reject) => {
      for (const k of missing) {
        this.pendingSettingKeys.add(k);
      }
      this.pendingSettingResolvers.push({
        keys: missing,
        resolve: (fetched) => {
          for (const k of missing) {
            if (fetched[k] !== undefined) result[k] = fetched[k];
          }
          resolve();
        },
        reject,
      });

      if (!this.settingBatchScheduled) {
        this.settingBatchScheduled = true;
        queueMicrotask(() => {
          void this.flushPendingSettingBatch();
        });
      }
    });

    return Promise.all([inFlightPromise, batchPromise]).then(
      () => result as Partial<Pick<SettingFields, K>>,
    );
  }

  /**
   * Flushes all queued setting keys in chunked `setting.getMany` RPC calls and
   * resolves every waiting caller.
   * 대기 중인 모든 설정 키를 청크 단위 `setting.getMany` RPC로 일괄 조회해
   * 대기 호출자들에게 반환합니다.
   */
  private async flushPendingSettingBatch(): Promise<void> {
    this.settingBatchScheduled = false;
    const keys = [...this.pendingSettingKeys];
    const waiters = this.pendingSettingResolvers;
    this.pendingSettingKeys = new Set();
    this.pendingSettingResolvers = [];

    if (keys.length === 0 || waiters.length === 0) return;

    const registeredPromises = new Map<string, Promise<unknown>>();
    try {
      const combined: JsonObject = {};
      for (let i = 0; i < keys.length; i += SETTING_BATCH_CHUNK_SIZE) {
        const chunk = keys.slice(i, i + SETTING_BATCH_CHUNK_SIZE);
        const chunkPromise = this.executeRpc<JsonObject>(
          "setting",
          "getMany",
          [chunk],
        );
        for (const k of chunk) {
          const keyPromise = chunkPromise.then((partial) => partial?.[k]);
          // Avoid unhandled rejections on per-key derived promises when callers fail.
          void keyPromise.catch(() => {});
          this.inFlightSettingKeys.set(k, keyPromise);
          registeredPromises.set(k, keyPromise);
        }
        const partial = await chunkPromise;
        for (const k of chunk) {
          const val = partial?.[k];
          if (val !== undefined) combined[k] = val;
          const ownPromise = registeredPromises.get(k);
          const stillValid =
            ownPromise !== undefined &&
            this.inFlightSettingKeys.get(k) === ownPromise;
          if (stillValid && !HEAVY_SETTING_KEYS.has(k)) {
            if (
              !this.settingKeyCache.has(k) &&
              this.settingKeyCache.size >= SETTING_KEY_CACHE_MAX
            ) {
              const oldest = this.settingKeyCache.keys().next().value;
              if (oldest !== undefined) this.settingKeyCache.delete(oldest);
            }
            this.settingKeyCache.set(k, val);
          }
        }
      }
      for (const waiter of waiters) {
        waiter.resolve(combined);
      }
    } catch (error) {
      for (const waiter of waiters) {
        waiter.reject(error);
      }
    } finally {
      for (const [k, ownPromise] of registeredPromises) {
        if (this.inFlightSettingKeys.get(k) === ownPromise) {
          this.inFlightSettingKeys.delete(k);
        }
      }
    }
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
    domain: "character" | "group" | "chat",
    id: string,
    keys: readonly string[],
  ): Promise<T> {
    if (keys.length === 0) {
      return Promise.resolve({} as T);
    }

    const batchKey = `${domain}:${id}`;
    const now = Date.now();
    const cachedEntry = this.recordFieldCache.get(batchKey);
    const cachedResult: JsonObject = {};
    const missingKeys: string[] = [];

    if (cachedEntry && cachedEntry.expiresAt > now) {
      for (const key of keys) {
        if (cachedEntry.fields.has(key)) {
          const val = cachedEntry.fields.get(key);
          if (val !== undefined) cachedResult[key] = val;
        } else {
          missingKeys.push(key);
        }
      }
      if (missingKeys.length === 0) {
        return Promise.resolve(cachedResult as T);
      }
    } else {
      if (cachedEntry) this.recordFieldCache.delete(batchKey);
      missingKeys.push(...keys);
    }

    return new Promise<T>((resolve, reject) => {
      let entry = this.pendingRecordReads.get(batchKey);
      if (!entry) {
        entry = {
          domain,
          id,
          fields: new Set<string>(),
          waiters: [],
        };
        this.pendingRecordReads.set(batchKey, entry);
      }
      for (const key of missingKeys) {
        entry.fields.add(key);
      }
      entry.waiters.push({
        keys: missingKeys,
        resolve: (fetched) =>
          resolve({ ...cachedResult, ...fetched } as T),
        reject,
      });

      if (!this.recordBatchScheduled) {
        this.recordBatchScheduled = true;
        queueMicrotask(() => {
          this.flushPendingRecordReads();
        });
      }
    });
  }

  /**
   * Flushes all queued `character.read` / `group.read` / `chat.read` batches as one RPC per
   * `(domain, id)` pair, merges fetched fields into the bounded per-record field cache,
   * and slices each response to the keys requested by each waiter.
   *
   * 대기 중인 `character.read` / `group.read` / `chat.read` 배치를 `(domain, id)` 쌍당 단일
   * RPC로 실행하고, 조회된 필드를 상한이 있는 레코드별 필드 캐시에 병합한 뒤 각 대기자가
   * 요청한 키만 응답에서 추출해 전달합니다.
   */
  private flushPendingRecordReads(): void {
    this.recordBatchScheduled = false;
    const batches = [...this.pendingRecordReads.values()];
    this.pendingRecordReads.clear();

    for (const batch of batches) {
      const mergedFields = [...batch.fields].sort();
      const cacheKey = `${batch.domain}:${batch.id}`;
      void this.rpc<JsonObject>(batch.domain, "read", [
        batch.id,
        ...mergedFields,
      ]).then(
        (fullRecord) => {
          if (fullRecord && typeof fullRecord === "object") {
            let entry = this.recordFieldCache.get(cacheKey);
            const now = Date.now();
            if (!entry || entry.expiresAt <= now) {
              if (!entry && this.recordFieldCache.size >= RECORD_FIELD_CACHE_MAX) {
                const oldest = this.recordFieldCache.keys().next().value;
                if (oldest !== undefined) this.recordFieldCache.delete(oldest);
              }
              entry = {
                domainRoot: batch.domain,
                expiresAt: now + COALESCE_TTL_MS,
                fields: new Map<string, JsonValue | undefined>(),
              };
              this.recordFieldCache.set(cacheKey, entry);
            } else {
              entry.expiresAt = now + COALESCE_TTL_MS;
            }
            for (const key of mergedFields) {
              entry.fields.set(
                key,
                key in fullRecord ? fullRecord[key] : undefined,
              );
            }
          }
          for (const waiter of batch.waiters) {
            const sliced: JsonObject = {};
            if (fullRecord && typeof fullRecord === "object") {
              for (const key of waiter.keys) {
                if (key in fullRecord) {
                  sliced[key] = fullRecord[key];
                }
              }
            }
            waiter.resolve(sliced);
          }
        },
        (error) => {
          for (const waiter of batch.waiters) {
            waiter.reject(error);
          }
        },
      );
    }
  }

  private async rpc<T>(
    domain: string,
    method: string,
    args: StorageRpcWireArg[] = [],
  ): Promise<T> {
    const isRead = READ_RPC_METHODS.has(method);
    const domainRoot = domain.split(".")[0];

    if (!isRead) {
      // Any mutation invalidates coalesced reads for this domain (or all domains on commit/replace).
      const isRecordPatch =
        (domain === "character" || domain === "group" || domain === "chat") &&
        method === "update" &&
        typeof args[0] === "string" &&
        typeof args[1] === "object" &&
        args[1] !== null;

      if (domain === "root" && (method === "commit" || method === "replace")) {
        this.invalidateReadCache();
      } else if (
        domain === "setting" &&
        (method === "set" || method === "delete") &&
        typeof args[0] === "string"
      ) {
        this.invalidateReadCache("setting", args[0]);
      } else if (isRecordPatch) {
        const recordId = args[0] as string;
        const patch = args[1] as JsonObject;
        this.invalidateDomainRpcReadsOnly(domainRoot);
        const entry = this.recordFieldCache.get(`${domain}:${recordId}`);
        if (entry) {
          for (const key of Object.keys(patch)) {
            entry.fields.delete(key);
          }
        }
        return this.executeRpc<T>(domain, method, args).then((result) => {
          const current = this.recordFieldCache.get(`${domain}:${recordId}`);
          if (current && current.expiresAt > Date.now()) {
            for (const [key, value] of Object.entries(patch)) {
              current.fields.set(key, value);
            }
          }
          return result;
        });
      } else {
        this.invalidateReadCache(domainRoot);
      }
      return this.executeRpc<T>(domain, method, args);
    }

    const normalizedArgs =
      domain === "message" &&
      method === "list" &&
      (args.length === 1 ||
        args[1] === undefined ||
        (typeof args[1] === "object" &&
          args[1] !== null &&
          Object.keys(args[1]).length === 0))
        ? [args[0], { mode: "full" }]
        : args;
    const encodedArgs = normalizedArgs.map((arg) =>
      arg === undefined ? { __type: "undefined" } : arg,
    );
    const cacheKey = `${domain}:${method}:${JSON.stringify(encodedArgs)}`;
    const now = Date.now();

    if (domain === "message") {
      const cached = this.recentMessageReads.get(cacheKey);
      if (cached && cached.expiresAt > now) {
        return cached.value as T;
      }
      if (cached) {
        this.recentMessageReads.delete(cacheKey);
      }
    } else if (COALESCE_DOMAINS.has(domain)) {
      const cached = this.recentReads.get(cacheKey);
      if (cached && cached.expiresAt > now) {
        return cached.value as T;
      }
      if (cached) {
        this.recentReads.delete(cacheKey);
      }
    }

    const pending = this.inFlightReads.get(cacheKey);
    if (pending) {
      return pending as Promise<T>;
    }

    const task = this.executeRpc<T>(domain, method, args, encodedArgs)
      .then((result) => {
        if (domain === "message") {
          if (this.recentMessageReads.size >= MESSAGE_COALESCE_MAX_ENTRIES) {
            const oldestKey = this.recentMessageReads.keys().next().value;
            if (oldestKey !== undefined) this.recentMessageReads.delete(oldestKey);
          }
          this.recentMessageReads.set(cacheKey, {
            domainRoot,
            expiresAt: Date.now() + MESSAGE_COALESCE_TTL_MS,
            value: result,
          });
        } else if (COALESCE_DOMAINS.has(domain)) {
          if (this.recentReads.size >= COALESCE_MAX_ENTRIES) {
            const oldestKey = this.recentReads.keys().next().value;
            if (oldestKey !== undefined) this.recentReads.delete(oldestKey);
          }
          this.recentReads.set(cacheKey, {
            domainRoot,
            expiresAt: Date.now() + COALESCE_TTL_MS,
            value: result,
          });
        }
        return result;
      })
      .finally(() => {
        if (this.inFlightReads.get(cacheKey) === task) {
          this.inFlightReads.delete(cacheKey);
        }
      });

    this.inFlightReads.set(cacheKey, task);
    return task;
  }

  /**
   * Decodes a wire RPC payload into its JavaScript value (`undefined`, `Map`, or plain result).
   * 와이어 RPC 페이로드를 JavaScript 값(`undefined`, `Map`, 일반 결과)으로 복원합니다.
   *
   * @param body - Wire response payload. 와이어 응답 페이로드입니다.
   * @returns Decoded result value. 복원된 결과 값입니다.
   */
  private decodeRpcPayload<T>(body: RpcWirePayload): T {
    if (body.__type === "undefined") {
      return undefined as T;
    }
    if (body.__type === "Map" && Array.isArray(body.entries)) {
      return new Map(body.entries) as unknown as T;
    }
    return body.result as T;
  }

  /**
   * Sends a single RPC call over `POST /api/v1/storage/rpc`.
   * 단일 RPC 호출을 `POST /api/v1/storage/rpc`로 전송합니다.
   *
   * @param domain - Target storage domain. 대상 저장소 도메인입니다.
   * @param method - Target method name. 대상 메서드 이름입니다.
   * @param encodedArgs - Wire-encoded argument array. 와이어 인코딩된 인자 배열입니다.
   * @returns Decoded RPC result. 복원된 RPC 결과입니다.
   */
  private async executeSingleHttpRpc<T>(
    domain: string,
    method: string,
    encodedArgs: StorageRpcWireArg[],
  ): Promise<T> {
    // Relative path so every transport resolves it: the worker ignores the host
    // and the HTTP transport prefixes its base, which keeps the call same-origin
    // and therefore free of CORS preflighting.
    // 모든 전송 계층이 해석할 수 있도록 상대 경로를 씁니다. 워커는 호스트를 무시하고
    // HTTP 전송 계층은 베이스를 앞에 붙이므로, 호출이 동일 출처로 유지되어 CORS
    // 사전 요청이 발생하지 않습니다.
    const res = await this.transport("/api/v1/storage/rpc", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ domain, method, args: encodedArgs }),
    });
    const body = (await res.json()) as RpcWirePayload;
    if (!res.ok) {
      const detail = body.error ?? `status ${res.status}`;
      throw new Error(`Storage RPC failed (${domain}.${method}): ${detail}`);
    }
    return this.decodeRpcPayload<T>(body);
  }

  /**
   * Flushes all queued HTTP RPC calls in one `/api/v1/storage/rpc/batch`
   * request (or a single `/api/v1/storage/rpc` call when only one item is
   * queued), falling back to sequential single calls if the server returns 404.
   * 대기 중인 HTTP RPC 호출을 단일 `/api/v1/storage/rpc/batch` 요청(단건일 경우
   * `/api/v1/storage/rpc`)으로 전송하며, 서버가 404를 반환하면 개별 호출로
   * 자동 폴백합니다.
   */
  private async flushPendingHttpBatch(): Promise<void> {
    if (this.httpBatchTimer !== null) {
      clearTimeout(this.httpBatchTimer);
      this.httpBatchTimer = null;
    }
    if (this.pendingHttpBatch.length === 0) return;

    const batch = this.pendingHttpBatch;
    this.pendingHttpBatch = [];

    if (batch.length === 1 || !this.httpBatchSupported) {
      for (const item of batch) {
        try {
          const value = await this.executeSingleHttpRpc(
            item.domain,
            item.method,
            item.encodedArgs,
          );
          item.resolve(value);
        } catch (error) {
          item.reject(error);
        }
      }
      return;
    }

    try {
      const res = await this.transport("/api/v1/storage/rpc/batch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          calls: batch.map((item) => ({
            domain: item.domain,
            method: item.method,
            args: item.encodedArgs,
          })),
        }),
      });

      if (res.status === 404) {
        this.httpBatchSupported = false;
        for (const item of batch) {
          try {
            const value = await this.executeSingleHttpRpc(
              item.domain,
              item.method,
              item.encodedArgs,
            );
            item.resolve(value);
          } catch (error) {
            item.reject(error);
          }
        }
        return;
      }

      const body = (await res.json()) as {
        results?: BatchRpcWireItem[];
        error?: string;
      };
      if (!res.ok || !Array.isArray(body.results)) {
        const detail = body.error ?? `status ${res.status}`;
        const batchError = new Error(`Storage RPC batch failed: ${detail}`);
        for (const item of batch) {
          item.reject(batchError);
        }
        return;
      }

      for (let i = 0; i < batch.length; i++) {
        const item = batch[i];
        const entry = body.results[i];
        if (!entry || entry.ok === false) {
          const detail = entry?.error ?? "missing batch result";
          item.reject(
            new Error(
              `Storage RPC failed (${item.domain}.${item.method}): ${detail}`,
            ),
          );
        } else {
          item.resolve(this.decodeRpcPayload(entry));
        }
      }
    } catch (error) {
      for (const item of batch) {
        item.reject(error);
      }
    }
  }

  private async executeRpc<T>(
    domain: string,
    method: string,
    args: StorageRpcWireArg[] = [],
    preEncodedArgs?: StorageRpcWireArg[],
  ): Promise<T> {
    const encodedArgs =
      preEncodedArgs ??
      args.map((arg) => (arg === undefined ? { __type: "undefined" } : arg));

    const isUnbatchedRoot =
      domain === "root" && UNBATCHED_ROOT_METHODS.has(method);

    if (!isUnbatchedRoot && this.wsTransport) {
      this.wsTransport.ensureConnected();
      if (this.wsTransport.isReady()) {
        if (this.pendingHttpBatch.length > 0) {
          await this.flushPendingHttpBatch();
        }
        try {
          const payload = await this.wsTransport.call(
            domain,
            method,
            encodedArgs,
          );
          return this.decodeRpcPayload<T>(payload);
        } catch (error) {
          if (
            !(error instanceof StorageRpcWebSocketDisconnectedError) ||
            !READ_RPC_METHODS.has(method)
          ) {
            throw error;
          }
          // Safe read fallback to HTTP when the WebSocket disconnects mid-flight.
          // WebSocket이 전송 중 끊겼을 때 읽기 요청은 HTTP로 안전하게 폴백합니다.
        }
      }
    }

    if (!this.httpBatchSupported || isUnbatchedRoot) {
      if (this.pendingHttpBatch.length > 0) {
        await this.flushPendingHttpBatch();
      }
      return this.executeSingleHttpRpc<T>(domain, method, encodedArgs);
    }

    return new Promise<T>((resolve, reject) => {
      this.pendingHttpBatch.push({
        domain,
        method,
        encodedArgs,
        resolve: resolve as (value: unknown) => void,
        reject,
      });

      const isMutation = !READ_RPC_METHODS.has(method);
      if (isMutation || this.pendingHttpBatch.length >= RPC_BATCH_MAX_SIZE) {
        void this.flushPendingHttpBatch();
      } else if (this.httpBatchTimer === null) {
        this.httpBatchTimer = setTimeout(() => {
          void this.flushPendingHttpBatch();
        }, RPC_BATCH_WINDOW_MS);
      }
    });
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

  table = {
    list: (): Promise<NodePostgresTableInfo[]> =>
      this.rpc("table", "list"),
    data: (
      table: string,
      options?: {
        offset?: number;
        limit?: number;
        sortColumn?: string;
        sortOrder?: "asc" | "desc";
        search?: string;
        columns?: string[];
      },
    ): Promise<NodePostgresTableData> =>
      this.rpc("table", "data", [table, options]),
  };

  stats = {
    tokenUsage: (): Promise<NodePostgresTokenUsage[]> =>
      this.rpc("stats", "tokenUsage"),
    botChats: (): Promise<NodePostgresBotChatStats[]> =>
      this.rpc("stats", "botChats"),
  };

  revision = {
    list: (limit?: number): Promise<NodePostgresRevision[]> =>
      this.rpc("revision", "list", [limit]),
    details: (revisionId: number): Promise<NodePostgresRevisionDetails | null> =>
      this.rpc("revision", "details", [revisionId]),
    diff: (
      baseId: number,
      targetId: number,
    ): Promise<NodePostgresRevisionDiff | null> =>
      this.rpc("revision", "diff", [baseId, targetId]),
    previewRestore: (
      revisionId: number,
    ): Promise<NodePostgresRestorePreview | null> =>
      this.rpc("revision", "previewRestore", [revisionId]),
    restore: async (
      revisionId: number,
    ): Promise<{ revision: number; revisionId: number }> => {
      const res = await this.rpc<{ revision: number; revisionId: number }>(
        "revision",
        "restore",
        [revisionId],
      );
      this.currentRevision = res.revision;
      return res;
    },
  };

  character = {
    count: (): Promise<number> => this.rpc("character", "count"),
    list: (options: {
      offset: number;
      limit: number;
    }): Promise<SqlCharacterListItem[]> =>
      this.rpc("character", "list", [options]),
    searchByTag: (
      tag: string,
      limit?: number,
    ): Promise<NodePostgresCharacterSearchResult[]> =>
      this.rpc("character", "searchByTag", [tag, limit]),
    searchByName: (
      name: string,
      limit?: number,
    ): Promise<NodePostgresCharacterSearchResult[]> =>
      this.rpc("character", "searchByName", [name, limit]),
    ref: (id: string): Character =>
      new Character(
        id,
        (...keys) => this.character.read(id, ...keys),
        (patch) => this.character.update(id, patch),
      ),
    load: async (id: string): Promise<Character> => {
      await this.rpc("character", "load", [id]);
      return this.character.ref(id);
    },
    create: async (name: string, chaId?: string): Promise<Character> => {
      const handle = await this.rpc<{ id: string }>("character", "create", [
        name,
        chaId,
      ]);
      return this.character.ref(handle.id);
    },
    read: <K extends keyof CharacterFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<CharacterFields, K>> =>
      this.readRecordFieldsBatched<Pick<CharacterFields, K>>(
        "character",
        id,
        keys as readonly string[],
      ),
    readMany: <K extends keyof CharacterFields>(
      ids: readonly string[],
      keys: readonly K[],
    ): Promise<Array<Pick<CharacterFields, K> & { chaId: string }>> =>
      this.rpc("character", "readMany", [ids, keys]),
    update: (id: string, patch: CharacterUpdate): Promise<void> =>
      this.rpc("character", "update", [id, patch]),
    position: {
      max: (): Promise<number> => this.rpc("character.position", "max"),
    },
  };

  group: ISqlStorage["group"] = {
    ref: (id: string): GroupChat =>
      new GroupChat(
        id,
        (...keys) => this.group.read(id, ...keys),
        (patch) => this.group.update(id, patch),
      ),
    load: async (id: string): Promise<GroupChat> => {
      await this.rpc("group", "load", [id]);
      return this.group.ref(id);
    },
    create: async (name: string, chaId?: string): Promise<GroupChat> => {
      const handle = await this.rpc<{ id: string }>("group", "create", [
        name,
        chaId,
      ]);
      return this.group.ref(handle.id);
    },
    read: <K extends keyof GroupChatFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<GroupChatFields, K>> =>
      this.readRecordFieldsBatched<Pick<GroupChatFields, K>>(
        "group",
        id,
        keys as readonly string[],
      ),
    readMany: <K extends keyof GroupChatFields>(
      ids: readonly string[],
      keys: readonly K[],
    ): Promise<Array<Pick<GroupChatFields, K> & { chaId: string }>> =>
      this.rpc("group", "readMany", [ids, keys]),
    update: (id: string, patch: GroupChatUpdate): Promise<void> =>
      this.rpc("group", "update", [id, patch]),
  };

  chat = {
    ref: (id: string): Chat =>
      new Chat(
        id,
        (...keys) => this.chat.read(id, ...keys),
        (patch) => this.chat.update(id, patch),
      ),
    load: async (id: string): Promise<Chat> => {
      await this.rpc("chat", "load", [id]);
      return this.chat.ref(id);
    },
    read: <K extends keyof ChatFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<ChatFields, K>> =>
      this.readRecordFieldsBatched<Pick<ChatFields, K>>(
        "chat",
        id,
        keys as readonly string[],
      ),
    readMany: <K extends keyof ChatFields>(
      ids: readonly string[],
      keys: readonly [K, ...K[]],
    ): Promise<Array<Pick<ChatFields, K> & { id: string }>> =>
      this.rpc("chat", "readMany", [ids, keys]),
    update: (id: string, patch: ChatUpdate): Promise<void> =>
      this.rpc("chat", "update", [id, patch]),
    count: (characterId: string): Promise<number> =>
      this.rpc("chat", "count", [characterId]),
    list: (
      characterId: string,
      options?: { offset?: number; limit?: number },
    ): Promise<SqlChatListItem[]> =>
      this.rpc("chat", "list", [characterId, options]),
    create: async (
      characterId: string,
      name: string,
      position?: number,
    ): Promise<Chat> => {
      const handle = await this.rpc<{ id: string }>("chat", "create", [
        characterId,
        name,
        position,
      ]);
      return this.chat.ref(handle.id);
    },
    delete: (id: string): Promise<void> => this.rpc("chat", "delete", [id]),
    move: (id: string, position: number): Promise<void> =>
      this.rpc("chat", "move", [id, position]),
    listRecent: (limit?: number, activeChatId?: string): Promise<RecentChat[]> =>
      this.rpc("chat", "listRecent", [limit, activeChatId]),
    position: {
      max: (id: string): Promise<number> =>
        this.rpc("chat.position", "max", [id]),
    },
    folder: {
      list: (characterId: string): Promise<ChatFolder[]> =>
        this.rpc("chat.folder", "list", [characterId]),
      create: (
        characterId: string,
        name: string,
        position?: number,
      ): Promise<ChatFolder> =>
        this.rpc("chat.folder", "create", [characterId, name, position]),
      update: (
        characterId: string,
        folderId: string,
        patch: ChatFolderUpdate,
      ): Promise<void> =>
        this.rpc("chat.folder", "update", [characterId, folderId, patch]),
      delete: (characterId: string, folderId: string): Promise<void> =>
        this.rpc("chat.folder", "delete", [characterId, folderId]),
      move: (
        characterId: string,
        folderId: string,
        position: number,
      ): Promise<void> =>
        this.rpc("chat.folder", "move", [characterId, folderId, position]),
    },
  };

  message = {
    save: async (
      chatId: string,
      message: Message & { position: number },
    ): Promise<SqlCommitResult> => {
      const res = await this.rpc<SqlCommitResult>("message", "save", [
        chatId,
        message,
      ]);
      this.currentRevision = res.revision;
      return res;
    },
    delete: async (
      chatId: string,
      messageId: string,
    ): Promise<SqlCommitResult> => {
      const res = await this.rpc<SqlCommitResult>("message", "delete", [
        chatId,
        messageId,
      ]);
      this.currentRevision = res.revision;
      return res;
    },
    list: (
      chatId: string,
      options?: { mode?: "full" | "generation" },
    ): Promise<Message[]> => this.rpc("message", "list", [chatId, options]),
    listMany: (
      chatIds: readonly string[],
      options?: { mode?: "full" | "generation" },
    ): Promise<Record<string, Message[]>> =>
      this.rpc("message", "listMany", [chatIds, options]),
    page: (
      chatId: string,
      before: number | undefined,
      limit: number,
    ): Promise<SqlMessagePage> =>
      this.rpc("message", "page", [chatId, before, limit]),
    search: (
      query: string,
      scope?: "all" | "active" | "cold",
      limit?: number,
    ): Promise<NodePostgresMessageSearchResult[]> =>
      this.rpc("message", "search", [query, scope, limit]),
  };

  branch = {
    list: (chatId: string): Promise<SqlChatBranchSummary[]> =>
      this.rpc("branch", "list", [chatId]),
    graph: (chatId: string): Promise<SqlChatBranchGraphData> =>
      this.rpc("branch", "graph", [chatId]),
    graphPage: (
      chatId: string,
      offset: number,
      limit: number,
    ): Promise<SqlChatBranchGraphPage> =>
      this.rpc("branch", "graphPage", [chatId, offset, limit]),
    messages: (
      chatId: string,
      branchId: string,
      options?: {
        messageLimit?: number;
        mode?: "full" | "generation" | "graph";
      },
    ): Promise<Message[]> =>
      this.rpc("branch", "messages", [chatId, branchId, options]),
    create: (input: SqlCreateChatBranchInput): Promise<SqlChatBranchSummary> =>
      this.rpc("branch", "create", [input]),
    activate: (chatId: string, branchId: string): Promise<void> =>
      this.rpc("branch", "activate", [chatId, branchId]),
  };

  readonly plugin: IPluginStorage = {
    script: {
      load: (pluginId: string): Promise<PluginScript | null> =>
        this.rpc("plugin.script", "load", [pluginId]),
      upsert: (script: PluginScript): Promise<void> =>
        this.rpc("plugin.script", "upsert", [script]),
      upsertMany: (scripts: readonly PluginScript[]): Promise<void> =>
        this.rpc("plugin.script", "upsertMany", [scripts]),
    },
    load: (pluginId: string): Promise<PluginMetadata | null> =>
      this.rpc("plugin", "load", [pluginId]),
    loadAll: (options?: PluginLoadOptions): Promise<PluginMetadata[]> =>
      this.rpc("plugin", "loadAll", [options]),
    upsert: (plugin: PluginMetadata): Promise<void> =>
      this.rpc("plugin", "upsert", [plugin]),
    upsertMany: (plugins: readonly PluginMetadata[]): Promise<void> =>
      this.rpc("plugin", "upsertMany", [plugins]),
    delete: (pluginId: string): Promise<void> =>
      this.rpc("plugin", "delete", [pluginId]),
    deleteMany: (pluginIds: readonly string[]): Promise<void> =>
      this.rpc("plugin", "deleteMany", [pluginIds]),
    setEnabled: (pluginId: string, enabled: boolean): Promise<void> =>
      this.rpc("plugin", "setEnabled", [pluginId, enabled]),
    reorder: (pluginIds: readonly string[]): Promise<void> =>
      this.rpc("plugin", "reorder", [pluginIds]),
  };

  authorNote = {
    ref: (id: string): AuthorNote =>
      new AuthorNote(
        id,
        () => this.authorNote.read(id),
        (patch) => this.authorNote.update(id, patch),
      ),
    load: async (id: string): Promise<AuthorNote> => {
      await this.rpc("authorNote", "load", [id]);
      return this.authorNote.ref(id);
    },
    read: (id: string): Promise<AuthorNoteFields> =>
      this.rpc("authorNote", "read", [id]),
    update: (id: string, patch: AuthorNoteUpdate): Promise<void> =>
      this.rpc("authorNote", "update", [id, patch]),
    create: async (name: string, content?: string): Promise<AuthorNote> => {
      const handle = await this.rpc<{ id: string }>("authorNote", "create", [
        name,
        content,
      ]);
      return this.authorNote.ref(handle.id);
    },
    delete: (id: string): Promise<void> =>
      this.rpc("authorNote", "delete", [id]),
    count: (): Promise<number> => this.rpc("authorNote", "count"),
    list: <K extends "name" | "updatedAt" = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<Array<Pick<AuthorNoteFields, K> & { id: string }>> =>
      this.rpc("authorNote", "list", [options, ...keys]),
    scriptWrite: {
      get: (): Promise<boolean> => this.rpc("authorNote.scriptWrite", "get"),
      set: (enabled: boolean): Promise<void> =>
        this.rpc("authorNote.scriptWrite", "set", [enabled]),
    },
  };

  persona = {
    ref: (id: string): Persona =>
      new Persona(
        id,
        () => this.persona.read(id),
        (patch) => this.persona.update(id, patch),
      ),
    load: async (id: string): Promise<Persona> => {
      await this.rpc("persona", "load", [id]);
      return this.persona.ref(id);
    },
    read: (id: string): Promise<PersonaFields> =>
      this.rpc("persona", "read", [id]),
    update: (id: string, patch: PersonaUpdate): Promise<void> =>
      this.rpc("persona", "update", [id, patch]),
    create: async (name: string): Promise<Persona> => {
      const handle = await this.rpc<{ id: string }>("persona", "create", [
        name,
      ]);
      return this.persona.ref(handle.id);
    },
    delete: (id: string): Promise<void> => this.rpc("persona", "delete", [id]),
    count: (): Promise<number> => this.rpc("persona", "count"),
    list: <K extends keyof PersonaFields = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<Array<Pick<PersonaFields, K> & { id: string; position: number }>> =>
      this.rpc("persona", "list", [options, ...keys]),
    move: (id: string, position: number): Promise<void> =>
      this.rpc("persona", "move", [id, position]),
    active: {
      get: async (): Promise<Persona | null> => {
        const handle = await this.rpc<{ id: string } | null>(
          "persona.active",
          "get",
        );
        return handle ? this.persona.ref(handle.id) : null;
      },
      set: (id: string): Promise<void> =>
        this.rpc("persona.active", "set", [id]),
    },
  };

  preset = {
    ref: (id: string): Preset =>
      new Preset(
        id,
        (...keys) => this.preset.read(id, ...keys),
        (patch) => this.preset.update(id, patch),
      ),
    load: async (id: string): Promise<Preset> => {
      await this.rpc("preset", "load", [id]);
      return this.preset.ref(id);
    },
    read: <K extends keyof PresetFields>(
      id: string,
      ...keys: [K, ...K[]]
    ): Promise<Pick<PresetFields, K>> =>
      this.rpc("preset", "read", [id, ...keys]),
    update: (id: string, patch: PresetUpdate): Promise<void> =>
      this.rpc("preset", "update", [id, patch]),
    create: async (name: string): Promise<Preset> => {
      const handle = await this.rpc<{ id: string }>("preset", "create", [name]);
      return this.preset.ref(handle.id);
    },
    delete: (id: string): Promise<void> => this.rpc("preset", "delete", [id]),
    count: (): Promise<number> => this.rpc("preset", "count"),
    list: <K extends keyof PresetFields = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<Array<Pick<PresetFields, K> & { id: string; position: number }>> =>
      this.rpc("preset", "list", [options, ...keys]),
    move: (id: string, position: number): Promise<void> =>
      this.rpc("preset", "move", [id, position]),
    active: {
      get: async (): Promise<Preset | null> => {
        const handle = await this.rpc<{ id: string } | null>(
          "preset.active",
          "get",
        );
        return handle ? this.preset.ref(handle.id) : null;
      },
      set: (id: string): Promise<void> =>
        this.rpc("preset.active", "set", [id]),
    },
  };

  lorebook = {
    count: (): Promise<number> => this.rpc("lorebook", "count"),
    list: (options: {
      offset: number;
      limit: number;
    }): Promise<Array<Pick<LorebookFields, "position" | "name">>> =>
      this.rpc("lorebook", "list", [options]),
    read: (position: number): Promise<LorebookFields> =>
      this.rpc("lorebook", "read", [position]),
    update: (position: number, patch: LorebookUpdate): Promise<void> =>
      this.rpc("lorebook", "update", [position, patch]),
    create: (name: string): Promise<number> =>
      this.rpc("lorebook", "create", [name]),
    delete: (position: number): Promise<void> =>
      this.rpc("lorebook", "delete", [position]),
    move: (position: number, to: number): Promise<void> =>
      this.rpc("lorebook", "move", [position, to]),
  };

  module = {
    ref: (id: string): Module =>
      new Module(
        id,
        () => this.module.read(id),
        (patch) => this.module.update(id, patch),
      ),
    load: async (id: string): Promise<Module> => {
      await this.rpc("module", "load", [id]);
      return this.module.ref(id);
    },
    read: (id: string): Promise<ModuleFields> =>
      this.rpc("module", "read", [id]),
    readMany: (ids: readonly string[]): Promise<ModuleFields[]> =>
      this.rpc("module", "readMany", [ids]),
    update: (id: string, patch: ModuleUpdate): Promise<void> =>
      this.rpc("module", "update", [id, patch]),
    create: async (name: string): Promise<Module> => {
      const handle = await this.rpc<{ id: string }>("module", "create", [name]);
      return this.module.ref(handle.id);
    },
    delete: (id: string): Promise<void> => this.rpc("module", "delete", [id]),
    count: (): Promise<number> => this.rpc("module", "count"),
    list: <K extends keyof ModuleFields = never>(
      options: { offset: number; limit: number },
      ...keys: K[]
    ): Promise<Array<Pick<ModuleFields, K> & { id: string; position: number }>> =>
      this.rpc("module", "list", [options, ...keys]),
    move: (id: string, position: number): Promise<void> =>
      this.rpc("module", "move", [id, position]),
  };

  prompt = {
    read: (): Promise<PromptFields> => this.rpc("prompt", "read"),
    update: (patch: PromptUpdate): Promise<void> =>
      this.rpc("prompt", "update", [patch]),
  };

  script = {
    count: (): Promise<number> => this.rpc("script", "count"),
    list: (options: {
      offset: number;
      limit: number;
    }): Promise<
      Array<
        Pick<customscript, "comment" | "type" | "ableFlag"> & {
          position: number;
        }
      >
    > => this.rpc("script", "list", [options]),
    read: (position: number): Promise<customscript> =>
      this.rpc("script", "read", [position]),
    update: (position: number, patch: Partial<customscript>): Promise<void> =>
      this.rpc("script", "update", [position, patch]),
    create: (value: customscript, position?: number): Promise<number> =>
      this.rpc("script", "create", [value, position]),
    delete: (position: number): Promise<void> =>
      this.rpc("script", "delete", [position]),
    move: (position: number, to: number): Promise<void> =>
      this.rpc("script", "move", [position, to]),
  };

  pluginCustomStorage = {
    count: (): Promise<number> => this.rpc("pluginCustomStorage", "count"),
    keys: (options: { offset: number; limit: number }): Promise<string[]> =>
      this.rpc("pluginCustomStorage", "keys", [options]),
    get: (key: string): Promise<PluginStorageValue> =>
      this.rpc("pluginCustomStorage", "get", [key]),
    set: (key: string, value: PluginStorageValue): Promise<void> =>
      this.rpc("pluginCustomStorage", "set", [
        key,
        value as StorageRpcWireArg,
      ]),
    delete: (key: string): Promise<void> =>
      this.rpc("pluginCustomStorage", "delete", [key]),
    clear: (): Promise<void> => this.rpc("pluginCustomStorage", "clear"),
  };

  setting = {
    get: async <K extends keyof SettingFields>(
      key: K,
    ): Promise<SettingFields[K] | undefined> => {
      const res = await this.readSettingsBatched([key]);
      return res[key];
    },
    set: async <K extends keyof SettingFields>(
      key: K,
      value: SettingFields[K],
    ): Promise<void> => {
      this.settingKeyCache.delete(key as string);
      this.inFlightSettingKeys.delete(key as string);
      await this.rpc("setting", "set", [key, value]);
    },
    delete: async <K extends keyof SettingFields>(key: K): Promise<void> => {
      this.settingKeyCache.delete(key as string);
      this.inFlightSettingKeys.delete(key as string);
      await this.rpc("setting", "delete", [key]);
    },
    keys: (): Promise<Array<keyof SettingFields>> =>
      this.rpc("setting", "keys"),
    getMany: <K extends keyof SettingFields>(
      keys: readonly K[],
    ): Promise<Partial<Pick<SettingFields, K>>> =>
      this.readSettingsBatched(keys),
  };

  coldStorage = {
    count: (): Promise<number> => this.rpc("coldStorage", "count"),
    keys: (options: { offset: number; limit: number }): Promise<string[]> =>
      this.rpc("coldStorage", "keys", [options]),
    get: (key: string): Promise<unknown | null> =>
      this.rpc("coldStorage", "get", [key]),
    set: (key: string, value: unknown): Promise<void> =>
      this.rpc("coldStorage", "set", [key, value as StorageRpcWireArg]),
    delete: (keys: readonly string[]): Promise<number> =>
      this.rpc("coldStorage", "delete", [keys]),
    prune: (retainedKeys: readonly string[]): Promise<number> =>
      this.rpc("coldStorage", "prune", [retainedKeys]),
  };

  restore = {
    begin: (input: {
      sourceRevision: number;
      recordCount: number;
    }): Promise<void> => this.rpc("restore", "begin", [input]),
    append: (records: readonly RestoreRecord[]): Promise<void> =>
      this.rpc("restore", "append", [records]),
    // Progress is reported by the server through the realtime hub, so the RPC
    // call only resolves with the final result and the callback is ignored.
    // 진행률은 서버가 실시간 허브로 보고하므로, RPC 호출은 최종 결과만 반환하며
    // 콜백은 사용하지 않습니다.
    apply: (): Promise<RestoreApplyResult> =>
      // Progress is reported by the server through the realtime hub, so the RPC
      // call only resolves with the final result.
      // 진행률은 서버가 실시간 허브로 보고하므로, RPC 호출은 최종 결과만 반환합니다.
      this.rpc("restore", "apply", [{}]),
    abort: (): Promise<void> => this.rpc("restore", "abort"),
    status: (): Promise<RestoreStagingStatus | null> =>
      this.rpc("restore", "status"),
  };

  assetCatalog = {
    state: (): Promise<AssetCatalogState> =>
      this.rpc("assetCatalog", "state"),
    page: (
      prefix: string,
      options: { offset: number; limit: number },
    ): Promise<AssetCatalogPage> =>
      this.rpc("assetCatalog", "page", [prefix, options]),
    count: (prefix?: string): Promise<number> =>
      this.rpc("assetCatalog", "count", [prefix]),
    stats: (): Promise<AssetCatalogStats> =>
      this.rpc("assetCatalog", "stats"),
    upsert: (entries: readonly AssetCatalogInput[]): Promise<number> =>
      this.rpc("assetCatalog", "upsert", [entries]),
    remove: (keys: readonly string[]): Promise<number> =>
      this.rpc("assetCatalog", "remove", [keys]),
    replace: (
      prefix: string,
      entries: readonly AssetCatalogInput[],
    ): Promise<number> =>
      this.rpc("assetCatalog", "replace", [prefix, entries]),
    replaceAll: (
      entries: readonly AssetCatalogInput[],
      sourceId?: string | null,
    ): Promise<number> =>
      this.rpc("assetCatalog", "replaceAll", [entries, sourceId]),
  };
}
