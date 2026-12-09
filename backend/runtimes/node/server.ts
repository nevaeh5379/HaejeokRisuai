import type {
  Request as BaseRequest,
  Response,
  NextFunction,
} from "express";
import * as illusImages from "./executors/illustrationImages.ts";
import * as illusExecutor from "./executors/illustrationExecutor.ts";
import { createIllustrationStorageView } from "./executors/illustrationExecutor.ts";
import type {
  Request,
  LegacyObject,
  SqlVendor,
  SqlValidationState,
  ServerError,
  PrimaryStorageFailure,
  PrimaryStorageRuntime,
  BackupConfig,
  BackupRuntime,
  AssetEntry,
  AssetStorage,
  CharxExportEntry,
  CharxExportJob,
  ProxyStreamArgs,
  UpstreamRequestArgs,
  UpstreamResponse,
  ProxyStreamJob,
  AuthRequest,
  AuthEvaluation,
} from "./serverTypes.ts";
import type { ServerSqlStorage } from "./serverTypes.ts";
import type {
  ModelJobManager,
  ModelJobManagerOptions,
} from "./executors/modelJobs.ts";
import type { IncomingMessage, IncomingHttpHeaders, Server } from "node:http";
import type { WebSocket } from "ws";
import { AuthorNoteError } from "../../../shared/protocol/src/authorNotes.ts";
import express from "express";
const app = express();
import { createRemoteCorsMiddleware } from "./http/remoteCors.ts";
import { createNodeServerApp } from "./http/app.ts";
import { ASSET_WRITE_MAX_BYTES } from "./api/asset/routes.ts";
import { createHonoAuthMiddleware } from "./http/honoAuth.ts";
import { createHonoBridge } from "./http/honoBridge.ts";
import { createHonoRateLimiter } from "./http/honoRateLimit.ts";
import { mapServerError, toServerError } from "./http/serverError.ts";
if (process.env.TRUST_PROXY) {
  app.set(
    "trust proxy",
    Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY,
  );
}

// EPIPE / ECONNRESET during large S3 migrations (peer closes the socket
// mid-write) surface as unhandled 'error' events on the underlying socket and
// can crash the whole server. Log and swallow them so the migration worker
// can record the failure and the process stays alive.
process.on("uncaughtException", (err: NodeJS.ErrnoException) => {
  if (
    err &&
    (err.code === "EPIPE" ||
      err.code === "ECONNRESET" ||
      err.code === "ECONNABORTED")
  ) {
    console.warn("[Server] Swallowed socket error:", err.code, err.message);
    return;
  }
  console.error("[Server] Uncaught exception:", err);
});
process.on("unhandledRejection", (err?: any) => {
  if (
    err &&
    (err.code === "EPIPE" ||
      err.code === "ECONNRESET" ||
      err.code === "ECONNABORTED")
  ) {
    console.warn(
      "[Server] Swallowed socket rejection:",
      err.code,
      err && err.message,
    );
    return;
  }
  console.error("[Server] Unhandled rejection:", err);
});
import * as http from "http";
import * as path from "path";
import * as net from "net";
import { formatListenHost, resolveListenHost } from "./http/listenAddress.ts";
import { isSecurePostgresConfigRequest } from "./http/requestSecurity.ts";
import {
  isLocalBackupImportControlPath,
  isLocalBackupImportUploadPath,
  isReadOnlyRequestMethod,
} from "./http/localBackupRequestRouting.ts";
import * as fsSync from "fs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import * as fs from "fs/promises";
import * as crypto from "crypto";
import rateLimit from "express-rate-limit";
import { WebSocketServer } from "ws";
import * as zlib from "zlib";
import { createJsonStream } from "./util/streamJson.ts";
import { streamZip } from "./util/zipStream.ts";
import {
  normalizePrefetchConcurrency,
} from "./util/bulkReadPrefetch.ts";
import { createModelJobManager } from "./executors/modelJobs.ts";
import { createPushNotificationManager } from "./http/pushNotifications.ts";
import {
  createRealtimeEventHub,
  normalizeClientId,
  type GenerationStateInput,
} from "./http/realtimeEvents.ts";
import {
  createBulkRestoreMutations,
  type BulkRestoreInput,
} from "./sync/bulkRestoreMutations.ts";
import { createStorageMutationObserver } from "./storage/mutationObserver.ts";
import { StorageDriverRegistry } from "../../../shared/storage/src/driverSpi.ts";
import { postgresDriver } from "../../../drivers/postgres/driver.ts";
import {
  createStorageRouter,
  createStorageRouteHandler,
} from "./api/storageRouter.ts";
import type {
  SqlCommit,
  SqlCommitResult,
} from "../../../shared/protocol/src/sqlCommit.ts";
import type {
  AssetCatalogEntry,
  RestoreRecord,
} from "../../../shared/storage/src/sqlStorage.ts";
import { RESTORE_APPLY_BATCH_RECORDS } from "../../../drivers/common/restoreRecords.ts";
import type {
  PresetFields,
} from "../../../shared/protocol/domain/preset.ts";
import type { RisuModule } from "../../../shared/protocol/domain/database.ts";
import type { botPreset } from "../../../shared/protocol/domain/legacy/preset.ts";
import { PRESET_SETTING_KEYS } from "../../../shared/protocol/domain/presetSchema.ts";
import {
  CHARACTER_KEYS,
  type CharacterFields,
} from "../../../shared/protocol/domain/character.ts";
import type { ChatFields } from "../../../shared/protocol/domain/chat.ts";

/**
 * Every preset field, including the model settings stored as preset settings.
 * 프리셋 설정으로 저장되는 모델 설정까지 포함한 프리셋의 모든 필드입니다.
 */
const ALL_PRESET_KEYS: readonly [
  "name",
  "image",
  ...(keyof PresetFields)[],
] = ["name", "image", ...PRESET_SETTING_KEYS] as const;

/**
 * Every chat field the portable backup writes for one chat.
 * 포터블 백업이 채팅 하나에 기록하는 모든 필드입니다.
 */
const CHARACTER_KEYS_TUPLE: [keyof CharacterFields, ...(keyof CharacterFields)[]] =
  CHARACTER_KEYS as [keyof CharacterFields, ...(keyof CharacterFields)[]];

const ALL_CHAT_KEYS = Object.freeze([
  "lastDate",
  "activeBranchId",
  "note",
  "globalAuthorNoteId",
  "name",
  "localLore",
  "sdData",
  "supaMemoryData",
  "hypaV2Data",
  "lastMemory",
  "suggestMessages",
  "isStreaming",
  "activeStreamingDisplayOptimizationMode",
  "scriptstate",
  "modules",
  "bindedPersona",
  "fmIndex",
  "hypaV3Data",
  "folderId",
  "bookmarks",
  "useLocallySetGlobalVariables",
  "GLGlobalVariables",
  "onboardingDone",
  "btwSessions",
  "activeBtwSessionId",
] as const);

/** Every chat field, as the tuple `chat.read()` requires. `chat.read()`가 요구하는 튜플 형태의 모든 채팅 필드입니다. */
const ALL_CHAT_KEYS_TUPLE: [keyof ChatFields, ...(keyof ChatFields)[]] = [
  ...ALL_CHAT_KEYS,
];

/**
 * Reads every chat of a character in positional order.
 * 캐릭터의 모든 채팅을 순서대로 읽습니다.
 *
 * @param characterId - Character whose chats are read. 채팅을 읽을 캐릭터입니다.
 * @returns Chat summaries ordered by position. 순서대로 정렬된 채팅 요약입니다.
 */
async function readAllChatRows(characterId: string) {
  const count = await postgresStorage.chat.count(characterId);
  if (count === 0) return [];
  return await postgresStorage.chat.list(characterId, {
    offset: 0,
    limit: count,
  });
}

/**
 * Reads every plugin custom storage key.
 * 모든 플러그인 커스텀 저장소 키를 읽습니다.
 *
 * @returns Keys ordered lexically. 사전순으로 정렬된 키입니다.
 */
async function readAllPluginCustomStorageKeys(): Promise<string[]> {
  const total = await postgresStorage.pluginCustomStorage.count();
  const keys: string[] = [];
  const pageSize = 500;
  for (let offset = 0; offset < total; offset += pageSize) {
    keys.push(
      ...(await postgresStorage.pluginCustomStorage.keys({
        offset,
        limit: pageSize,
      })),
    );
  }
  return keys;
}
import {
  createAssetCatalogBatch,
  readAssetCatalogBatchSize,
} from "./storage/assetCatalogBatch.ts";
import { openDirectRestoreAsset } from "./storage/localBackupAssetRestore.ts";
import type { LocalBackupImportJobProgress } from "../../../shared/backup/src/api.ts";
import { Packet } from "./http/packet.ts";
import { registerBackupRoutes } from "./api/db/backup/routes.ts";
import { createNodeChatExecutor } from "./executors/chatExecutor.ts";
import { createNodeProviderExecutor } from "./executors/providerExecutor.ts";
import { createHypaMemoryExecutor } from "./executors/hypaMemoryExecutor.ts";
import {
  encodeLegacyBackupDatabase as encodeLocalBackupDatabase,
  encodeLegacyCompatibleBackupDatabase,
} from "../../../shared/backup/src/node/legacyFormat.ts";
import { createLocalBackupExportMetadata } from "../../../shared/backup/src/exportPlan.ts";
import {
  attachPortableDatabaseBranchGraphs,
  loadPortableBranchGraphForExport,
} from "../../../shared/backup/src/portableBranches.ts";
import {
  normalizePageInteger,
  paginateMessages,
} from "./util/messagePagination.ts";
import {
  configureVectorIndexPersistence,
  flushVectorIndexPersistence,
} from "./util/vectorIndex.ts";
import {
  STORAGE_SYNC_CHUNK_SIZE_BYTES,
  STORAGE_SYNC_SESSION_TTL_MS,
  StorageSyncSessionManager,
  createStorageSyncSummary,
} from "./sync/storageSync.ts";
import {
  StorageSyncStagingStore,
} from "./sync/storageSyncStaging.ts";
import {
  StorageSyncSqlStagingStore,
} from "./sync/storageSyncSqlStaging.ts";
import { StorageSyncSessionPersistence } from "./sync/storageSyncPersistence.ts";
import {
  StorageSyncFinalizeError,
  StorageSyncFinalizeGate,
  preflightStorageSyncFinalize,
} from "./sync/storageSyncFinalize.ts";
import { StorageSyncRecoveryStore } from "./sync/storageSyncRecovery.ts";
import { INLAY_BACKUP_PREFIX } from "../../../shared/backup/src/entryPolicy.ts";
import {
  LocalBackupDatabaseStreamError,
  LocalBackupDatabaseStreamStore,
} from "../../../shared/backup/src/node/databaseStreamStore.ts";
import {
  LocalBackupExportJobError,
  LocalBackupExportJobStore,
} from "../../../shared/backup/src/node/exportJobStore.ts";
import { streamLocalBackupArchive } from "../../../shared/backup/src/node/exportArchive.ts";
import { iterateServerBackupPlugins } from "./sync/portableServerPluginExport.ts";
import {
  LOCAL_BACKUP_EXPORT_DEFAULT_PAGE_SIZE,
  LocalBackupExportService,
} from "../../../shared/backup/src/node/exportService.ts";
import {
  PortableDatabaseExportWriter,
  writeBackupContainerEntry,
} from "../../../shared/backup/src/node/exportStream.ts";
import {
  LocalBackupImportJobError,
  LocalBackupImportJobStore,
} from "../../../shared/backup/src/node/importJobStore.ts";
import {
  BackupImportStagingError,
  BackupImportStagingStore,
} from "../../../shared/backup/src/node/importStagingStore.ts";
import {
  BackupImportUploadError,
  BackupImportUploadStore,
} from "../../../shared/backup/src/node/importUploadStore.ts";
import { LocalBackupImportService } from "../../../shared/backup/src/node/importService.ts";
import { BackupImportPlanError } from "../../../shared/backup/src/node/importPlan.ts";
import {
  decodeStorageSyncValue,
  encodeStorageSyncValue,
} from "../../../shared/protocol/storageSyncValueCodec.ts";
import {
  readStorageSyncSqlRecords,
  validateStorageSyncSqlRecord,
} from "./sync/storageSyncSqlRecords.ts";
import {
  describeStorageTarget,
  readStorageStartupSettings,
  runStartupStage,
  sanitizeSensitiveText,
  startupErrorHint,
} from "./http/startupDiagnostics.ts";
import {
  PostgresPayloadError,
  PostgresRevisionConflictError,
} from "../../../drivers/common/storageErrors.ts";
import {
  StoragePayloadError,
  StorageRevisionConflictError,
  createServerStorage,
  loadOracleEnvFile,
  readOracleConfigFromEnv,
  readStoredDbConfig,
  writeStoredDbConfig,
  getDbConfigPath,
  normalizeVendorParams,
  isVendorConfigComplete,
  testConnection,
  isStorageManagedByEnvironment,
  SUPPORTED_VENDORS,
  normalizeBackupConfigSection,
  instantiateVendorStorage,
  applyBackupConfig,
  removeBackupConfig,
  MIN_BACKUP_SNAPSHOT_INTERVAL_MINUTES,
} from "./storage/storageDriver.ts";
import {
  AssetStorageManager,
  S3AssetStorage,
  keyToHex,
} from "./storage/assetStorage.ts";
const defaultJsonParser = express.json({ limit: "100mb" });
const postgresJsonBodyLimit =
  process.env.RISU_POSTGRES_JSON_BODY_LIMIT || "1gb";
const postgresJsonParser = express.json({ limit: postgresJsonBodyLimit });
const rawBodyParser = express.raw({
  type: "application/octet-stream",
  limit: "100mb",
});
const storageStartupSettings = readStorageStartupSettings();

function isStreamingAssetWriteRequest(req: Request) {
  return (
    req.method === "POST" &&
    req.path === "/api/write" &&
    req.is("application/octet-stream")
  );
}

function isStorageSyncChunkRequest(req: Request) {
  return (
    req.method === "PUT" &&
    (/^\/api\/storage-sync\/sessions\/[^/]+\/assets\/[^/]+$/.test(req.path) ||
      /^\/api\/storage-sync\/sessions\/[^/]+\/sql$/.test(req.path))
  );
}

function isLocalBackupImportUploadRequest(req: Request) {
  return (
    req.method === "PUT" &&
    isLocalBackupImportUploadPath(req.path) &&
    req.is("application/octet-stream")
  );
}

const distDir = path.join(process.cwd(), "dist");
const HASHED_ASSET_REGEX =
  /-[a-zA-Z0-9_-]{8,}\.(js|css|png|jpg|jpeg|gif|webp|svg|woff|woff2|ttf|eot|wasm|ico|json|map)$/;
const COMPRESSIBLE_EXTENSIONS = new Set([
  ".js",
  ".mjs",
  ".css",
  ".html",
  ".json",
  ".svg",
  ".txt",
  ".wasm",
  ".map",
]);

const STATIC_MIME_TYPES: Record<string, string> = {
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".map": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};

const publicContentLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 3000,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req: {
    method?: string;
    path?: string;
  }): boolean =>
    (req.method !== "GET" && req.method !== "HEAD") ||
    (req.path ?? "").startsWith("/api/") ||
    (req.path ?? "").startsWith("/proxy") ||
    (req.path ?? "").startsWith("/v1/"),
  message: { error: "Too many requests. Please retry shortly." },
});

app.use((req: Request, res, next) => {
  res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  next();
});
app.use("/api", createRemoteCorsMiddleware());

app.use(publicContentLimiter, async (req: Request, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD") return next();

  if (
    req.path.startsWith("/api/") ||
    req.path.startsWith("/proxy") ||
    req.path.startsWith("/v1/")
  ) {
    return next();
  }

  if (req.path === "/" || req.path === "") return next();

  try {
    let safePath;
    try {
      safePath = decodeURIComponent(req.path);
    } catch {
      return next();
    }
    const resolvedPath = path.normalize(path.join(distDir, safePath));
    if (!resolvedPath.startsWith(distDir)) return next();

    let stats;
    try {
      stats = await fs.stat(resolvedPath);
    } catch {
      return next();
    }

    if (!stats.isFile()) return next();

    const fileName = path.basename(resolvedPath);
    const ext = path.extname(fileName).toLowerCase();

    if (
      resolvedPath.includes("/assets/") ||
      resolvedPath.includes("\\assets\\") ||
      HASHED_ASSET_REGEX.test(fileName)
    ) {
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    } else if (
      fileName.endsWith(".html") ||
      fileName === "sw.js" ||
      fileName === "manifest.json"
    ) {
      res.setHeader("Cache-Control", "no-cache, must-revalidate");
    } else res.setHeader("Cache-Control", "public, max-age=86400");

    const etag = `"${stats.mtimeMs.toString(36)}-${stats.size.toString(36)}"`;
    res.setHeader("ETag", etag);
    const ifNoneMatch = String(req.headers["if-none-match"] || "");
    if (
      ifNoneMatch &&
      ifNoneMatch
        .split(",")
        .map((v: string) => v.trim())
        .includes(etag)
    ) {
      res.status(304).end();
      return;
    }

    if (STATIC_MIME_TYPES[ext]) {
      res.setHeader("Content-Type", STATIC_MIME_TYPES[ext]);
    }

    const acceptEncoding = String(req.headers["accept-encoding"] || "");
    const canGzip =
      COMPRESSIBLE_EXTENSIONS.has(ext) &&
      stats.size >= 1024 &&
      /(^|,|\s)gzip(\s|,|;|$)/i.test(acceptEncoding);

    if (req.method === "HEAD") {
      res.status(200).end();
      return;
    }

    if (canGzip) {
      res.setHeader("Content-Encoding", "gzip");
      res.setHeader("Vary", "Accept-Encoding");
      const gzipStream = zlib.createGzip({ level: 6 });
      const fileStream = fsSync.createReadStream(resolvedPath);
      fileStream.on("error", (err) => next(err));
      gzipStream.on("error", (err) => next(err));
      fileStream.pipe(gzipStream).pipe(res);
    } else {
      res.setHeader("Content-Length", stats.size);
      const fileStream = fsSync.createReadStream(resolvedPath);
      fileStream.on("error", (err) => next(err));
      fileStream.pipe(res);
    }
  } catch (error) {
    next(error);
  }
});
app.use((req: Request, res, next) => {
  if (isLargeStorageJsonRequest(req)) {
    next();
    return;
  }
  defaultJsonParser(req, res, next);
});
app.use((req: Request, res, next) => {
  if (
    isStreamingAssetWriteRequest(req) ||
    isStorageSyncChunkRequest(req) ||
    isLocalBackupImportUploadRequest(req)
  ) {
    return next();
  }

  rawBodyParser(req, res, next);
});
app.use(express.text({ limit: "100mb" }));
import { pipeline } from "stream/promises";
import { once } from "events";
import * as https from "https";
const sslPath = path.join(import.meta.dirname, "ssl/certificate");
const hubURL = "https://sv.risuai.xyz";
import { loadSharp } from "./util/runtimeModules.ts";

let password = "";
let knownPublicKeysHashes: string[] = [];

const savePath = process.env.RISU_SAVE_PATH
  ? path.resolve(process.env.RISU_SAVE_PATH)
  : path.join(process.cwd(), "save");
if (!existsSync(savePath)) mkdirSync(savePath);

const storageSyncRoot = path.join(savePath, "__storage_sync");
const storageSyncPersistence = new StorageSyncSessionPersistence(
  storageSyncRoot,
);
const storageSyncStaging = new StorageSyncStagingStore(storageSyncRoot);
const storageSyncSqlStaging = new StorageSyncSqlStagingStore(storageSyncRoot);
const localBackupDatabaseStreamStore = new LocalBackupDatabaseStreamStore(
  path.join(savePath, "__local_backup_database_stream"),
  {
    createValidationState: () => ({
      sourceRevision: null as number | null,
      entityPhase: false,
    }),
    cloneValidationState: (state: SqlValidationState) => ({ ...state }),
    decodeRecord: (value: unknown) =>
      decodeStorageSyncValue(
        value,
      ) as import("./sync/storageSyncSqlRecords.ts").StorageSyncSqlRecord,
    encodeRecord: encodeStorageSyncValue,
    validateRecord: validateStorageSyncSqlRecord,
    getSourceRevision: (state: SqlValidationState) => state.sourceRevision,
  },
);
const localBackupImportJobs = new LocalBackupImportJobStore();
const localBackupImportStagingRoot = path.join(
  savePath,
  "__local_backup_import",
);
fsSync.rmSync(localBackupImportStagingRoot, { recursive: true, force: true });
const localBackupImportStaging = new BackupImportStagingStore(
  localBackupImportStagingRoot,
);
const localBackupImportUploadRoot = path.join(
  savePath,
  "__local_backup_import_upload",
);
fsSync.rmSync(localBackupImportUploadRoot, { recursive: true, force: true });
const localBackupImportUploads = new BackupImportUploadStore(
  localBackupImportUploadRoot,
);
const storageSyncRecovery = new StorageSyncRecoveryStore(
  path.join(savePath, "__storage_sync_recovery"),
);
const storageSyncFinalizeGate = new StorageSyncFinalizeGate();
const storageSyncSessions = new StorageSyncSessionManager({
  initialSessions: storageSyncPersistence.loadActiveSessions(),
  onCreate: (session: LegacyObject) => storageSyncPersistence.saveBase(session),
  onExpire: (id: string) => storageSyncPersistence.cleanup(id),
});

async function getStorageSyncSession(sessionId: string) {
  const session = storageSyncSessions.get(sessionId);
  if (!session || !session.needsHydration) return session;
  if (!session.hydrationPromise) {
    session.hydrationPromise = (async () => {
      await storageSyncStaging.hydrateSession(session);
      const assetStatus = session.status;
      await storageSyncSqlStaging.hydrateSession(session);
      if (session.assets && assetStatus !== "assets-ready") {
        session.status = assetStatus;
      }

      session.needsHydration = false;
    })().finally(() => {
      delete session.hydrationPromise;
    });
  }

  await session.hydrationPromise;
  return session;
}
configureVectorIndexPersistence(path.join(savePath, "__vector_indexes"));

const realtimeEventHub = createRealtimeEventHub();
const pushNotificationManager = createPushNotificationManager({
  saveDir: savePath,
  logger: console,
});
const modelJobManager = createModelJobManager({
  saveDir: savePath,
  logger: console,
  onEvent: (phase, job: LegacyObject, context) => {
    realtimeEventHub.broadcast("model-job", {
      phase,
      job,
      sourceClientId: normalizeClientId(context?.sourceClientId),
    });
    // The page cannot raise notifications once the browser suspends it, so
    // the finished-generation push is sent from here instead.
    if (phase === "terminal" && job?.status === "done") {
      void pushNotificationManager.notifyChatResponse({
        title: "RisuAI",
        body: "Response ready",
        chatId: job.chatId,
        generationId: job.generationId,
      });
    }
  },
});
const nodeChatExecutor = createNodeChatExecutor();
const nodeProviderExecutor = createNodeProviderExecutor();
const hypaMemoryExecutor = createHypaMemoryExecutor();
const postgresConfigPath = path.join(savePath, "__postgres_config.json");
const postgresManagedByEnvironment = Boolean(process.env.DATABASE_URL);
// 저장소가 환경 변수로 관리되는지 (세 vendor 공통)
// dbVendor는 아래 createServerStorage 후에 확정되므로, 초기값은 postgresManagedByEnvironment로.
let storageManagedByEnvironment = postgresManagedByEnvironment;
const postgresConfigExists = existsSync(postgresConfigPath);
const postgresBootstrapUrl = process.env.RISU_POSTGRES_BOOTSTRAP_URL || "";

function readStoredPostgresConfig() {
  if (!existsSync(postgresConfigPath)) {
    return { enabled: false, connectionString: "", poolMax: 10 };
  }

  try {
    const parsed = JSON.parse(readFileSync(postgresConfigPath, "utf8"));
    return {
      enabled: parsed.enabled === true,
      connectionString:
        typeof parsed.connectionString === "string"
          ? parsed.connectionString
          : "",
      poolMax:
        Number.isSafeInteger(parsed.poolMax) && parsed.poolMax > 0
          ? parsed.poolMax
          : 10,
    };
  } catch (error) {
    throw new Error(
      `Could not read PostgreSQL server configuration: ${toServerError(error).message}`,
    );
  }
}

const storedPostgresConfig = readStoredPostgresConfig();
const environmentPoolMax = Number.parseInt(
  process.env.RISU_POSTGRES_POOL_MAX || "10",
  10,
);
const initialPoolMax =
  Number.isSafeInteger(environmentPoolMax) && environmentPoolMax > 0
    ? environmentPoolMax
    : 10;
let postgresServerConfig = postgresManagedByEnvironment
  ? {
    enabled: process.env.RISU_POSTGRES_ENABLED !== "false",
    connectionString: process.env.DATABASE_URL,
    poolMax: initialPoolMax,
  }
  : !postgresConfigExists && postgresBootstrapUrl
    ? {
      enabled: true,
      connectionString: postgresBootstrapUrl,
      poolMax: initialPoolMax,
    }
    : storedPostgresConfig;

// 저장소 드라이버: vendor(postgres/oracle)에 따른 구현체 생성.
// 기존 postgresStorage 호환성: postgresStorage 변수는 팩토리 결과의 .storage를 가리킴.
// applyDbConfig API로 재할당되므로 let 선언.
let {
  storage: postgresStorage,
  vendor: dbVendor,
}: { storage: ServerSqlStorage; vendor: SqlVendor } = await createServerStorage(
  savePath,
  {
    // 기존 PostgreSQL 설정 호환성
    postgresConfig: postgresServerConfig,
  },
);
/**
 * Realtime and backup observer for storage writes. It sits at the client
 * boundary instead of inside the storage, so the same driver still serves the
 * web worker and `ISqlStorage` keeps no callback channel.
 * 저장소 쓰기에 대한 실시간·백업 관찰자입니다. 저장소 내부가 아니라 클라이언트
 * 경계에 있으므로, 같은 드라이버가 웹 워커도 계속 서빙하고 `ISqlStorage`에는
 * 콜백 채널이 남지 않습니다.
 */
const storageObserver = createStorageMutationObserver({
  broadcast: (event) => realtimeEventHub.broadcast("database-change", event),
  mirrorCommit: (commit) => {
    void awaitBackgroundMirror(() => mirrorCommitToBackup(commit));
  },
});
const databaseMutations = createBulkRestoreMutations((event) =>
  realtimeEventHub.broadcast("database-change", event),
);

/**
 * Commits a batch that server code produced itself, such as an illustration
 * write, and reports it the same way an RPC call is reported.
 * 일러스트 쓰기처럼 서버 코드가 직접 만든 배치를 커밋하고, RPC 호출과 같은 방식으로
 * 보고합니다.
 *
 * @param commit - Batch to write. 기록할 배치입니다.
 * @returns The commit result. 커밋 결과입니다.
 */
async function commitFromServer(commit: SqlCommit): Promise<SqlCommitResult> {
  const result = await postgresStorage.commit(commit);
  storageObserver.notifyCommit(commit, result.revision, null);
  return result;
}
// vendor 확정 후 환경 변수 관리 여부 갱신
storageManagedByEnvironment = isStorageManagedByEnvironment(dbVendor);

let primaryStorageRuntime: PrimaryStorageRuntime = {
  status: postgresStorage.isEnabled() ? "starting" : "unconfigured",
  vendor: dbVendor,
  error: null,
  attemptStartedAt: null,
  readyAt: null,
};
let primaryStorageAttempt: {
  storage: ServerSqlStorage;
  rawPromise: Promise<void>;
  guardedPromise: Promise<void>;
} | null = null;

function createPrimaryStorageFailure(error: ServerError) {
  // Callers narrow with toServerError() so the vendor fields stay readable.
  const rawCode = typeof error?.code === "string" ? error.code : "";
  const message = sanitizeSensitiveText(
    toServerError(error).message || "Unknown database error",
  );
  return {
    code: rawCode || "storage_connection_failed",
    message,
    hint: startupErrorHint(error),
    operation: sanitizeSensitiveText(
      error?.startupOperation || "initialize SQL storage",
    ),
    failedAt: new Date().toISOString(),
  };
}

function setPrimaryStorageRuntime(
  status: PrimaryStorageRuntime["status"],
  error: PrimaryStorageFailure | null = null,
) {
  primaryStorageRuntime = {
    status,
    vendor: dbVendor,
    error,
    attemptStartedAt:
      status === "starting"
        ? new Date().toISOString()
        : primaryStorageRuntime.attemptStartedAt,
    readyAt:
      status === "ready"
        ? new Date().toISOString()
        : primaryStorageRuntime.readyAt,
  };
}

function getPrimaryStorageRuntimeResponse() {
  return {
    status: primaryStorageRuntime.status,
    vendor: primaryStorageRuntime.vendor,
    error: primaryStorageRuntime.error,
    attemptStartedAt: primaryStorageRuntime.attemptStartedAt,
    readyAt: primaryStorageRuntime.readyAt,
  };
}

function isPrimaryStorageReady() {
  return primaryStorageRuntime.status === "ready";
}

async function initializePrimaryStorage(
  storage: ServerSqlStorage,
  vendor: SqlVendor,
  operation = `initialize ${vendor} storage`,
) {
  if (!storage.isEnabled()) {
    if (storage === postgresStorage) setPrimaryStorageRuntime("unconfigured");
    return false;
  }

  if (primaryStorageAttempt?.storage === storage) {
    return await primaryStorageAttempt.guardedPromise;
  }

  if (storage === postgresStorage) setPrimaryStorageRuntime("starting");
  const rawPromise = Promise.resolve().then(async () => {
    await storage.init();
    // A timed-out initialization may finish after the HTTP server starts.
    // Keep application APIs gated until restore staging is reconciled.
    if (storage === postgresStorage && assetStorageInitialized) {
      await postgresStorage.restore.abort();
    }
  });
  const guardedPromise = runStartupStage(
    {
      scope: "Server startup",
      operation,
      detail: describeStorageTarget(vendor, storage),
      timeoutMs: storageStartupSettings.startupTimeoutMs,
      heartbeatMs: storageStartupSettings.heartbeatMs,
    },
    () => rawPromise,
  );
  const attempt = { storage, rawPromise, guardedPromise };
  primaryStorageAttempt = attempt;

  rawPromise
    .then(
      () => {
        if (storage === postgresStorage) {
          setPrimaryStorageRuntime("ready");
          console.log(`[Server startup] ${vendor} storage became ready.`);
        } else if (typeof storage.close === "function") {
          void storage.close().catch(() => { });
        }
      },
      (error: ServerError) => {
        if (storage === postgresStorage) {
          setPrimaryStorageRuntime(
            "degraded",
            createPrimaryStorageFailure(toServerError(error)),
          );
        }
      },
    )
    .finally(() => {
      if (primaryStorageAttempt === attempt) primaryStorageAttempt = null;
    });

  try {
    await guardedPromise;
    return true;
  } catch (error) {
    if (storage === postgresStorage) {
      setPrimaryStorageRuntime("degraded", createPrimaryStorageFailure(toServerError(error)));
    }

    throw error;
  }
}

const recoveryApiPrefixes = [
  "/api/client-capabilities",
  "/api/health",
  "/api/test_auth",
  "/api/login",
  "/api/crypto",
  "/api/set_password",
  "/api/db-config",
  "/api/postgres-config",
];

function isRecoveryApiRequest(req: Request) {
  const path = String(req.originalUrl || req.url || "").split("?", 1)[0];
  return recoveryApiPrefixes.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`),
  );
}

// SQL is the application's single source of truth. While it is unavailable,
// expose only the authentication/configuration surface needed to repair it.
// Static frontend files are registered before this middleware and remain
// available so the browser can render the recovery UI.
app.use("/api", (req: Request, res, next) => {
  if (isPrimaryStorageReady() || isRecoveryApiRequest(req)) {
    next();
    return;
  }
  res.status(503).send({
    error:
      "SQL storage is unavailable; restore the configured database connection before using application APIs.",
    code: "storage_unavailable",
    runtime: getPrimaryStorageRuntimeResponse(),
  });
});

function requestApiPath(req: Request) {
  return String(req.originalUrl || req.url || "").split("?", 1)[0];
}

function isFinalizeControlRequest(req: Request) {
  const path = requestApiPath(req);
  return (
    /^\/api\/storage-sync\/sessions\/[^/]+\/finalize$/.test(path) ||
    /^\/api\/local-backup\/database-stream\/sessions\/[^/]+\/finalize$/.test(
      path,
    ) ||
    isLocalBackupImportControlPath(path)
  );
}

// Restore mode allows reads to continue while the prepared database and assets
// are committed. Mutations are drained and then rejected until finalize ends,
// preventing user writes from being silently overwritten by the replacement.
app.use("/api", (req: Request, res, next) => {
  if (isReadOnlyRequestMethod(req.method) || isFinalizeControlRequest(req)) {
    next();
    return;
  }
  const leave = storageSyncFinalizeGate.enterRequest();
  if (!leave) {
    res.status(423).send({
      error: "Storage sync finalize is in progress; retry after it completes.",
      code: "storage_sync_finalizing",
      finalize: storageSyncFinalizeGate.status(),
    });
    return;
  }
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    leave();
  };
  res.once("finish", finish);
  res.once("close", finish);
  next();
});

// ─────────────────────────────────────────────────────────────────────────────
// 백업 데이터베이스 (메인 SQL DB → 백업 SQL DB 미러링/스냅샷)
// - 실시간 미러링: 메인 sync 성공 시 동일한 payload를 백업 DB에 적요 (직렬 큐)
// - 주기적 스냅샷: 간격마다 메인 전체를 백업 DB에 replaceAll 적요
// - 수동 전체 백업: /api/db-backup/resync
// 백업은 패시브 레플라이카이며, 단일 writer(이 서버)만 쓰기 때문에
// baseRevision은 실행 시점의 백업 revision으로 교체한다.
// ─────────────────────────────────────────────────────────────────────────────

let backupStorage: ServerSqlStorage | null = null;
let backupConfig: BackupConfig = {
  vendor: null,
  enabled: false,
  poolMax: 10,
  params: {},
  mirroring: { enabled: false },
  snapshot: { enabled: false, intervalMinutes: 60 },
};
const backupRuntime: BackupRuntime = {
  initialized: false,
  lastMirrorAt: null,
  lastMirrorError: null,
  lastSnapshotAt: null,
  lastSnapshotError: null,
  lastFullSyncAt: null,
  lastFullSyncError: null,
  inFlight: false,
};
let backupSnapshotTimer: ReturnType<typeof setInterval> | null = null;
let backupMirrorChain = Promise.resolve();

function delayMs(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

// 전체 payload 구성은 backupFullPayload.cjs 모듈에서 (테스트 가능성)
import { buildFullBackupPayload } from "../../../shared/backup/src/node/fullPayload.ts";

// 직렬 큐: 백업 DB로의 모든 쓰기는 순서를 보장하며 하나씩 수행.
// 실패는 재시도(백오프) 후 상태 기록만 남기고 큐는 계속 진행 (메인 저장에는 영향 없음).
// 반환되는 promise는 task별 결과를 전달: 성공 시 resolve, 최종 실패 시 reject.
function enqueueBackupWrite<T>(
  task: () => Promise<T>,
  label = "write",
): Promise<T | null> {
  const execute = async () => {
    if (!backupStorage?.isEnabled()) return null;
    backupRuntime.inFlight = true;
    const backoffs = [1000, 5000, 15000];
    let lastError = null;
    for (let attempt = 0; attempt <= backoffs.length; attempt++) {
      try {
        const result = await task();
        return result;
      } catch (error) {
        lastError = error;
        console.error(
          `[db-backup] ${label} failed (attempt ${attempt + 1}):`,
          toServerError(error).message,
        );
        if (attempt < backoffs.length) await delayMs(backoffs[attempt]);
      }
    }

    throw lastError;
  };
  return new Promise<T | null>((resolve, reject) => {
    backupMirrorChain = backupMirrorChain.then(async () => {
      try {
        const result = await execute();
        resolve(result);
      } catch (error) {
        if (label === "mirror") {
          backupRuntime.lastMirrorError = toServerError(error).message;
        } else if (label === "snapshot") {
          backupRuntime.lastSnapshotError = toServerError(error).message;
        } else {
          backupRuntime.lastFullSyncError = toServerError(error).message;
        }

        reject(error);
      } finally {
        backupRuntime.inFlight = false;
      }
      // 재투하 안 함: 큐의 다음 작업은 계속 진행
    });
  });
}

async function awaitBackgroundMirror(task: () => Promise<unknown>) {
  try {
    await enqueueBackupWrite(task, "mirror");
  } catch {
    // The primary write already succeeded. Waiting is for bounded memory and
    // ordering; backup failure remains observable through backupRuntime.
  }
}

/**
 * Replays one commit on the passive backup replica.
 *
 * The primary write already succeeded, so the replica gets the same commit with
 * only `baseRevision` replaced by the replica's current revision.
 * 커밋 하나를 패시브 백업 레플리카에 재생합니다. 프라이머리 쓰기는 이미 성공했으므로,
 * `baseRevision`만 레플리카의 현재 리비전으로 바꿔 같은 커밋을 적용합니다.
 *
 * @param commit - Commit accepted by the primary storage. 프라이머리 저장소가 받아들인 커밋입니다.
 */
async function mirrorCommitToBackup(commit: SqlCommit): Promise<void> {
  if (!backupStorage) return;
  const state = await backupStorage.getState();
  await backupStorage.commit({ ...commit, baseRevision: state.revision ?? 0 });
}

/**
 * Copies the whole primary database into the backup replica.
 *
 * A full snapshot is the only complete mirror: domain-level writes do not carry
 * a replayable commit, so they reach the replica through this path.
 * 프라이머리 데이터베이스 전체를 백업 레플리카로 복사합니다. 도메인 단위 쓰기는
 * 재생 가능한 커밋을 갖지 않으므로, 이 경로가 유일하게 완전한 미러입니다.
 *
 * @param onProgress - Optional progress reporter. 선택적 진행률 보고 함수입니다.
 * @returns Result summary, or a skip marker when the primary is empty.
 *   결과 요약이거나, 프라이머리가 비어 있을 때의 건너뜀 표시입니다.
 */
async function mirrorFullBackupToBackup(
  onProgress?: (event: import("./api/db/backup/routes.ts").BackupProgress) => void,
): Promise<import("./api/db/backup/routes.ts").BackupResult> {
  if (!backupStorage) return { skipped: "backup_not_configured" };

  onProgress?.({
    stage: "reading",
    message: "Reading data from main database...",
    percentage: 10,
  });
  const loaded = await postgresStorage.exportSnapshot();
  if (!loaded?.database) return { skipped: "primary_not_initialized" };

  onProgress?.({
    stage: "preparing",
    message: "Preparing backup data...",
    percentage: 30,
  });
  await backupStorage.replace(loaded.database, (stage, percentage) => {
    onProgress?.({
      stage,
      message: stage,
      percentage: percentage === undefined ? undefined : 40 + percentage * 55,
    });
  });

  const result = {
    success: true,
    revision: loaded.revision,
    settingsCount: 0,
    charactersCount: 0,
    chatsCount: 0,
    messagesCount: 0,
  };
  onProgress?.({
    stage: "done",
    message: "Backup complete",
    percentage: 100,
    ...result,
  });
  return result;
}

async function runBackupSnapshot() {
  return await mirrorFullBackupToBackup();
}

/**
 * Restores the backup replica into the main database.
 *
 * @param onProgress - Optional progress reporter. 선택적 진행률 보고 함수입니다.
 * @returns Result summary for the backup route. 백업 라우트에 반환할 결과 요약입니다.
 */
async function restoreBackupToMainDatabase(
  onProgress?: (event: import("./api/db/backup/routes.ts").BackupProgress) => void,
): Promise<import("./api/db/backup/routes.ts").BackupResult> {
  if (!backupStorage) throw new Error("Backup database is not configured");

  onProgress?.({
    stage: "reading",
    message: "Reading data from backup database...",
    percentage: 10,
  });
  const loaded = await backupStorage.exportSnapshot();
  if (!loaded?.database) {
    throw new Error("Backup database has no valid data to restore");
  }

  onProgress?.({
    stage: "preparing",
    message: "Preparing data for main database restore...",
    percentage: 30,
  });
  await postgresStorage.replace(loaded.database, (stage, percentage) => {
    onProgress?.({
      stage,
      message: stage,
      percentage: percentage === undefined ? undefined : 40 + percentage * 55,
    });
  });

  const result = {
    success: true,
    revision: postgresStorage.getRevision(),
    settingsCount: 0,
    charactersCount: 0,
    chatsCount: 0,
    messagesCount: 0,
  };
  onProgress?.({
    stage: "done",
    message: "Restore complete",
    percentage: 100,
    ...result,
  });
  return result;
}

async function activateBackupStorage(storage: ServerSqlStorage) {
  await storage.init();
  backupStorage = storage;
  backupRuntime.initialized = true;
  backupRuntime.lastFullSyncError = null;
}

// 부팅 시 설정 파일의 backup 섹션으로 백업 storage 생성 (실패해도 서버 기동은 유지)
async function loadBackupStorageFromConfig() {
  try {
    const stored = readStoredDbConfig(savePath);
    if (!stored.backup || !stored.backup.vendor || !stored.backup.enabled) {
      return;
    }

    if (!isVendorConfigComplete(stored.backup.vendor, stored.backup.params)) {
      console.warn(
        "[db-backup] Stored backup configuration is incomplete; skipping backup storage.",
      );
      return;
    }
    backupConfig = stored.backup;
    const storage = await instantiateVendorStorage(
      stored.backup.vendor,
      stored.backup.params,
      {
        poolMax: stored.backup.poolMax,
      },
    );
    activateBackupStorage(storage)
      .then(() => {
        console.log(
          `[db-backup] Backup storage ready (vendor: ${backupConfig.vendor}).`,
        );
        syncBackupSnapshotTimer();
      })
      .catch((error: ServerError) => {
        console.error(
          "[db-backup] Failed to initialize backup storage at startup:",
          toServerError(error).message,
        );
        backupStorage = null;
        backupRuntime.initialized = false;
        backupRuntime.lastFullSyncError = `startup: ${toServerError(error).message}`;
      });
  } catch (error) {
    console.error(
      "[db-backup] Failed to read backup configuration:",
      toServerError(error).message,
    );
  }
}

// 스냅샷 타이머를 현재 설정에 맞게 (재)설정
function syncBackupSnapshotTimer() {
  if (backupSnapshotTimer) {
    clearInterval(backupSnapshotTimer);
    backupSnapshotTimer = null;
  }
  if (!backupStorage?.isEnabled() || !backupConfig.snapshot?.enabled) return;

  const intervalMinutes = Math.max(
    MIN_BACKUP_SNAPSHOT_INTERVAL_MINUTES,
    backupConfig.snapshot.intervalMinutes || 60,
  );
  backupSnapshotTimer = setInterval(
    () => {
      enqueueBackupWrite(
        () =>
          runBackupSnapshot().then((result) => {
            backupRuntime.lastSnapshotAt = new Date().toISOString();
            backupRuntime.lastSnapshotError = null;
            return result;
          }),
        "snapshot",
      );
    },
    intervalMinutes * 60 * 1000,
  );
  backupSnapshotTimer.unref?.();
}

// 백업 설정 해제: 타이머 정지, 풀 close, 설정 섹션 제거
async function deactivateBackupStorage() {
  if (backupSnapshotTimer) {
    clearInterval(backupSnapshotTimer);
    backupSnapshotTimer = null;
  }
  const previous = backupStorage;
  backupStorage = null;
  backupConfig = {
    vendor: null,
    enabled: false,
    poolMax: 10,
    params: {},
    mirroring: { enabled: false },
    snapshot: { enabled: false, intervalMinutes: 60 },
  };
  backupRuntime.initialized = false;
  if (previous && typeof previous.close === "function") {
    try {
      await previous.close();
    } catch (e) { }
  }
}

loadBackupStorageFromConfig();

const assetStorageManager = new AssetStorageManager(savePath);
let assetStorageInitialized = false;
function getPrimaryDatabaseIdentity() {
  let postgresTarget = null;
  if (dbVendor === "postgres") {
    try {
      const target = new URL(
        postgresServerConfig.connectionString || "",
      );
      postgresTarget = {
        username: decodeURIComponent(target.username || ""),
        hostname: target.hostname,
        port: target.port || "5432",
        database: decodeURIComponent(target.pathname.replace(/^\//, "")),
      };
    } catch {
      postgresTarget = {
        target: describeStorageTarget(dbVendor, postgresStorage),
      };
    }
  }

  const identity =
    dbVendor === "postgres"
      ? {
        vendor: dbVendor,
        target: postgresTarget,
      }
      : dbVendor === "oracle"
        ? {
          vendor: dbVendor,
          user: postgresStorage.user || null,
          tnsAlias: postgresStorage.tnsAlias || null,
        }
        : {
          vendor: dbVendor,
          server: postgresStorage.server || null,
          database: postgresStorage.database || null,
          user: postgresStorage.user || null,
          port: postgresStorage.port || null,
        };
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(identity))
    .digest("hex");
}

async function reconcileLocalBackupRestoreState() {
  if (!assetStorageInitialized || !isPrimaryStorageReady()) return;
  await postgresStorage.restore.abort();
}

function getAssetCatalogSourceId() {
  const storage = assetStorageManager.getStorage();
  if (storage.type !== "s3") return null;
  const config =
    assetStorageManager.s3Config || assetStorageManager.config || {};
  return JSON.stringify({
    type: "s3",
    endpoint: config.endpoint || "aws",
    bucket: config.bucket || "risuai-assets",
    scope: "full-bucket",
  });
}

/**
 * Whether the SQL asset catalog can be used as the source of asset keys.
 *
 * @returns `true` when SQL storage is active. SQL 저장소가 활성 상태이면 `true`입니다.
 */
function canUseAssetCatalog(): boolean {
  return postgresStorage.isEnabled();
}

/**
 * Reads every catalog key under a prefix, page by page.
 *
 * The paged contract exists so callers cannot accidentally hold the whole key
 * list; this helper keeps that bound and returns the keys the legacy callers
 * expect.
 * 접두사 아래 모든 카탈로그 키를 페이지 단위로 읽습니다. 전체 키 목록을 실수로
 * 붙잡지 못하도록 계약이 페이징되어 있으며, 이 헬퍼는 그 상한을 지키면서 기존
 * 호출자가 기대하는 키 배열을 돌려줍니다.
 *
 * @param prefix - Key prefix to filter by. 필터로 사용할 키 접두사입니다.
 * @returns Every matching key in catalog order. 카탈로그 순서의 모든 일치 키입니다.
 */
async function listAllCatalogKeys(prefix: string): Promise<string[]> {
  const total = await postgresStorage.assetCatalog.count(prefix);
  const keys: string[] = [];
  const pageSize = 1000;
  for (let offset = 0; offset < total; offset += pageSize) {
    const page = await postgresStorage.assetCatalog.page(prefix, {
      offset,
      limit: pageSize,
    });
    for (const entry of page.entries) keys.push(entry.key);
    if (!page.hasMore) break;
  }
  return keys;
}

/**
 * Reads every catalog entry, page by page.
 *
 * @returns Every catalog entry in catalog order. 카탈로그 순서의 모든 엔트리입니다.
 */
async function listAllCatalogEntries(): Promise<AssetCatalogEntry[]> {
  const total = await postgresStorage.assetCatalog.count();
  const entries: AssetCatalogEntry[] = [];
  const pageSize = 1000;
  for (let offset = 0; offset < total; offset += pageSize) {
    const page = await postgresStorage.assetCatalog.page("", {
      offset,
      limit: pageSize,
    });
    entries.push(...page.entries);
    if (!page.hasMore) break;
  }
  return entries;
}

async function resolveCatalogedAssetKeys(
  storage: AssetStorage,
  prefix = "assets/",
  forceResync = false,
) {
  const sourceId = getAssetCatalogSourceId();
  if (!sourceId || !canUseAssetCatalog()) {
    return { keys: await storage.list(prefix), source: "storage" };
  }

  try {
    const state = await postgresStorage.assetCatalog.state();
    const initialized =
      !forceResync && state.initialized && state.sourceId === sourceId;
    if (initialized) {
      return {
        keys: await listAllCatalogKeys(prefix),
        source: "catalog",
      };
    }

    // Uninitialized (or forced): mirror the entire bucket so an
    // "initialized" catalog always means a complete listing.
    const fresh = await storage.getAssetDetails();
    await postgresStorage.assetCatalog.replaceAll(
      fresh.assets.map((asset: AssetEntry) => ({
        key: asset.key,
        size: asset.size,
      })),
      sourceId,
    );
    const keys = fresh.assets
      .map((asset: AssetEntry) => asset.key)
      .filter((key: string) => !prefix || key.startsWith(prefix));
    return { keys, source: "storage-sync" };
  } catch (error) {
    console.warn(
      "[asset-catalog] SQL catalog unavailable; falling back to storage listing:",
      toServerError(error).message,
    );
    return { keys: await storage.list(prefix), source: "storage-fallback" };
  }
}

// Full-bucket catalog (re)synchronization. Lists S3 once and replaces every
// catalog row. Used by the explicit resync endpoint, post-migration sync, and
// the storage explorer's one-time initialization.
async function resyncAssetCatalogFull() {
  const storage = assetStorageManager.getStorage();
  if (storage.type !== "s3" || !assetStorageManager.s3Storage) {
    throw new Error("S3 storage is not active");
  }

  const sourceId = getAssetCatalogSourceId();
  if (!sourceId || !canUseAssetCatalog()) {
    throw new Error("SQL asset catalog is unavailable");
  }

  const fresh = await storage.getAssetDetails();
  const count = await postgresStorage.assetCatalog.replaceAll(
    fresh.assets.map((asset: AssetEntry) => ({
      key: asset.key,
      size: asset.size,
    })),
    sourceId,
  );
  return { count, source: "storage-sync" };
}

// Asset details for the storage explorer are catalog-only. An empty or
// uninitialized catalog is reported to the client so the user can explicitly
// approve the S3 listing required to populate it.
async function getCatalogedAssetDetails() {
  if (!assetStorageManager.s3Storage) return null;
  const sourceId = getAssetCatalogSourceId();
  if (!sourceId) return null;
  const config =
    assetStorageManager.s3Config || assetStorageManager.config || {};
  const state = await postgresStorage.assetCatalog.state();
  let assets: AssetEntry[] = [];
  if (state.initialized && state.sourceId === sourceId) {
    assets = (await listAllCatalogEntries()).map((entry) => ({
      key: entry.key,
      size: entry.size ?? 0,
      mtime: entry.updatedAt ?? 0,
    }));
  }
  return {
    storageType: "s3",
    bucketName: config.bucket || "",
    endpoint: config.endpoint || "AWS Standard",
    totalObjects: assets.length,
    totalSizeBytes: assets.reduce(
      (sum: number, asset: AssetEntry) => sum + (asset.size || 0),
      0,
    ),
    assets,
    listSource: "catalog",
    catalogEmpty: assets.length === 0,
  };
}

// S3 remove() also deletes the derived thumbnail for every removed image, so
// catalog cleanup must account for those keys as well.
function deriveCatalogDeleteKeys(keys: unknown[]) {
  const result = [];
  for (const key of keys) {
    if (typeof key !== "string" || key.length === 0) continue;
    result.push(key);
    if (!key.startsWith("thumbnails/")) {
      result.push(`thumbnails/${key}_128x128.webp`);
    }
  }
  return result;
}

/**
 * Records uploaded assets in the SQL catalog.
 *
 * @param entries - Asset entries reported by the blob store. 블롭 저장소가 보고한 자산 항목입니다.
 * @param options - `throwOnError` propagates the failure to the caller.
 *   `throwOnError`이면 실패를 호출자에게 전파합니다.
 */
async function upsertAssetCatalogEntries(
  entries: AssetEntry[],
  options: { throwOnError?: boolean } = {},
) {
  const assetEntries = (Array.isArray(entries) ? entries : []).filter(
    (entry) => typeof entry?.key === "string" && entry.key.length > 0,
  );
  if (assetEntries.length === 0 || !canUseAssetCatalog()) {
    return;
  }
  try {
    await postgresStorage.assetCatalog.upsert(assetEntries);
  } catch (error) {
    console.warn(
      "[asset-catalog] Failed to record uploaded assets:",
      toServerError(error).message,
    );
    if (options.throwOnError) throw error;
  }
}

async function upsertAssetCatalogKey(key: string, size: number | null = null) {
  await upsertAssetCatalogEntries([{ key, size }]);
}

/**
 * Deletes asset keys from the SQL catalog.
 *
 * @param keys - Candidate keys; non-string values are ignored. 후보 키입니다.
 *   문자열이 아닌 값은 무시합니다.
 */
async function removeAssetCatalogKeys(keys: unknown[]) {
  const assetKeys = (Array.isArray(keys) ? keys : []).filter(
    (key): key is string => typeof key === "string" && key.length > 0,
  );
  if (assetKeys.length === 0 || !canUseAssetCatalog()) {
    return;
  }
  try {
    await postgresStorage.assetCatalog.remove(assetKeys);
  } catch (error) {
    console.warn(
      "[asset-catalog] Failed to remove keys:",
      toServerError(error).message,
    );
  }
}

const passwordPath = path.join(savePath, "__password");
if (existsSync(passwordPath)) password = readFileSync(passwordPath, "utf-8");

const knownPublicKeysPath = path.join(
  savePath,
  "__known_public_key_hashes.json",
);
if (existsSync(knownPublicKeysPath)) {
  const knownPublicKeysRaw = readFileSync(knownPublicKeysPath, "utf-8");
  knownPublicKeysHashes = JSON.parse(knownPublicKeysRaw);
}

const authCodePath = path.join(savePath, "__authcode");
const hexRegex = /^[0-9a-fA-F]+$/;
const PROXY_STREAM_DEFAULT_TIMEOUT_MS = 600000;
const PROXY_STREAM_MAX_TIMEOUT_MS = 3600000;
const PROXY_STREAM_DEFAULT_HEARTBEAT_SEC = 15;
const PROXY_STREAM_HEARTBEAT_MIN_SEC = 5;
const PROXY_STREAM_HEARTBEAT_MAX_SEC = 60;
const PROXY_STREAM_GC_INTERVAL_MS = 60000;
const PROXY_STREAM_DONE_GRACE_MS = 10000;
const PROXY_STREAM_MAX_ACTIVE_JOBS = Math.max(
  1,
  Number.parseInt(process.env.RISUAI_PROXY_MAX_JOBS || "16", 10) || 16,
);
const PROXY_STREAM_MAX_PENDING_EVENTS = Math.max(
  1,
  Number.parseInt(process.env.RISUAI_PROXY_PENDING_EVENTS || "128", 10) || 128,
);
const PROXY_STREAM_MAX_PENDING_BYTES = Math.max(
  64 * 1024,
  Number.parseInt(
    process.env.RISUAI_PROXY_PENDING_BYTES || String(512 * 1024),
    10,
  ) || 512 * 1024,
);
const PROXY_STREAM_MAX_BODY_BASE64_BYTES = 8 * 1024 * 1024;
const proxyStreamJobs = new Map<string, ProxyStreamJob>();

/**
 * Whether the request may carry a storage mutation payload large enough to need
 * the dedicated body limit and the serialized parser queue.
 *
 * Every storage write now travels through the single storage RPC endpoint, so
 * the check is one path rather than a list of legacy endpoints.
 * 저장소 뮤테이션 페이로드가 전용 본문 한도와 직렬화된 파서 큐를 필요로 할 만큼
 * 큰지 판단합니다. 모든 저장소 쓰기가 단일 RPC 엔드포인트로 모였으므로, 검사는
 * 레거시 엔드포인트 목록이 아니라 경로 하나입니다.
 */
function isLargeStorageJsonRequest(req: Request): boolean {
  return req.method === "POST" && req.path === "/api/v1/storage/rpc";
}

let largeJsonRequestTail = Promise.resolve();
function serializeLargeJsonRequests(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  let release: () => void;
  const previous = largeJsonRequestTail;
  largeJsonRequestTail = new Promise((resolve) => {
    release = resolve;
  });
  previous.then(() => {
    let released = false;
    const releaseOnce = () => {
      if (released) return;
      released = true;
      release();
    };
    res.once("finish", releaseOnce);
    res.once("close", releaseOnce);
    next();
  }, next);
}

const authenticatedRouteLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20000,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many requests. Please retry shortly." },
});
const authRouteLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20000,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many requests. Please retry shortly." },
});
const loginRouteLimiter = rateLimit({
  windowMs: 30 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many attempts. Please wait and try again later." },
});
function isHex(str: unknown) {
  return (
    typeof str === "string" &&
    (hexRegex.test(str.toUpperCase().trim()) || str === "__password")
  );
}

async function sendCompressedJson(
  req: Request,
  res: Response,
  payload: unknown,
) {
  const acceptEncoding = normalizeAuthHeader(req.headers["accept-encoding"]);
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Vary", "Accept-Encoding");
  if (/(^|,|\s)gzip(\s|,|;|$)/i.test(acceptEncoding)) {
    res.setHeader("Content-Encoding", "gzip");
    await pipeline(
      createJsonStream(payload),
      zlib.createGzip({ level: 6 }),
      res,
    );
    return;
  }
  await pipeline(createJsonStream(payload), res);
}

function validatePostgresConnectionString(value: unknown) {
  if (typeof value !== "string" || value.length === 0 || value.length > 4096) {
    throw new PostgresPayloadError(
      "PostgreSQL connection string must contain 1 to 4096 characters",
    );
  }

  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new PostgresPayloadError(
      "PostgreSQL connection string is not a valid URL",
    );
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new PostgresPayloadError(
      "PostgreSQL connection string must use postgres:// or postgresql://",
    );
  }

  if (!parsed.hostname || !parsed.pathname || parsed.pathname === "/") {
    throw new PostgresPayloadError(
      "PostgreSQL connection string must include a host and database name",
    );
  }

  return value;
}

function maskPostgresConnectionString(value: string) {
  return value || "";
}

function normalizePostgresPoolMax(value: unknown) {
  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new PostgresPayloadError(
      "PostgreSQL pool size must be an integer from 1 to 100",
    );
  }

  return parsed;
}

async function persistPostgresServerConfig(config: {
  enabled: boolean;
  connectionString: string;
  poolMax: number;
}) {
  const temporaryPath = `${postgresConfigPath}.tmp`;
  await fs.writeFile(temporaryPath, JSON.stringify(config, null, 2), {
    mode: 0o600,
  });
  await fs.chmod(temporaryPath, 0o600);
  await fs.rename(temporaryPath, postgresConfigPath);
}

async function getPostgresConfigResponse() {
  let revision = null;
  let initialized = false;
  if (postgresStorage.isEnabled() && isPrimaryStorageReady()) {
    const state = await postgresStorage.getState();
    revision = state.revision;
    initialized = state.initialized;
  }
  return {
    enabled: postgresStorage.isEnabled(),
    configured: Boolean(postgresServerConfig.connectionString),
    managedByEnvironment: storageManagedByEnvironment,
    vendor: dbVendor,
    connectionDisplay: maskPostgresConnectionString(
      postgresServerConfig.connectionString,
    ),
    poolMax: postgresServerConfig.poolMax,
    revision,
    initialized,
    runtime: getPrimaryStorageRuntimeResponse(),
  };
}

async function hashJSON(json: unknown) {
  const hash = crypto.createHash("sha256");
  hash.update(JSON.stringify(json));
  return hash.digest("hex");
}

async function getAuthenticatedIndexScope(req: BaseRequest) {
  const authHeader = normalizeAuthHeader(req.headers["risu-auth"]);
  const parts = authHeader.split(".");
  if (parts.length !== 3) throw new TypeError("Invalid authentication token");
  const payload = JSON.parse(
    Buffer.from(parts[1], "base64url").toString("utf-8"),
  );
  if (!payload?.pub) {
    throw new TypeError("Authentication token has no public key");
  }
  return await hashJSON(payload.pub);
}

/**
 * The part of a request the header-based auth checks read.
 *
 * Express requests and the executors' minimal request contracts both satisfy it,
 * so the checks stay framework-free.
 * 헤더 기반 인증 검사가 읽는 요청 부분입니다. Express 요청과 실행기의 최소 요청
 * 계약 모두 이 타입을 만족하므로, 검사는 프레임워크에 묶이지 않습니다.
 */
interface AuthHeaderSource {
  headers: Record<string, string | string[] | undefined>;
}

function isAuthorizedRequest(req: AuthHeaderSource) {
  const authHeader = normalizeAuthHeader(req.headers["risu-auth"]);
  return !!authHeader && authHeader.trim() === password.trim();
}

function normalizeAuthHeader(authHeader: unknown) {
  if (Array.isArray(authHeader)) return authHeader[0] || "";

  return typeof authHeader === "string" ? authHeader : "";
}

async function isAuthorizedJwtHeader(authHeader: unknown) {
  try {
    const normalized = normalizeAuthHeader(authHeader);
    if (!normalized) return false;

    const [jsonHeaderB64, jsonPayloadB64, signatureB64] = normalized.split(".");

    if (!jsonHeaderB64 || !jsonPayloadB64 || !signatureB64) return false;

    const jsonHeader = JSON.parse(
      Buffer.from(jsonHeaderB64, "base64url").toString("utf-8"),
    );
    const jsonPayload = JSON.parse(
      Buffer.from(jsonPayloadB64, "base64url").toString("utf-8"),
    );
    const signature = Buffer.from(signatureB64, "base64url");

    const now = Math.floor(Date.now() / 1000);
    if (jsonPayload.exp < now) return false;

    const pubKeyHash = await hashJSON(jsonPayload.pub);
    if (!knownPublicKeysHashes.includes(pubKeyHash)) return false;

    if (jsonHeader.alg !== "ES256") return false;

    return await crypto.subtle.verify(
      {
        name: "ECDSA",
        hash: { name: "SHA-256" },
      },
      await crypto.subtle.importKey(
        "jwk",
        jsonPayload.pub,
        {
          name: "ECDSA",
          namedCurve: "P-256",
        },
        false,
        ["verify"],
      ),
      signature,
      Buffer.from(`${jsonHeaderB64}.${jsonPayloadB64}`),
    );
  } catch {
    return false;
  }
}

async function isAuthorizedProxyRequest(req: AuthHeaderSource) {
  if (isAuthorizedRequest(req)) return true;

  return await isAuthorizedJwtHeader(req.headers["risu-auth"]);
}

async function checkProxyAuth(req: BaseRequest, res: Response) {
  if (isAuthorizedRequest(req)) return true;

  return await checkAuth(req, res);
}

function getRequestTimeoutMs(timeoutHeader: IncomingHttpHeaders[string]) {
  const raw = Array.isArray(timeoutHeader) ? timeoutHeader[0] : timeoutHeader;
  if (!raw) return null;

  const timeoutMs = Number.parseInt(raw, 10);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return null;

  return timeoutMs;
}

function createTimeoutController(timeoutMs: number | null) {
  if (!timeoutMs) {
    return {
      signal: undefined,
      cleanup: () => { },
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  return {
    signal: controller.signal,
    cleanup: () => clearTimeout(timer),
  };
}

function normalizeProxyStreamTimeoutMs(timeoutMs: number) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return PROXY_STREAM_DEFAULT_TIMEOUT_MS;
  }

  const parsed = Math.max(1, Math.floor(timeoutMs));
  return Math.min(PROXY_STREAM_MAX_TIMEOUT_MS, parsed);
}

function normalizeHeartbeatSec(heartbeatSec: number | undefined) {
  if (!Number.isFinite(heartbeatSec)) return PROXY_STREAM_DEFAULT_HEARTBEAT_SEC;

  const parsed = Math.floor(Number(heartbeatSec));
  return Math.min(
    PROXY_STREAM_HEARTBEAT_MAX_SEC,
    Math.max(PROXY_STREAM_HEARTBEAT_MIN_SEC, parsed),
  );
}

function isPrivateIPv4Host(hostname: string) {
  const parts = hostname.split(".");
  if (parts.length !== 4) return false;

  const octets = parts.map((part: string) => Number.parseInt(part, 10));
  if (
    octets.some(
      (octet: number) => !Number.isInteger(octet) || octet < 0 || octet > 255,
    )
  ) {
    return false;
  }

  const [a, b] = octets;
  if (a === 10) return true;

  if (a === 127) return true;

  if (a === 0) return true;

  if (a === 192 && b === 168) return true;

  if (a === 172 && b >= 16 && b <= 31) return true;

  if (a === 169 && b === 254) return true;

  return false;
}

function isLocalNetworkHost(hostname: string) {
  if (typeof hostname !== "string" || hostname.trim() === "") return false;

  const normalizedHost = hostname
    .toLowerCase()
    .replace(/\.$/, "")
    .split("%")[0];
  if (
    normalizedHost === "localhost" ||
    normalizedHost === "::1" ||
    normalizedHost.endsWith(".local")
  ) {
    return true;
  }

  if (net.isIP(normalizedHost) === 4) return isPrivateIPv4Host(normalizedHost);

  if (net.isIP(normalizedHost) === 6) {
    if (normalizedHost.startsWith("::ffff:")) {
      const mapped = normalizedHost.substring(7);
      return net.isIP(mapped) === 4 && isPrivateIPv4Host(mapped);
    }
    if (normalizedHost.startsWith("fc") || normalizedHost.startsWith("fd")) {
      return true;
    }

    if (/^fe[89ab]/.test(normalizedHost)) return true;

    return normalizedHost === "::1";
  }

  return false;
}

function normalizeAuthenticatedProxyTarget(raw: unknown) {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    if (parsed.username || parsed.password) return null;
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return null;
  }
}

function normalizeHubProxyTarget(raw: unknown, base = hubURL) {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  try {
    const hub = new URL(hubURL);
    const target = new URL(raw, base);
    if (target.protocol !== "http:" && target.protocol !== "https:") {
      return null;
    }
    if (target.origin !== hub.origin) return null;
    if (target.username || target.password) return null;
    target.hash = "";
    return target.toString();
  } catch {
    return null;
  }
}

function sanitizeTargetUrl(raw: unknown) {
  if (typeof raw !== "string" || raw.trim() === "") return null;

  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }

    if (!isLocalNetworkHost(parsed.hostname)) return null;

    parsed.username = "";
    parsed.password = "";
    return parsed.toString();
  } catch {
    return null;
  } // lgtm[js/request-forgery]
}

function normalizeForwardHeaders(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};

  const normalized: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) {
    if (typeof key !== "string") continue;

    if (typeof value === "string") normalized[key] = value;
  }
  delete normalized["risu-auth"];
  delete normalized["risu-timeout-ms"];
  delete normalized["host"];
  delete normalized["connection"];
  delete normalized["content-length"];
  return normalized;
}

function normalizeProxyResponseHeaders(headers: IncomingHttpHeaders) {
  const normalized: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers || {})) {
    if (value === undefined) continue;

    normalized[key.toLowerCase()] = Array.isArray(value)
      ? value.join(", ")
      : String(value);
  }
  return normalized;
}

function requestLocalTargetStream(
  targetUrl: string,
  arg: UpstreamRequestArgs,
): Promise<UpstreamResponse> {
  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(targetUrl);
    const client = parsedUrl.protocol === "https:" ? https : http;
    const headers = normalizeForwardHeaders(arg.headers);
    if (!headers["host"]) headers["host"] = parsedUrl.host;

    if (arg.bodyBuffer && !headers["content-length"]) {
      headers["content-length"] = String(arg.bodyBuffer.length);
    }

    let settled = false;
    let cleanupAbort = () => { };
    const finishReject = (error: ServerError) => {
      if (settled) return;

      settled = true;
      cleanupAbort();
      reject(error);
    };

    const req = client.request(
      parsedUrl,
      {
        method: arg.method,
        headers,
      },
      (res: IncomingMessage) => {
        if (settled) {
          res.destroy();
          return;
        }
        settled = true;
        cleanupAbort();
        resolve({
          status: res.statusCode || 502,
          headers: normalizeProxyResponseHeaders(res.headers),
          body: res,
        });
      },
    );

    req.on("error", (error: ServerError) => {
      finishReject(error);
    });

    req.setTimeout(arg.timeoutMs, () => {
      req.destroy(
        new Error(`Upstream request timed out after ${arg.timeoutMs}ms`),
      );
    });

    if (arg.signal) {
      const onAbort = () => {
        const abortError = new Error("Proxy stream job aborted");
        abortError.name = "AbortError";
        req.destroy(abortError);
      };
      const signal = arg.signal;
      if (!signal) return;
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
      cleanupAbort = () => signal.removeEventListener("abort", onAbort);
    }

    if (arg.bodyBuffer && arg.method !== "GET" && arg.method !== "HEAD") {
      req.write(arg.bodyBuffer);
    }

    req.end();
  });
}

function createProxyStreamJob(
  arg: Pick<ProxyStreamArgs, "timeoutMs" | "heartbeatSec">,
) {
  const jobId = crypto.randomUUID();
  const timeoutMs = normalizeProxyStreamTimeoutMs(Number(arg.timeoutMs));
  const heartbeatSec = normalizeHeartbeatSec(arg.heartbeatSec);
  const controller = new AbortController();
  const createdAt = Date.now();
  const job: ProxyStreamJob = {
    id: jobId,
    createdAt,
    updatedAt: createdAt,
    done: false,
    cleanupAt: 0,
    clients: new Set(),
    pendingEvents: [],
    pendingBytes: 0,
    abortController: controller,
    deadlineAt: createdAt + timeoutMs,
    heartbeatSec,
    timeoutMs, // lgtm[js/request-forgery]
  };
  proxyStreamJobs.set(jobId, job);
  return job;
}

function pushJobEvent(job: ProxyStreamJob, event: LegacyObject) {
  job.updatedAt = Date.now();
  const text = JSON.stringify(event);
  if (job.clients.size === 0) {
    job.pendingEvents.push(text);
    job.pendingBytes += Buffer.byteLength(text);
    while (
      job.pendingEvents.length > PROXY_STREAM_MAX_PENDING_EVENTS ||
      job.pendingBytes > PROXY_STREAM_MAX_PENDING_BYTES
    ) {
      const removed = job.pendingEvents.shift();
      if (!removed) break;

      job.pendingBytes -= Buffer.byteLength(removed);
    }
    return;
  }
  for (const client of job.clients) {
    if (client.readyState === client.OPEN) client.send(text);
  }
}

function markJobDone(job: ProxyStreamJob) {
  if (job.done) return;

  job.done = true;
  job.cleanupAt = Date.now() + PROXY_STREAM_DONE_GRACE_MS;
}

function cleanupJob(jobId: string) {
  const job = proxyStreamJobs.get(jobId);
  if (!job) return;

  for (const client of job.clients) {
    try {
      client.close();
    } catch {
      // ignore
    }
  }

  proxyStreamJobs.delete(jobId);
}

async function runProxyStreamJob(job: ProxyStreamJob, arg: ProxyStreamArgs) {
  const targetUrl = sanitizeTargetUrl(arg.targetUrl);
  if (!targetUrl) {
    pushJobEvent(job, {
      type: "error",
      status: 400,
      message: "Blocked non-local target URL",
    });
    markJobDone(job);
    return;
  }

  const headers = normalizeForwardHeaders(arg.headers);
  if (!headers["x-forwarded-for"] && arg.clientIp) {
    headers["x-forwarded-for"] = arg.clientIp;
  }

  const bodyBuffer = arg.bodyBase64
    ? Buffer.from(arg.bodyBase64, "base64")
    : undefined;

  try {
    const upstreamResponse = await requestLocalTargetStream(targetUrl, {
      method: arg.method,
      headers,
      bodyBuffer,
      timeoutMs: job.timeoutMs,
      signal: job.abortController.signal,
    });

    const filteredHeaders: Record<string, string> = {};
    for (const [key, value] of Object.entries(upstreamResponse.headers)) {
      if (
        key === "content-security-policy" ||
        key === "content-security-policy-report-only" ||
        key === "clear-site-data"
      ) {
        continue;
      }

      filteredHeaders[key] = value;
    }

    pushJobEvent(job, {
      type: "upstream_headers",
      status: upstreamResponse.status,
      headers: filteredHeaders,
    });

    if (upstreamResponse.body) {
      for await (const value of upstreamResponse.body) {
        if (job.abortController.signal.aborted) break;

        if (value && value.length > 0) {
          pushJobEvent(job, {
            type: "chunk",
            dataBase64: Buffer.from(value).toString("base64"),
          });
        }
      }
    }

    pushJobEvent(job, { type: "done" });
    markJobDone(job);
  } catch (error) {
    const message =
      toServerError(error).name === "AbortError" ? "Proxy stream job aborted" : `${error}`;
    pushJobEvent(job, {
      type: "error",
      status: 504,
      message,
    });
    markJobDone(job);
  }
}

async function forwardUpstreamResponse(
  originalResponse: globalThis.Response,
  res: Response,
) {
  const head = new Headers(originalResponse.headers);
  head.delete("content-security-policy");
  head.delete("content-security-policy-report-only");
  head.delete("clear-site-data");
  head.delete("Cache-Control");
  head.delete("Content-Encoding");

  const contentType = (head.get("content-type") || "").toLowerCase();
  const isSSE = contentType.includes("text/event-stream");
  if (isSSE) {
    head.set("Cache-Control", "no-store, no-transform");
    head.set("Connection", "keep-alive");
    head.set("X-Accel-Buffering", "no");
    head.delete("content-length");
  }

  const headObj: Record<string, string> = {};
  for (const [k, v] of head) headObj[k] = v;

  res.header(headObj);
  res.status(originalResponse.status);

  if (!originalResponse.body) {
    res.end();
    return;
  }

  if (!isSSE) {
    await pipeline(originalResponse.body, res);
    return;
  }

  const reader = originalResponse.body.getReader();

  const onClose = () => {
    reader.cancel().catch(() => { });
  };
  res.on("close", onClose);

  if (typeof res.flushHeaders === "function") res.flushHeaders();

  try {
    while (!res.writableEnded) {
      const { done, value } = await reader.read();
      if (done) break;

      if (value && value.length > 0) res.write(Buffer.from(value));
    }
  } catch (error) {
    if (!res.writableEnded) throw error;
  } finally {
    res.off("close", onClose);
    if (!res.writableEnded) res.end();
  }
}

/**
 * Evaluates one authentication header without writing a response, so both
 * the express routes and the hono bridge can report the same failure shape.
 * 응답을 쓰지 않고 인증 헤더 하나를 평가합니다. express 라우트와 hono
 * 브릿지가 같은 실패 형태를 보고할 수 있게 합니다.
 *
 * @param req - Request carrying the auth header or query parameter. 인증
 *   헤더 또는 쿼리 매개변수를 가진 요청입니다.
 * @returns Success marker, or the status and error body to report. 성공
 *   마커 또는 보고할 상태와 에러 본문입니다.
 */
async function evaluateAuth(req: BaseRequest): Promise<AuthEvaluation> {
  try {
    const authHeader = normalizeAuthHeader(
      req.headers["risu-auth"] || req.query?.auth || req.query?.["risu-auth"],
    );

    if (!authHeader) {
      console.log("No auth header");
      return { ok: false, status: 400, error: "No auth header" };
    }

    //jwt token
    const [jsonHeaderB64, jsonPayloadB64, signatureB64] = authHeader.split(".");

    //alg, typ
    const jsonHeader = JSON.parse(
      Buffer.from(jsonHeaderB64, "base64url").toString("utf-8"),
    );

    //iat, exp, pub
    const jsonPayload = JSON.parse(
      Buffer.from(jsonPayloadB64, "base64url").toString("utf-8"),
    );

    //signature
    const signature = Buffer.from(signatureB64, "base64url");

    //check expiration
    const now = Math.floor(Date.now() / 1000);
    if (jsonPayload.exp < now) {
      console.log("Token expired");
      return { ok: false, status: 400, error: "Token Expired" };
    }

    //check if public key is known
    const pubKeyHash = await hashJSON(jsonPayload.pub);
    if (!knownPublicKeysHashes.includes(pubKeyHash)) {
      console.log("Unknown public key");
      return { ok: false, status: 400, error: "Unknown Public Key" };
    }

    //check signature
    if (jsonHeader.alg !== "ES256") {
      //only support ECDSA for now
      console.log("Unsupported algorithm");
      return { ok: false, status: 400, error: "Unsupported Algorithm" };
    }

    const isValid = await crypto.subtle.verify(
      {
        name: "ECDSA",
        hash: { name: "SHA-256" },
      },
      await crypto.subtle.importKey(
        "jwk",
        jsonPayload.pub,
        {
          name: "ECDSA",
          namedCurve: "P-256",
        },
        false,
        ["verify"],
      ),
      signature,
      Buffer.from(`${jsonHeaderB64}.${jsonPayloadB64}`),
    );

    if (!isValid) {
      console.log("Invalid signature");
      return { ok: false, status: 400, error: "Invalid Signature" };
    }

    return { ok: true };
  } catch (error) {
    console.log(error);
    return { ok: false, status: 500, error: "Internal Server Error" };
  }
}

async function checkAuth(
  req: BaseRequest,
  res: Response,
  returnOnlyStatus = false,
) {
  const result = await evaluateAuth(req);
  if (result.ok) return true;
  if (returnOnlyStatus) return false;

  res.status(result.status).send({ error: result.error });
  return false;
}


const reverseProxyFunc = async (
  req: BaseRequest,
  res: Response,
  next: NextFunction,
) => {
  if (!(await checkProxyAuth(req, res))) return;

  const urlParam = req.headers["risu-url"]
    ? decodeURIComponent(normalizeAuthHeader(req.headers["risu-url"]))
    : req.query.url;

  if (!urlParam) {
    res.status(400).send({
      error: "URL has no param",
    });
    return;
  }
  const proxyTarget = String(urlParam);
  const header = normalizeForwardHeaders(
    req.headers["risu-header"]
      ? JSON.parse(
        decodeURIComponent(normalizeAuthHeader(req.headers["risu-header"])),
      )
      : req.headers,
  );
  if (!header["x-forwarded-for"] && req.ip) {
    header["x-forwarded-for"] = req.ip;
  }

  if (req.headers["authorization"]?.startsWith("X-SERVER-REGISTER")) {
    if (!existsSync(authCodePath)) delete header["authorization"];
    else {
      const authCode = await fs.readFile(authCodePath, {
        encoding: "utf-8",
      });
      header["authorization"] = `Bearer ${authCode}`;
    }
  }

  const timeoutMs = getRequestTimeoutMs(req.headers["risu-timeout-ms"]);
  const timeout = createTimeoutController(timeoutMs);
  let originalResponse;
  try {
    // make request to original server
    // This authenticated generic proxy intentionally lets authenticated callers choose
    // an HTTP(S) endpoint, including local model servers. Keep the in-source CodeQL
    // suppression on the sink line; Prettier would otherwise move it into the object.
    // prettier-ignore
    originalResponse = await fetch(proxyTarget, { // lgtm[js/request-forgery]
      method: req.method,
      headers: header,
      body: Buffer.isBuffer(req.body) ? (req.body as Buffer<ArrayBuffer>) : JSON.stringify(req.body),
      signal: timeout.signal,
    });
    // get response body as stream
    const originalBody = originalResponse.body;
    // get response headers
    const head = new Headers(originalResponse.headers);
    head.delete("content-security-policy");
    head.delete("content-security-policy-report-only");
    head.delete("clear-site-data");
    head.delete("Cache-Control");
    head.delete("Content-Encoding");
    const headObj: Record<string, string> = {};
    for (const [k, v] of head) headObj[k] = v;

    // send response headers to client
    res.header(headObj);
    // send response status to client
    res.status(originalResponse.status);
    // send response body to client
    if (!originalResponse.body) {
      res.end();
      return;
    }
    await pipeline(originalResponse.body, res);
  } catch (err) {
    if (toServerError(err).name === "AbortError") {
      if (!res.headersSent) {
        res.status(504).send({
          error: timeoutMs
            ? `Proxy request timed out after ${timeoutMs}ms`
            : "Proxy request aborted",
        });
      } else res.end();

      return;
    }
    next(err);
    return;
  } finally {
    timeout.cleanup();
  }
};

const reverseProxyFunc_get = async (
  req: BaseRequest,
  res: Response,
  next: NextFunction,
) => {
  if (!(await checkProxyAuth(req, res))) return;

  const urlParam = req.headers["risu-url"]
    ? decodeURIComponent(normalizeAuthHeader(req.headers["risu-url"]))
    : req.query.url;

  if (!urlParam) {
    res.status(400).send({
      error: "URL has no param",
    });
    return;
  }
  const proxyTarget = String(urlParam);
  const header = normalizeForwardHeaders(
    req.headers["risu-header"]
      ? JSON.parse(
        decodeURIComponent(normalizeAuthHeader(req.headers["risu-header"])),
      )
      : req.headers,
  );
  if (!header["x-forwarded-for"] && req.ip) {
    header["x-forwarded-for"] = req.ip;
  }

  const timeoutMs = getRequestTimeoutMs(req.headers["risu-timeout-ms"]);
  const timeout = createTimeoutController(timeoutMs);
  let originalResponse;
  try {
    // make request to original server
    // This authenticated generic proxy intentionally lets authenticated callers choose
    // an HTTP(S) endpoint, including local model servers. Keep the in-source CodeQL
    // suppression on the sink line; Prettier would otherwise move it into the object.
    // prettier-ignore
    originalResponse = await fetch(proxyTarget, { // lgtm[js/request-forgery]
      method: "GET",
      headers: header,
      signal: timeout.signal,
    });
    // get response body as stream
    const originalBody = originalResponse.body;
    // get response headers
    const head = new Headers(originalResponse.headers);
    head.delete("content-security-policy");
    head.delete("content-security-policy-report-only");
    head.delete("clear-site-data");
    head.delete("Cache-Control");
    head.delete("Content-Encoding");
    const headObj: Record<string, string> = {};
    for (const [k, v] of head) headObj[k] = v;

    // send response headers to client
    res.header(headObj);
    // send response status to client
    res.status(originalResponse.status);
    // send response body to client
    if (!originalResponse.body) {
      res.end();
      return;
    }
    await pipeline(originalResponse.body, res);
  } catch (err) {
    if (toServerError(err).name === "AbortError") {
      if (!res.headersSent) {
        res.status(504).send({
          error: timeoutMs
            ? `Proxy request timed out after ${timeoutMs}ms`
            : "Proxy request aborted",
        });
      } else res.end();

      return;
    }
    next(err);
    return;
  } finally {
    timeout.cleanup();
  }
};

const accessTokenCache: { token: string | null; expiry: number } = {
  token: null,
  expiry: 0,
};
async function getSionywAccessToken() {
  if (accessTokenCache.token && Date.now() < accessTokenCache.expiry) {
    return accessTokenCache.token;
  }

  //Schema of the client data file
  // {
  //     refresh_token: string;
  //     client_id: string;
  //     client_secret: string;
  // }

  const clientDataPath = path.join(savePath, "__sionyw_client_data.json");
  let refreshToken = "";
  let clientId = "";
  let clientSecret = "";
  if (!existsSync(clientDataPath)) {
    throw new Error("No Sionyw client data found");
  }

  const clientDataRaw = readFileSync(clientDataPath, "utf-8");
  const clientData = JSON.parse(clientDataRaw);
  refreshToken = clientData.refresh_token;
  clientId = clientData.client_id;
  clientSecret = clientData.client_secret;

  //Oauth Refresh Token Flow

  const tokenResponse = await fetch(
    "account.sionyw.com/account/api/oauth/token",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: clientId,
        client_secret: clientSecret,
      }),
    },
  );

  if (!tokenResponse.ok) {
    throw new Error("Failed to refresh Sionyw access token");
  }

  const tokenData = await tokenResponse.json();

  //Update the refresh token in the client data file
  if (tokenData.refresh_token && tokenData.refresh_token !== refreshToken) {
    clientData.refresh_token = tokenData.refresh_token;
    writeFileSync(clientDataPath, JSON.stringify(clientData), "utf-8");
  }

  accessTokenCache.token = tokenData.access_token;
  accessTokenCache.expiry =
    Date.now() + tokenData.expires_in * 1000 - 5 * 60 * 1000; //5 minutes early

  return tokenData.access_token;
}

async function hubProxyFunc(req: BaseRequest, res: Response) {
  const excludedHeaders = [
    "content-encoding",
    "content-length",
    "transfer-encoding",
  ];

  try {
    let externalURL = "";

    const pathHeader = req.headers["x-risu-node-path"];
    if (pathHeader) {
      const decodedPath = decodeURIComponent(normalizeAuthHeader(pathHeader));
      externalURL = decodedPath;
    } else {
      const pathAndQuery = req.originalUrl.replace(/^\/hub-proxy/, "");
      externalURL = hubURL + pathAndQuery;
    }

    const headersToSend = { ...req.headers };
    delete headersToSend.host;
    delete headersToSend.connection;
    delete headersToSend["content-length"];
    delete headersToSend["x-risu-node-path"];

    const hubOrigin = new URL(hubURL).origin;
    const hubTarget = normalizeHubProxyTarget(externalURL);
    if (!hubTarget) {
      res.status(400).send({ error: "Invalid hub proxy target" });
      return;
    }
    headersToSend.origin = hubOrigin;

    //if Authorization header is "Server-Auth, set the token to be Server-Auth
    if (headersToSend["Authorization"] === "X-Node-Server-Auth") {
      //this requires password auth
      if (!(await checkAuth(req, res))) return;

      headersToSend["Authorization"] =
        "Bearer " + (await getSionywAccessToken());
      delete headersToSend["risu-auth"];
    }

    const response = await fetch(hubTarget, {
      method: req.method,
      headers: headersToSend,
      body:
        req.method !== "GET" && req.method !== "HEAD" ? req.body : undefined,
      redirect: "manual",
      duplex: "half",
    } as RequestInit & { duplex: "half" });

    for (const [key, value] of response.headers.entries()) {
      // Skip encoding-related headers to prevent double decoding
      if (excludedHeaders.includes(key.toLowerCase())) continue;

      res.setHeader(key, value);
    }
    res.status(response.status);

    if (
      response.status >= 300 &&
      response.status < 400 &&
      response.headers.get("location")
    ) {
      const redirectUrl = response.headers.get("location");
      const redirectTarget = normalizeHubProxyTarget(redirectUrl, hubTarget);
      if (!redirectTarget) {
        res.status(502).send({ error: "Hub redirect left the trusted origin" });
        return;
      }
      const newHeaders = { ...headersToSend };
      const redirectResponse = await fetch(redirectTarget, {
        method: req.method,
        headers: newHeaders,
        body:
          req.method !== "GET" && req.method !== "HEAD" ? req.body : undefined,
        redirect: "manual",
        duplex: "half",
      } as RequestInit & { duplex: "half" });
      for (const [key, value] of redirectResponse.headers.entries()) {
        if (excludedHeaders.includes(key.toLowerCase())) continue;

        res.setHeader(key, value);
      }
      res.status(redirectResponse.status);
      if (redirectResponse.body) await pipeline(redirectResponse.body, res);
      else res.end();

      return;
    }

    if (response.body) await pipeline(response.body, res);
    else res.end();
  } catch (error) {
    console.error("[Hub Proxy] Error:", error);
    if (!res.headersSent) {
      res.status(502).send({ error: "Proxy request failed: " + toServerError(error).message });
    } else res.end();
  }
}

modelJobManager.registerRoutes(app, {
  auth: isAuthorizedProxyRequest,
  limiter: (req, res, next) =>
    authenticatedRouteLimiter(req as Request, res as Response, next),
});
// app.get('/api/password', async(req, res)=> {
//     if(password === ''){
//         res.send({status: 'unset'})
//     }
//     else if(req.body.password && req.body.password.trim() === password.trim()){
//         res.send({status:'correct'})
//     }
//     else{
//         res.send({status:'incorrect'})
//     }
// })

// 인증 핵심 라우트(login/crypto/set_password)는 Hono로 이전됨: 마운트는
// 아래 nodeServerApp 블록에서 확인한다.

const BULK_WRITE_CONTENT_TYPE = "application/x-risu-bulk";
const BULK_READ_PREFETCH_CONCURRENCY = normalizePrefetchConcurrency(
  process.env.RISUAI_BULK_READ_PREFETCH_CONCURRENCY,
);
const BULK_WRITE_MAX_NAME_BYTES = 64 * 1024;
const BULK_WRITE_MAX_CHUNK_BYTES = 8 * 1024 * 1024;
const BULK_WRITE_MAX_FILES = 10000;
const BULK_WRITE_MAX_OPEN_FILES = Math.max(
  1,
  parseInt(process.env.RISUAI_RESTORE_MAX_OPEN_FILES || "64", 10) || 64,
);
const S3_BULK_UPLOAD_CONCURRENCY = Math.min(
  BULK_WRITE_MAX_OPEN_FILES,
  Math.max(
    1,
    parseInt(process.env.RISUAI_S3_BULK_UPLOAD_CONCURRENCY || "12", 10) || 12,
  ),
);
function createBulkProtocolError(message: string) {
  const error = new Error(message) as Error & { statusCode: number };
  error.statusCode = 400;
  return error;
}

async function writeFileChunk(
  fileHandle: import("node:fs/promises").FileHandle,
  data: Uint8Array,
) {
  let offset = 0;
  while (offset < data.length) {
    const { bytesWritten } = await fileHandle.write(
      data,
      offset,
      data.length - offset,
      null,
    );
    if (bytesWritten === 0) throw new Error("Failed to write bulk file chunk");

    offset += bytesWritten;
  }
}
//   Type list:
// Header Type (Type: 0x01):
// Type - 1 byte
// File ID - 4bytes
// NameLength - 4bytes
// Name - N bytes
// TotalFileSize: 8 bytes (BigInt)
//
// Chunk Data Type (Type: 0x02):
// Type - 1byte
// File ID - 4bytes
// ChunkSize: 4bytes
// ChunkData: N bytes

// File End Type (Type: 0x03):
// Type - 1byte
// File ID: 4bytes

function normalizeCharxEntryName(value: unknown) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 4096 ||
    value.includes("\0")
  ) {
    throw new Error("Invalid CharX entry name");
  }

  const normalized = value.replace(/\\/g, "/").replace(/^\/+/, "");
  const parts = normalized.split("/");
  if (parts.some((part: string) => !part || part === "." || part === "..")) {
    throw new Error(`Invalid CharX entry path: ${value}`);
  }

  return parts.join("/");
}

const charxExportJobs = new Map<string, CharxExportJob>();
const CHARX_EXPORT_JOB_TTL_MS = 60 * 1000;
const CHARX_EXPORT_MAX_JOBS = 8;

function pruneCharxExportJobs() {
  const now = Date.now();
  for (const [id, job] of charxExportJobs) {
    if (job.expiresAt <= now) charxExportJobs.delete(id);
  }
}

async function handleCharxExport(req: BaseRequest, res: Response) {
  if (!(await checkAuth(req, res))) return false;

  try {
    const requestedEntries = req.body?.entries;
    if (!Array.isArray(requestedEntries) || requestedEntries.length === 0) {
      res
        .status(400)
        .send({ error: "CharX entries must contain at least one file" });
      return false;
    }

    const seenNames = new Set();
    let inlineBytes = 0;
    const storage = assetStorageManager.getStorage();
    const entries = requestedEntries.map((entry: CharxExportEntry) => {
      const name = normalizeCharxEntryName(entry?.name);
      if (seenNames.has(name)) {
        throw new Error(`Duplicate CharX entry: ${name}`);
      }
      seenNames.add(name);

      if (typeof entry?.source === "string") {
        const source = entry.source.replace(/\\/g, "/");
        if (
          !source.startsWith("assets/") ||
          source.includes("\0") ||
          source.split("/").includes("..")
        ) {
          throw new Error(`Invalid CharX asset source: ${entry.source}`);
        }

        return {
          name,
          open: async () => {
            const result =
              typeof storage.openReadStream === "function"
                ? await storage.openReadStream(keyToHex(source))
                : await storage.read(keyToHex(source));
            if (!result.exists) {
              throw new Error(`CharX asset not found: ${source}`);
            }
            const body = result.stream ?? result.buffer;
            if (!body) {
              throw new Error(`CharX asset is not readable: ${source}`);
            }
            const size = Number(result.contentLength ?? result.buffer?.length);
            if (!Number.isSafeInteger(size) || size < 0) {
              throw new Error(`CharX asset size is unavailable: ${source}`);
            }

            return { source: body, size };
          },
        };
      }

      if (typeof entry?.dataBase64 !== "string") {
        throw new Error(`CharX entry has no source or inline data: ${name}`);
      }

      const data = Buffer.from(entry.dataBase64, "base64");
      inlineBytes += data.length;
      if (inlineBytes > 32 * 1024 * 1024) {
        throw new Error("CharX inline metadata exceeds 32MB");
      }

      return { name, size: data.length, source: data };
    });

    const isJpeg = req.body?.previewSource !== undefined;
    const requestedName =
      typeof req.body?.filename === "string"
        ? req.body.filename
        : "character.charx";
    const safeName =
      path
        .basename(requestedName)
        .replace(/[\r\n"\\]/g, "_")
        .slice(0, 200) || "character.charx";
    const downloadName = isJpeg
      ? /\.jpe?g$/i.test(safeName)
        ? safeName
        : `${safeName}.jpeg`
      : safeName.endsWith(".charx")
        ? safeName
        : `${safeName}.charx`;
    const asciiDownloadName = downloadName.replace(/[^\x20-\x7e]/g, "_");
    res.status(200);
    res.setHeader("Content-Type", isJpeg ? "image/jpeg" : "application/zip");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${asciiDownloadName}"; filename*=UTF-8''${encodeURIComponent(downloadName)}`,
    );
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Accel-Buffering", "no");
    if (typeof res.flushHeaders === "function") res.flushHeaders();

    let prefixSize = 0;
    if (req.body?.previewSource !== undefined) {
      const previewSource = req.body.previewSource?.replace?.(/\\/g, "/");
      if (
        typeof previewSource !== "string" ||
        !previewSource.startsWith("assets/") ||
        previewSource.includes("\0") ||
        previewSource.split("/").includes("..")
      ) {
        throw new Error(
          `Invalid CharX JPEG preview source: ${req.body.previewSource}`,
        );
      }

      const preview =
        typeof storage.openReadStream === "function"
          ? await storage.openReadStream(keyToHex(previewSource))
          : await storage.read(keyToHex(previewSource));
      if (!preview.exists) {
        throw new Error(`CharX JPEG preview not found: ${previewSource}`);
      }
      const previewBody = preview.stream ?? preview.buffer;
      if (!previewBody) {
        throw new Error(`CharX JPEG preview is not readable: ${previewSource}`);
      }
      const { Readable } = await import("node:stream");
      const sharp = await loadSharp();
      const input =
        Buffer.isBuffer(previewBody) || previewBody instanceof Uint8Array
          ? Readable.from([previewBody])
          : Readable.from(previewBody);
      const jpegStream = input.pipe(sharp().jpeg({ quality: 85 }));
      for await (const chunk of jpegStream) {
        const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (!res.write(data)) await once(res, "drain");
        prefixSize += data.length;
      }
    }

    await streamZip(res, entries, { initialOffset: prefixSize });
    await new Promise((resolve, reject) => {
      res.once("finish", resolve);
      res.once("error", reject);
      res.end();
    });
    return true;
  } catch (error) {
    const streamingJob = (req as LegacyObject).charxExportJob as
      | CharxExportJob
      | undefined;
    if (streamingJob) streamingJob.error = toServerError(error).message;
    if (!res.headersSent) {
      res.status(400).send({ error: toServerError(error).message });
      return false;
    }
    console.error("[CharX export] Streaming failed:", error);
    res.destroy(toServerError(error));
    return false;
  }
}


const localBackupJobs = new LocalBackupExportJobStore();
const localBackupExportService = new LocalBackupExportService(localBackupJobs, {
  stream: async (
    job: LegacyObject,
    res: Response,
    onProgress: LocalBackupProgressReporter,
  ) =>
    await streamServerLocalBackup(res, job.mode, job.streamOptions, onProgress),
});

function sendLocalBackupExportJobError(res: Response, error: ServerError) {
  if (!(error instanceof LocalBackupExportJobError)) return false;
  const status = error.code === "job_not_found" ? 404 : 409;
  res.status(status).send({ error: toServerError(error).message, code: error.code });
  return true;
}

async function writeServerBackupEntry(
  output: Response,
  name: string,
  source: Uint8Array | AsyncIterable<Uint8Array>,
  size: number,
) {
  await writeBackupContainerEntry(
    async (chunk: Uint8Array) => await Packet.write(output, Buffer.from(chunk)),
    name,
    source,
    size,
  );
}

async function openServerBackupStorageEntry(
  storage: AssetStorage,
  key: string,
) {
  const opened =
    typeof storage.openReadStream === "function"
      ? await storage.openReadStream(keyToHex(key))
      : await storage.read(keyToHex(key));
  return {
    exists: Boolean(opened.exists),
    source: opened.stream ?? opened.buffer ?? null,
    size: Number(opened.contentLength ?? opened.buffer?.length),
  };
}

async function listServerBackupAssetKeys(storage: AssetStorage) {
  const resolved =
    storage.type === "s3"
      ? await resolveCatalogedAssetKeys(storage, "assets/")
      : { keys: await storage.list("assets/") };
  return resolved.keys;
}

/**
 * Enumerates cold storage keys for the portable backup.
 *
 * Keys are read in pages because `coldStorage.keys()` is bounded by design.
 * 휴대용 백업을 위해 콜드 스토리지 키를 열거합니다. `coldStorage.keys()`는 설계상
 * 범위가 제한되어 있으므로 페이지 단위로 읽습니다.
 *
 * @returns Every stored archive key. 저장된 모든 아카이브 키입니다.
 */
async function listServerBackupColdStorageKeys(): Promise<string[]> {
  const total = await postgresStorage.coldStorage.count();
  const keys: string[] = [];
  const pageSize = 500;
  for (let offset = 0; offset < total; offset += pageSize) {
    keys.push(
      ...(await postgresStorage.coldStorage.keys({ offset, limit: pageSize })),
    );
  }
  return keys;
}

async function loadServerBackupColdStorageItems() {
  const items = [];
  for (const key of await listServerBackupColdStorageKeys()) {
    const loaded = await postgresStorage.coldStorage.get(key);
    if (loaded === null || loaded === undefined) continue;
    items.push({ key, value: loaded });
  }
  return items;
}

async function assertServerBackupRevision(expectedRevision: number) {
  const completedState = await postgresStorage.getState();
  if (Number(completedState?.revision) !== Number(expectedRevision)) {
    throw new Error(
      `Database changed during backup (revision ${expectedRevision} -> ${completedState?.revision}); please retry`,
    );
  }
}

/**
 * Loads a portable database snapshot with full branch graphs.
 *
 * The snapshot is the legacy aggregate export, so presets and modules are read
 * through their domain loaders: the aggregate does not carry them.
 * 전체 분기 그래프를 포함한 포터블 데이터베이스 스냅샷을 읽습니다. 스냅샷은 레거시
 * 집계 내보내기이므로 프리셋과 모듈을 도메인 로더로 읽어 채웁니다. 집계 결과에는
 * 두 도메인이 들어 있지 않습니다.
 *
 * @returns The database with presets, modules, and branch graphs populated.
 *   프리셋·모듈·분기 그래프가 채워진 데이터베이스입니다.
 */
async function buildPortableServerDatabase() {
  if (!postgresStorage.isEnabled()) {
    throw new Error("SQL storage is not configured");
  }
  const loaded = await postgresStorage.exportSnapshot();
  if (!loaded?.database) throw new Error("Database is not initialized");
  const database = await attachPortableDatabaseBranchGraphs(
    loaded.database,
    async (chatId: string) => {
      const graph = await postgresStorage.branch.graph(chatId);
      if (graph.branches.length <= 1) return graph;
      return loadPortableBranchGraphForExport(
        chatId,
        async () => graph,
        (id: string, branchId: string) =>
          postgresStorage.branch.messages(id, branchId, { mode: "full" }),
      );
    },
  );
  return database;
}

/** One preset read back as its portable document. 포터블 문서 형태로 읽은 프리셋 하나입니다. */
type PortablePresetRow = {
  id: string;
  position: number;
  /** Unset fields are omitted; the writer serializes this document as-is. 설정되지 않은 필드는 생략되며, 기록기는 이 문서를 그대로 직렬화합니다. */
  preset: Record<string, unknown>;
};

/** One module read back as its legacy document. 레거시 문서 형태로 읽은 모듈 하나입니다. */
type PortableModuleRow = { id: string; position: number; data: RisuModule };

/**
 * Reads every preset, in positional order.
 *
 * The list call only returns identity and ordering, so each preset is read once
 * afterwards; the documents are large and must not be loaded without need.
 * 모든 프리셋을 순서대로 읽습니다. 목록 호출은 식별자와 순서만 반환하므로 이후 각
 * 프리셋을 한 번씩 읽습니다. 문서가 크기 때문에 필요 없이 적재하지 않습니다.
 *
 * @returns Preset rows with their documents. 문서를 포함한 프리셋 행입니다.
 */
async function readAllPresetRows(): Promise<PortablePresetRow[]> {
  const count = await postgresStorage.preset.count();
  if (count === 0) return [];

  const list = await postgresStorage.preset.list(
    { offset: 0, limit: count },
    "name",
    "image",
  );
  const rows: PortablePresetRow[] = [];
  for (const row of list) {
    const fields = await postgresStorage.preset.read(
      row.id,
      ...ALL_PRESET_KEYS,
    );
    // The portable format omits an unset prompt template instead of storing
    // null, so the nullable domain value is dropped here.
    // 포터블 형식은 설정되지 않은 프롬프트 템플릿을 null이 아니라 생략으로
    // 표현하므로, null인 도메인 값을 여기서 제거합니다.
    const document: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(fields)) {
      if (key === "id" || key === "position" || value === null) continue;
      document[key] = value;
    }
    rows.push({ id: row.id, position: row.position, preset: document });
  }
  return rows;
}

/**
 * Reads every module, in positional order.
 *
 * @returns Module rows with their documents. 문서를 포함한 모듈 행입니다.
 */
async function readAllModuleRows(): Promise<PortableModuleRow[]> {
  const count = await postgresStorage.module.count();
  if (count === 0) return [];

  const list = await postgresStorage.module.list({ offset: 0, limit: count });
  const rows: PortableModuleRow[] = [];
  for (const row of list) {
    rows.push({
      id: row.id,
      position: row.position,
      data: await postgresStorage.module.read(row.id),
    });
  }
  return rows;
}

type LocalBackupProgressUpdate = {
  stage: import("../../../shared/backup/src/api.ts").LocalBackupProgress["stage"];
  current?: number;
  total?: number;
};

type LocalBackupProgressReporter = (
  progress: LocalBackupProgressUpdate,
) => void;

async function streamPortableServerDatabase(
  writeEntry: (
    name: string,
    source: Uint8Array | AsyncIterable<Uint8Array>,
    size: number,
  ) => Promise<void>,
  options: {
    onRecord?: (record?: any) => void;
    onProgress?: LocalBackupProgressReporter;
    pageSize?: number;
    fragmentRecords?: number;
  } = {},
) {
  if (!postgresStorage.isEnabled()) {
    throw new Error("SQL storage is not configured");
  }
  const initialState = await postgresStorage.getState();
  if (!initialState?.initialized) {
    throw new Error("Database is not initialized");
  }
  const characterCount = await postgresStorage.character.count();
  const characterShells =
    characterCount > 0
      ? await postgresStorage.character.list({
        offset: 0,
        limit: characterCount,
      })
      : [];

  const summary = await postgresStorage.getStorageSyncSummary();
  const expectedRecords = Math.max(0, Number(summary?.records?.total) || 0);
  const pageSize = options.pageSize ?? LOCAL_BACKUP_EXPORT_DEFAULT_PAGE_SIZE;
  const writer = new PortableDatabaseExportWriter({
    revision: Number(initialState.revision),
    expectedRecords,
    fragmentRecords: options.fragmentRecords,
    encodeDatabase: encodeLocalBackupDatabase,
    writeEntry,
    onRecord: options.onRecord,
    onProgress(current: number, total: number) {
      options.onProgress?.({ stage: "database", current, total });
    },
  });

  await writer.emit({
    type: "meta",
    formatVersion: 1,
    revision: Number(initialState.revision),
  });

  const excludedSettings = new Set([
    "characters",
    "modules",
    "botPresets",
    "botPresetsId",
    "pluginCustomStorage",
  ]);
  const settingKeys = (await postgresStorage.setting.keys()).filter(
    (key: string, keyIndex: number, source: string[]) =>
      !excludedSettings.has(key) && source.indexOf(key) === keyIndex,
  );
  for (const key of settingKeys) {
    const value = await postgresStorage.setting.get(key);
    if (value === undefined) {
      throw new Error(`Backup could not load setting ${key}`);
    }
    await writer.emit({ type: "setting", key, value });
  }

  for (const [position, module] of (await readAllModuleRows()).entries()) {
    await writer.emit({
      type: "module",
      position,
      id: module.id,
      data: module.data,
    });
  }

  for (const [position, preset] of (await readAllPresetRows()).entries()) {
    await writer.emit({
      type: "preset",
      position,
      id: preset.id,
      data: preset.preset,
    });
  }

  for await (const plugin of iterateServerBackupPlugins(postgresStorage.plugin)) {
    await writer.emit(plugin);
  }

  for (const key of await readAllPluginCustomStorageKeys()) {
    const value = await postgresStorage.pluginCustomStorage.get(key);
    if (value === undefined) {
      throw new Error(`Backup could not load plugin storage ${key}`);
    }
    await writer.emit({ type: "plugin-storage", key, value });
  }

  for (const [characterPosition, shell] of characterShells.entries()) {
    const character = await postgresStorage.character.read(
      shell.chaId,
      ...CHARACTER_KEYS_TUPLE,
    );
    const chatSummaries = await readAllChatRows(shell.chaId);
    await writer.emit({
      type: "character",
      position: characterPosition,
      id: shell.chaId,
      data: character,
    });

    for (const [chatPosition, summary] of chatSummaries.entries()) {
      const chat = await postgresStorage.chat.read(
        summary.id,
        ...ALL_CHAT_KEYS_TUPLE,
      );
      await writer.emit({
        type: "chat",
        characterId: shell.chaId,
        position: chatPosition,
        id: summary.id,
        data: chat,
      });

      let offset = 0;
      let emittedMetadata = false;
      while (true) {
        const page = await postgresStorage.branch.graphPage(
          summary.id,
          offset,
          pageSize,
        );
        if (!emittedMetadata) {
          for (const branch of page.branches) {
            await writer.emit({
              type: "branch",
              chatId: summary.id,
              data: branch,
            });
          }

          if (page.activeBranchId) {
            await writer.emit({
              type: "active-branch",
              chatId: summary.id,
              branchId: page.activeBranchId,
            });
          }

          emittedMetadata = true;
        }
        const links = new Map(
          page.links.map((link) => [
            link.messageId,
            link,
          ]),
        );
        for (const message of page.messages) {
          const messageId = message?.chatId;
          const link = messageId ? links.get(messageId) : null;
          if (!messageId || !link || !Number.isSafeInteger(link.position)) {
            throw new Error(
              `Backup branch metadata is incomplete for chat ${summary.id}`,
            );
          }

          const { chatId: _messageId, ...data } = message;
          await writer.emit({
            type: "message",
            chatId: summary.id,
            id: messageId,
            position: Number(link.position),
            parentMessageId: link.parentMessageId,
            originBranchId: link.originBranchId,
            data,
          });
        }
        if (!page.hasMore) break;
        const nextOffset = page.offset + page.messages.length;
        if (nextOffset <= offset) {
          throw new Error(
            `Branch backup paging stalled for chat ${summary.id}`,
          );
        }
        offset = nextOffset;
      }
    }
  }

  const manifest = await writer.finalize();
  await assertServerBackupRevision(initialState.revision);
  return manifest;
}

async function streamServerLocalBackup(
  res: Response,
  mode: import("../../../shared/backup/src/api.ts").LocalBackupMode = "native",
  options = {},
  onProgress: LocalBackupProgressReporter = () => { },
) {
  const storage = assetStorageManager.getStorage();
  const writeEntry = async (
    name: string,
    source: Uint8Array | AsyncIterable<Uint8Array>,
    size: number,
  ) => await writeServerBackupEntry(res, name, source, size);

  await streamLocalBackupArchive({
    mode,
    streamOptions: options,
    onProgress,
    adapter: {
      onReady() {
        res.status(200);
        res.setHeader("Content-Type", "application/octet-stream");
        const { filename } = createLocalBackupExportMetadata(mode);
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="${filename}"`,
        );
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("X-Accel-Buffering", "no");
        if (typeof res.flushHeaders === "function") res.flushHeaders();
      },
      writeEntry,
      async prepareCompatibleDatabase() {
        const database = await buildPortableServerDatabase();
        const loadedColdItems = await loadServerBackupColdStorageItems();
        const coldStorageValues = new Map(
          loadedColdItems.map((item) => [item.key, item.value]),
        );
        const databaseData = await encodeLegacyCompatibleBackupDatabase(
          database,
          coldStorageValues,
        );
        return {
          source: databaseData,
          size: databaseData.length,
          coldStorageKeys: loadedColdItems.map((item) => item.key),
          async loadColdStorage(key: string) {
            return {
              exists: coldStorageValues.has(key),
              value: coldStorageValues.get(key),
            };
          },
        };
      },
      async streamNativeDatabase(
        streamOptions: Parameters<typeof streamPortableServerDatabase>[1],
      ) {
        return await streamPortableServerDatabase(writeEntry, streamOptions);
      },
      listColdStorageKeys: listServerBackupColdStorageKeys,
      async loadColdStorage(key: string) {
        const loaded = await postgresStorage.coldStorage.get(key);
        return loaded === null || loaded === undefined
          ? { exists: false }
          : { exists: true, value: loaded };
      },
      assertDatabaseRevision: assertServerBackupRevision,
      async listAssetKeys() {
        return await listServerBackupAssetKeys(storage);
      },
      async listInlayKeys() {
        return await storage.list(INLAY_BACKUP_PREFIX);
      },
      async openStorageEntry(key: string) {
        return await openServerBackupStorageEntry(storage, key);
      },
      encodeDatabase: encodeLocalBackupDatabase,
    },
  });

  await new Promise((resolve, reject) => {
    res.once("finish", resolve);
    res.once("error", reject);
    res.end();
  });
}

function sendLocalBackupDatabaseStreamError(res: Response, error: ServerError) {
  if (error instanceof LocalBackupDatabaseStreamError) {
    const status =
      error.code === "session_not_found" || error.code === "session_expired"
        ? 404
        : error.code === "write_in_progress" ||
          error.code === "fragment_order_mismatch" ||
          error.code === "session_finalized"
          ? 409
          : 400;
    res.status(status).send({ error: toServerError(error).message, code: error.code });
    return true;
  }
  if (error instanceof StorageSyncFinalizeError) {
    const status =
      error.code === "finalize_in_progress"
        ? 423
        : error.code === "target_changed"
          ? 409
          : 400;
    res.status(status).send({ error: toServerError(error).message, code: error.code });
    return true;
  }
  if (error instanceof StorageSyncFinalizeError) {
    res.status(400).send({ error: toServerError(error).message, code: error.code });
    return true;
  }
  const currentRevision = Number(
    error?.revision ?? error?.currentRevision ?? Number.NaN,
  );
  if (Number.isSafeInteger(currentRevision) && currentRevision >= 0) {
    res.status(409).send({
      error:
        error?.message || "Database changed before backup restore finalize",
      code: "target_changed",
      currentRevision,
    });
    return true;
  }
  return false;
}

function createLocalBackupSqlStaging(
  filePath: string,
  recordCount: number,
  sourceRevision: number,
) {
  return {
    validate: async (
      _syncSession: unknown,
      options: {
        onRecord?: (record: unknown, index: number) => Promise<void>;
      } = {},
    ) =>
      await readStorageSyncSqlRecords(filePath, {
        expectedRecordCount: recordCount,
        expectedSourceRevision: sourceRevision,
        onRecord: options.onRecord,
      }),
  };
}

/**
 * Narrows a streamed backup record to the restore contract.
 *
 * The stream parser yields self-describing records; only the shape is re-checked
 * here because the parser already validated each record.
 * 스트리밍 파서가 자기 서술적 레코드를 산출합니다. 파서가 이미 각 레코드를 검증했으므로
 * 여기서는 형태만 다시 확인합니다.
 *
 * @param value - Record from the stream parser. 스트림 파서가 만든 레코드입니다.
 * @returns Whether the value looks like a restore record. 복원 레코드 형태인지 여부입니다.
 */
function isRestoreRecord(value: unknown): value is RestoreRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return "type" in value && typeof value.type === "string";
}

/**
 * Applies a streamed local-backup database through the restore queue.
 *
 * The staged file is replayed into the queue and applied with the ordinary
 * restore path, so this route and the chunked import share one implementation.
 * 스트리밍된 로컬 백업 데이터베이스를 복원 큐로 적용합니다. 스테이징된 파일을 큐로
 * 재생한 뒤 일반 복원 경로로 적용하므로, 이 라우트와 청크 가져오기가 하나의 구현을
 * 공유합니다.
 *
 * @param prepared - Prepared stream from the database-stream store.
 *   데이터베이스 스트림 저장소가 준비한 스트림입니다.
 * @param gateKey - Finalize gate key for this session. 이 세션의 완료 게이트 키입니다.
 * @returns Result of the applied restore. 적용된 복원의 결과입니다.
 */
async function finalizePreparedLocalBackupSql(
  prepared: {
    sourceRevision: number;
    recordCount: number;
    sqlStaging?: ReturnType<typeof createLocalBackupSqlStaging>;
    rollback?: () => Promise<void>;
  },
  gateKey: string,
) {
  const release = await storageSyncFinalizeGate.acquire(gateKey);
  try {
    if (!prepared.sqlStaging) {
      throw new Error("Local backup database stream has no staged records");
    }

    await postgresStorage.restore.abort();
    await postgresStorage.restore.begin({
      sourceRevision: prepared.sourceRevision,
      recordCount: prepared.recordCount,
    });

    let batch: RestoreRecord[] = [];
    await prepared.sqlStaging.validate({}, {
      onRecord: async (record) => {
        if (!isRestoreRecord(record)) {
          throw new StoragePayloadError(
            "Local backup stream record has no restore type",
          );
        }
        batch.push(record);
        if (batch.length >= RESTORE_APPLY_BATCH_RECORDS) {
          await postgresStorage.restore.append(batch);
          batch = [];
        }
      },
    });
    if (batch.length > 0) await postgresStorage.restore.append(batch);

    const result = await postgresStorage.restore.apply();
    return { revision: result.revision, applied: result.applied };
  } catch (error) {
    await prepared.rollback?.().catch(() => { });
    throw error;
  } finally {
    release?.();
  }
}

async function finalizeLocalBackupDatabaseStreamSession(
  sessionId: string,
  manifest: unknown,
  sourceClientId: unknown,
) {
  const finalized =
    localBackupDatabaseStreamStore.getFinalizedResult(sessionId);
  if (finalized) return finalized;

  const preparedStream = localBackupDatabaseStreamStore.prepareFinalize(
    sessionId,
    manifest,
  );
  const prepared = {
    ...preparedStream,
    sqlStaging: createLocalBackupSqlStaging(
      preparedStream.filePath,
      preparedStream.recordCount,
      preparedStream.sourceRevision,
    ),
  };

  const result = await finalizePreparedLocalBackupSql(
    prepared,
    `local-backup:${sessionId}`,
  );
  const response = {
    status: "completed",
    revision: result.revision,
    sourceRevision: prepared.sourceRevision,
    recordCount: prepared.recordCount,
  };
  await localBackupDatabaseStreamStore.markFinalized(sessionId, response);
  return response;
}

function sendLocalBackupImportError(res: Response, error: ServerError) {
  if (error instanceof LocalBackupImportJobError) {
    const status = error.code === "job_not_found" ? 404 : 409;
    res.status(status).send({ error: toServerError(error).message, code: error.code });
    return true;
  }
  if (error instanceof BackupImportUploadError) {
    const status =
      error.code === "upload_offset_mismatch" ||
        error.code === "upload_incomplete" ||
        error.code === "upload_finalized"
        ? 409
        : 400;
    res.status(status).send({
      error: toServerError(error).message,
      code: error.code,
      ...(error.expectedOffset !== undefined
        ? { expectedOffset: error.expectedOffset }
        : {}),
    });
    return true;
  }
  if (
    error instanceof BackupImportStagingError ||
    error instanceof BackupImportPlanError
  ) {
    res.status(400).send({ error: toServerError(error).message, code: error.code });
    return true;
  }
  return sendLocalBackupDatabaseStreamError(res, toServerError(error));
}

interface PendingLocalBackupProgress {
  state: LocalBackupImportJobProgress;
  timer: ReturnType<typeof setTimeout>;
}

const localBackupProgressPending = new Map<
  string,
  PendingLocalBackupProgress
>();
const localBackupProgressLastSentAt = new Map<string, number>();
const LOCAL_BACKUP_PROGRESS_EVENT_INTERVAL_MS = 250;

function broadcastLocalBackupProgress(
  jobId: string,
  state: LocalBackupImportJobProgress,
): void {
  const send = (latest: LocalBackupImportJobProgress): void => {
    localBackupProgressLastSentAt.set(jobId, Date.now());
    realtimeEventHub.broadcastTransient("local-backup-import-progress", {
      jobId,
      ...latest,
    });
  };
  const terminal = state.status === "complete" || state.status === "error";
  const existing = localBackupProgressPending.get(jobId);
  if (terminal) {
    if (existing?.timer) clearTimeout(existing.timer);
    localBackupProgressPending.delete(jobId);
    send(state);
    localBackupProgressLastSentAt.delete(jobId);
    return;
  }
  const elapsed = Date.now() - (localBackupProgressLastSentAt.get(jobId) ?? 0);
  if (elapsed >= LOCAL_BACKUP_PROGRESS_EVENT_INTERVAL_MS && !existing) {
    send(state);
    return;
  }
  if (existing) {
    existing.state = state;
    return;
  }
  const timer = setTimeout(
    () => {
      localBackupProgressPending.delete(jobId);
      send(pending.state);
    },
    Math.max(0, LOCAL_BACKUP_PROGRESS_EVENT_INTERVAL_MS - elapsed),
  );
  const pending: PendingLocalBackupProgress = { state, timer };
  timer.unref?.();
  localBackupProgressPending.set(jobId, pending);
}

const backupAssetCatalogBatchSize = readAssetCatalogBatchSize(
  process.env.HAEJEOK_BACKUP_ASSET_CATALOG_BATCH_SIZE,
);

const localBackupImportService = new LocalBackupImportService(
  localBackupImportJobs,
  localBackupImportStaging,
  {
    /**
     * Opens the restore queue for one import job.
     *
     * The source revision is only known once the metadata record arrives, so the
     * queue starts undeclared (0) and the metadata record supplies it.
     * 가져오기 작업 하나의 복원 큐를 엽니다. 원본 리비전은 메타데이터 레코드가
     * 도착해야 알 수 있으므로, 큐는 미선언(0)으로 시작하고 메타데이터 레코드가
     * 값을 제공합니다.
     *
     * @param _id - Import job identifier. 가져오기 작업 식별자입니다.
     * @returns The restore session hooks the import service drives.
     *   가져오기 서비스가 구동하는 복원 세션 훅입니다.
     */
    async beginRestore(_id: string) {
      await postgresStorage.restore.abort();
      await postgresStorage.restore.begin({
        sourceRevision: 0,
        recordCount: 0,
      });
      const catalog = createAssetCatalogBatch(
        backupAssetCatalogBatchSize,
        (entries) => upsertAssetCatalogEntries(entries, { throwOnError: true }),
      );

      return {
        async stageDatabaseRecords(records: readonly RestoreRecord[]) {
          await postgresStorage.restore.append(records);
        },
        async stageColdStorage(key: string, value: string) {
          await postgresStorage.restore.append([
            { type: "cold-storage", key, value },
          ]);
        },
        async openAsset(key: string, size: number) {
          return await openDirectRestoreAsset(
            assetStorageManager.getStorage(),
            key,
            size,
            catalog.add,
          );
        },
        async complete(
          prepared: { sourceRevision: number; databaseRecordCount: number },
          _sourceClientId: unknown,
          onProgress: (progress: {
            phase: "applying" | "committing";
            current: number;
            total: number;
            detail?: string;
          }) => void,
        ) {
          await catalog.finish();
          const release = await storageSyncFinalizeGate.acquire("local-backup");
          try {
            const result = await postgresStorage.restore.apply({
              onProgress: (progress) => {
                onProgress({
                  phase: progress.phase,
                  current: progress.applied,
                  total: progress.total,
                  detail: progress.phase === "committing"
                    ? "Committing restored database"
                    : "Applying restore records",
                });
              },
            });
            return {
              revision: result.revision,
              recordCount: prepared.databaseRecordCount,
            };
          } finally {
            release?.();
          }
        },
        async abort() {
          try {
            await catalog.finish();
          } finally {
            await postgresStorage.restore.abort();
          }
        },
      };
    },
  },
  localBackupImportUploads,
  { onProgress: broadcastLocalBackupProgress },
);

async function replacePrimaryStorageConfiguration(
  vendor: SqlVendor,
  params: LegacyObject,
  { migrate = false } = {},
) {
  if (!SUPPORTED_VENDORS.includes(vendor)) {
    throw new StoragePayloadError(`Unsupported vendor: ${vendor}`);
  }

  const normalized = normalizeVendorParams(vendor, params);
  if (!isVendorConfigComplete(vendor, normalized)) {
    throw new StoragePayloadError("Required connection parameters are missing");
  }

  const candidateStorage = await instantiateVendorStorage(vendor, normalized, {
    poolMax: normalized.poolMax || 10,
  });
  const candidateInitPromise = Promise.resolve().then(() =>
    candidateStorage.init(),
  );
  try {
    await runStartupStage(
      {
        scope: "Database recovery",
        operation: `validate replacement ${vendor} storage`,
        detail: describeStorageTarget(vendor, candidateStorage),
        timeoutMs: storageStartupSettings.startupTimeoutMs,
        heartbeatMs: storageStartupSettings.heartbeatMs,
      },
      () => candidateInitPromise,
    );
  } catch (error) {
    void candidateInitPromise
      .finally(() => candidateStorage.close?.())
      .catch(() => { });
    throw error;
  }

  // Reconcile the candidate before persisting or exposing it. If cleanup
  // fails, the current connection and both configuration files still point
  // to the previous database.
  try {
    await candidateStorage.restore.abort();
  } catch (error) {
    await candidateStorage.close?.().catch(() => { });
    throw error;
  }

  const previousStored = readStoredDbConfig(savePath);
  const previousPostgresConfig = { ...postgresServerConfig };
  try {
    writeStoredDbConfig(savePath, {
      vendor,
      enabled: true,
      poolMax: normalized.poolMax || 10,
      params: normalized,
      backup: previousStored.backup,
    });
    if (vendor === "postgres") {
      postgresServerConfig = {
        enabled: true,
        connectionString: normalized.connectionString,
        poolMax: normalized.poolMax || 10,
      };
      await persistPostgresServerConfig(postgresServerConfig);
    }
  } catch (persistError) {
    writeStoredDbConfig(savePath, previousStored);
    postgresServerConfig = previousPostgresConfig;
    await candidateStorage.close?.().catch(() => { });
    throw persistError;
  }

  const previousStorage = postgresStorage;
  postgresStorage = candidateStorage;
  dbVendor = vendor;
  storageManagedByEnvironment = isStorageManagedByEnvironment(dbVendor);
  setPrimaryStorageRuntime("ready");
  if (typeof previousStorage.close === "function") {
    try {
      await previousStorage.close();
    } catch (error) {
      console.warn(
        "[db-config] Previous storage close failed:",
        sanitizeSensitiveText(toServerError(error).message),
      );
    }
  }

  // The legacy database.bin cold storage import has no ISqlStorage equivalent:
  // archives are written through `coldStorage.set()` by the restore queue.
  // 레거시 database.bin 콜드 스토리지 가져오기는 ISqlStorage에 대응하는 기능이
  // 없습니다. 아카이브는 복원 큐가 `coldStorage.set()`으로 기록합니다.
  if (migrate) {
    console.warn(
      "[db-config] Legacy database.bin migration is no longer available; restore a local backup instead.",
    );
  }

  const response = getDbConfigResponse();
  try {
    const state = await postgresStorage.getState();
    response.revision = state.revision;
    response.initialized = state.initialized;
  } catch { }
  return response;
}

function getDbConfigResponse() {
  const stored = readStoredDbConfig(savePath);
  const params: Record<string, unknown> = stored.params ?? {};
  // vendor별 마스킹된 params 구성
  const maskedParams: Record<string, unknown> = {};
  const effectiveVendor = stored.vendor || dbVendor;
  if (effectiveVendor === "postgres") {
    const connectionString =
      params.connectionString ||
      postgresServerConfig.connectionString ||
      "";
    maskedParams.connectionString =
      maskPostgresConnectionString(connectionString);
    maskedParams.poolMax =
      params.poolMax ||
      postgresServerConfig.poolMax ||
      10;
  } else if (effectiveVendor === "oracle") {
    maskedParams.user = params.user || "";
    maskedParams.tnsAlias = params.tnsAlias || "";
    maskedParams.walletPath = params.walletPath || "";
    maskedParams.poolMax = params.poolMax || 10;
    // password/walletPassword는 마스킹
    maskedParams.hasPassword = Boolean(params.password);
    maskedParams.hasWalletPassword = Boolean(params.walletPassword);
  } else if (effectiveVendor === "azure") {
    maskedParams.server = params.server || "";
    maskedParams.database = params.database || "";
    maskedParams.user = params.user || "";
    maskedParams.port = params.port || 1433;
    maskedParams.poolMax = params.poolMax || 10;
    maskedParams.hasPassword = Boolean(params.password);
  }
  return {
    vendor: dbVendor,
    enabled: postgresStorage.isEnabled(),
    configured:
      isVendorConfigComplete(dbVendor, params) || postgresStorage.isEnabled(),
    managedByEnvironment: storageManagedByEnvironment,
    revision: null as number | null,
    initialized: false,
    params: maskedParams,
    storedVendor: stored.vendor,
    runtime: getPrimaryStorageRuntimeResponse(),
  };
}

/**
 * Storage RPC surface. The node frontend reaches every `ISqlStorage` member
 * through this one endpoint, the same router the web worker uses.
 * 저장소 RPC 표면입니다. 노드 프론트엔드는 웹 워커가 쓰는 것과 같은 라우터를 통해
 * 이 단일 엔드포인트로 모든 `ISqlStorage` 멤버에 접근합니다.
 */
const storageRpcRegistry = new StorageDriverRegistry();
storageRpcRegistry.register(postgresDriver);
const storageRpcRouter = createStorageRouter({
  drivers: storageRpcRegistry,
  getStorage: () => postgresStorage,
  setStorage: async (storage) => {
    postgresStorage = storage;
  },
  onStorageRpc: (invocation) => storageObserver.onStorageRpc(invocation),
});
app.use(
  "/api/v1",
  authenticatedRouteLimiter,
  async (req, res, next) => {
    if (!(await checkAuth(req, res))) return;
    next();
  },
  createStorageRouteHandler(storageRpcRouter),
);

// ─────────────────────────────────────────────────────────────────────────
// 범용 DB 설정 API는 Hono로 이전됨: /api/db-config 라우트 그룹은
// createNodeServerApp의 서브 앱이 서빙하고, 브릿지가 Express 미들웨어
// 체인 위에 마운트된다. 나머지 라우트 그룹은 각자 마이그레이션 전까지
// Express를 유지한다.
// ─────────────────────────────────────────────────────────────────────────
const nodeServerApp = createNodeServerApp({
  dbConfig: {
    limiter: createHonoRateLimiter({
      windowMs: 60 * 1000,
      max: 20000,
      message: { error: "Too many requests. Please retry shortly." },
    }),
    requireAuth: createHonoAuthMiddleware(evaluateAuth),
    isSecureConfigRequest: (c) =>
      isSecurePostgresConfigRequest(c.env?.nodeRequest),
    isManagedByEnvironment: () => storageManagedByEnvironment,
    isStorageConfigured: () => postgresStorage.isEnabled(),
    hasActiveLocalBackupImport: () =>
      localBackupImportService.hasActiveImports(),
    getRuntime: () => getPrimaryStorageRuntimeResponse(),
    getConfig: async () => {
      const response = getDbConfigResponse();
      if (postgresStorage.isEnabled()) {
        try {
          const state = await postgresStorage.getState();
          response.revision = state.revision;
          response.initialized = state.initialized;
        } catch {
          // storage가 초기화되지 않았을 수 있음
        }
      }
      return response;
    },
    replaceConfiguration: async (body) =>
      replacePrimaryStorageConfiguration(body.vendor, body.params ?? {}, {
        migrate: body.migrate === true,
      }),
    retryConnection: async () => {
      await initializePrimaryStorage(
        postgresStorage,
        dbVendor,
        `retry ${dbVendor} storage connection`,
      );
      await reconcileLocalBackupRestoreState();
    },
    testConnection: async (body) =>
      testConnection(body.vendor, body.params ?? {}),
    describeError: (error) =>
      sanitizeSensitiveText(toServerError(error).message),
    createFailure: (error) =>
      createPrimaryStorageFailure(toServerError(error)),
  },
  auth: {
    isAuthorized: async (req) => (await evaluateAuth(req)).ok,
    getPassword: () => password,
    commitPassword: (value) => {
      password = value;
      writeFileSync(passwordPath, value, "utf-8");
    },
    rememberPublicKey: async (publicKey) => {
      knownPublicKeysHashes.push(await hashJSON(publicKey));
      writeFileSync(
        knownPublicKeysPath,
        JSON.stringify(knownPublicKeysHashes),
        "utf-8",
      );
    },
  },
  oauth: {
    getOAuthData: () => oauthData,
    getRequestUrl,
    commitAccessToken: (accessToken) => {
      writeFileSync(authCodePath, accessToken, "utf-8");
    },
  },
  utility: {
    limiter: createHonoRateLimiter({
      windowMs: 60 * 1000,
      max: 20000,
      message: { error: "Too many requests. Please retry shortly." },
    }),
    requireAuth: createHonoAuthMiddleware(evaluateAuth),
    getIndexScope: getAuthenticatedIndexScope,
    getQueryCacheStats: (scope) => hypaMemoryExecutor.getQueryCacheStats(scope),
    clearQueryCache: (scope) => hypaMemoryExecutor.clearQueryCache(scope),
  },
  system: {
    getRuntime: () => getPrimaryStorageRuntimeResponse(),
    getVendor: () => dbVendor,
  },
  realtime: {
    limiter: createHonoRateLimiter({
      windowMs: 60 * 1000,
      max: 20000,
      message: { error: "Too many requests. Please retry shortly." },
    }),
    requireAuth: createHonoAuthMiddleware(evaluateAuth),
    updateGenerationState: (body, clientId) =>
      realtimeEventHub.updateGenerationState(
        body as GenerationStateInput | null | undefined,
        clientId,
      ),
    cancelGeneration: (chatId, clientId) =>
      realtimeEventHub.cancelGeneration(chatId, clientId),
    listRunningJobs: () => modelJobManager.listJobs("running"),
    deleteJob: (jobId) => modelJobManager.deleteJob(jobId),
    connectEvents: (req, res) => realtimeEventHub.connect(req, res),
  },
  push: {
    limiter: createHonoRateLimiter({
      windowMs: 60 * 1000,
      max: 20000,
      message: { error: "Too many requests. Please retry shortly." },
    }),
    requireAuth: createHonoAuthMiddleware(evaluateAuth),
    ensureVapidKeys: () => pushNotificationManager.ensureVapidKeys(),
    updateSubscription: (body) => pushNotificationManager.updateSubscription(body),
    removeSubscription: (body) =>
      pushNotificationManager.removeSubscription(body),
    close: () => pushNotificationManager.close(),
  },
  postgresConfig: {
    limiter: createHonoRateLimiter({
      windowMs: 60 * 1000,
      max: 20000,
      message: { error: "Too many requests. Please retry shortly." },
    }),
    requireAuth: createHonoAuthMiddleware(evaluateAuth),
    isManagedByEnvironment: () => storageManagedByEnvironment,
    isSecureConfigRequest: (c) =>
      isSecurePostgresConfigRequest(c.env?.nodeRequest),
    hasActiveLocalBackupImport: () =>
      localBackupImportService.hasActiveImports(),
    getConfigResponse: () => getPostgresConfigResponse(),
    getRuntime: () => getPrimaryStorageRuntimeResponse(),
    getConnectionString: () => postgresServerConfig.connectionString,
    getPoolMax: () => postgresServerConfig.poolMax,
    normalizePoolMax: (value) => normalizePostgresPoolMax(value),
    validateConnectionString: (value) => {
      validatePostgresConnectionString(value);
    },
    replaceConfiguration: (params) =>
      replacePrimaryStorageConfiguration("postgres", params),
    createFailure: (error) => createPrimaryStorageFailure(toServerError(error)),
  },
  charxExport: {
    limiter: createHonoRateLimiter({
      windowMs: 60 * 1000,
      max: 20000,
      message: { error: "Too many requests. Please retry shortly." },
    }),
    requireAuth: createHonoAuthMiddleware(evaluateAuth),
    jobs: charxExportJobs,
    pruneJobs: () => pruneCharxExportJobs(),
    maxJobs: CHARX_EXPORT_MAX_JOBS,
    jobTtlMs: CHARX_EXPORT_JOB_TTL_MS,
    normalizeEntryName: (value) => normalizeCharxEntryName(value),
    handleExport: (req, res) => handleCharxExport(req, res),
  },
  localBackup: {
    limiter: createHonoRateLimiter({
      windowMs: 60 * 1000,
      max: 20000,
      message: { error: "Too many requests. Please retry shortly." },
    }),
    requireAuth: createHonoAuthMiddleware(evaluateAuth),
    createImportJob: () => localBackupImportService.createJob(),
    importProgress: (jobId) => localBackupImportService.progress(jobId),
    importWait: (jobId) => localBackupImportService.wait(jobId),
    authorizeDirectUpload: (jobId, uploadToken) =>
      localBackupImportService.authorizeDirectUpload(jobId, uploadToken),
    importStream: (jobId, req, options) =>
      localBackupImportService.importStream(jobId, req, options),
    appendUploadChunk: (jobId, offset, req, totalBytes) =>
      localBackupImportService.appendUploadChunk(
        jobId,
        offset,
        req,
        totalBytes,
      ),
    finalizeUpload: (jobId, options) =>
      localBackupImportService.finalizeUpload(jobId, options),
    cancelImportJob: (jobId) => localBackupImportService.cancel(jobId),
    reportImportError: (res, error) => sendLocalBackupImportError(res, error),
    createExportJob: (query) => localBackupExportService.createJob(query),
    exportProgress: (jobId) => localBackupExportService.progress(jobId),
    exportWaitAndRemove: (jobId) =>
      localBackupExportService.waitAndRemove(jobId),
    streamExport: (jobId, res) => localBackupExportService.stream(jobId, res),
    reportExportError: (res, error) =>
      sendLocalBackupExportJobError(res, error),
    createDbStreamSession: () => localBackupDatabaseStreamStore.create(),
    appendDbStreamRecords: (sessionId, body) =>
      localBackupDatabaseStreamStore.appendRecords(
        sessionId,
        body as {
          fragmentIndex?: unknown;
          records?: unknown;
          fragmentComplete?: unknown;
        },
      ),
    finalizeDbStreamSession: (sessionId, manifest, sourceClientId) =>
      finalizeLocalBackupDatabaseStreamSession(
        sessionId,
        manifest,
        sourceClientId,
      ),
    cleanupDbStreamSession: (sessionId) =>
      localBackupDatabaseStreamStore.cleanup(sessionId),
    reportDbStreamError: (res, error) =>
      sendLocalBackupDatabaseStreamError(res, error),
  },
  storageSync: {
    limiter: createHonoRateLimiter({
      windowMs: 60 * 1000,
      max: 20000,
      message: { error: "Too many requests. Please retry shortly." },
    }),
    requireAuth: createHonoAuthMiddleware(evaluateAuth),
    getSummary: () =>
      createStorageSyncSummary(
        postgresStorage,
        assetStorageManager.getStorage(),
      ),
    createSession: (input) => storageSyncSessions.create(input),
    getSyncSession: (sessionId) => getStorageSyncSession(sessionId),
    getRawSession: (sessionId) => storageSyncSessions.get(sessionId),
    cancelSession: (sessionId) => {
      storageSyncPersistence.cleanup(sessionId);
      storageSyncSessions.cancel(sessionId);
    },
    planAssets: (session, assets) =>
      storageSyncStaging.planAssets(
        session,
        assets,
        assetStorageManager.getStorage(),
      ),
    getAssetPlan: (session) => storageSyncStaging.getPlan(session),
    writeAssetChunk: (session, assetId, offset, body) =>
      storageSyncStaging.writeAssetChunk(session, assetId, offset, body),
    planSql: (session, body) => storageSyncSqlStaging.plan(session, body),
    getSqlPlan: (session) => storageSyncSqlStaging.getPlan(session),
    writeSqlChunk: (session, offset, body) =>
      storageSyncSqlStaging.writeChunk(session, offset, body),
    validateSql: (session) => storageSyncSqlStaging.validate(session),
    preflightFinalize: (session) =>
      preflightStorageSyncFinalize({
        session,
        sqlStaging: storageSyncSqlStaging,
        assetStaging: storageSyncStaging,
        sqlStorage: postgresStorage,
        assetStorage: assetStorageManager.getStorage(),
      }),
    finalizeSync: async (session) => {
      const result = await databaseMutations.storageSyncFinalize({
        session: session as BulkRestoreInput["session"],
        sqlStaging: storageSyncSqlStaging,
        assetStaging: storageSyncStaging,
        assetStorage: assetStorageManager.getStorage(),
        recoveryStore: storageSyncRecovery,
        gate: storageSyncFinalizeGate,
      });
      session.status = "finalized";
      session.finalizedResult = result;
      session.expiresAt = Date.now() + STORAGE_SYNC_SESSION_TTL_MS;
      let cleanupWarning = null;
      try {
        storageSyncPersistence.saveBase(session);
        await Promise.all([
          storageSyncStaging.cleanupAssets(session.id),
          storageSyncSqlStaging.cleanupSql(session.id),
        ]);
        delete session.assets;
        delete session.sql;
        delete session.activeUploads;
        delete session.sqlUploadInProgress;
      } catch (error) {
        cleanupWarning = toServerError(error).message;
        console.warn(
          "[storage-sync] Finalized staging cleanup failed:",
          cleanupWarning,
        );
      }
      const response = cleanupWarning
        ? { ...result, cleanupWarning }
        : result;
      session.finalizedResult = response;
      try {
        storageSyncPersistence.saveBase(session);
      } catch { }
      return response;
    },
    chunkSizeBytes: STORAGE_SYNC_CHUNK_SIZE_BYTES,
  },
  asset: {
    limiter: createHonoRateLimiter({
      windowMs: 60 * 1000,
      max: 20000,
      message: { error: "Too many requests. Please retry shortly." },
    }),
    requireAuth: createHonoAuthMiddleware(evaluateAuth),
    getPublicConfig: () => assetStorageManager.getPublicConfig(),
    hasActiveImports: () => localBackupImportService.hasActiveImports(),
    setConfig: (body) => assetStorageManager.setConfig(body),
    getAzureConfig: () => assetStorageManager.azureConfig,
    getStoredConfig: () => assetStorageManager.config,
    getStats: () => assetStorageManager.getStorage().getStats(),
    getActiveStorageType: () => assetStorageManager.getStorage().type,
    getActiveAssetDetails: () =>
      assetStorageManager.getStorage().getAssetDetails(),
    getAssetDetailsByTarget: (target) =>
      assetStorageManager.getAssetDetails(target),
    getCatalogedAssetDetails: () => getCatalogedAssetDetails(),
    canUseAssetCatalog: () => canUseAssetCatalog(),
    isHexPath: (value) => isHex(value),
    deleteAssetKeysOperation: async (keys, target) => {
      const result =
        target === "active"
          ? await (async () => {
            await assetStorageManager
              .getStorage()
              .remove(keys.map((key: string) => keyToHex(key)));
            return { deleted: keys.length };
          })()
          : await assetStorageManager.deleteAssetKeys(keys, target);
      if (
        target === "s3" ||
        (target === "active" && assetStorageManager.getStorage().type === "s3")
      ) {
        await removeAssetCatalogKeys(deriveCatalogDeleteKeys(keys));
      }
      return result;
    },
    removeAssetPaths: async (hexFilePaths) => {
      await assetStorageManager.getStorage().remove(hexFilePaths);
      await removeAssetCatalogKeys(
        deriveCatalogDeleteKeys(
          hexFilePaths.map((filePath: string) =>
            Buffer.from(normalizeAuthHeader(filePath), "hex").toString("utf8"),
          ),
        ),
      );
    },
    listAssetKeys: async (prefix) => {
      const storage = assetStorageManager.getStorage();
      return prefix === "assets/" && storage.type === "s3"
        ? await resolveCatalogedAssetKeys(storage, prefix)
        : { keys: await storage.list(prefix), source: "storage" };
    },
    resyncAssetCatalog: () => resyncAssetCatalogFull(),
    isRemoteAssetStorage: () => {
      const storage = assetStorageManager.getStorage();
      return storage.type === "s3" || storage.type === "azuresql";
    },
    migrateFromLocal: (onProgress) => {
      const storage = assetStorageManager.getStorage();
      return storage.migrateFromLocal(savePath, onProgress);
    },
    rollbackToLocal: (onProgress) => {
      const storage = assetStorageManager.getStorage();
      return storage.rollbackToLocal(savePath, onProgress);
    },
    generateMissingThumbnails: (onProgress) => {
      const storage = assetStorageManager.getStorage();
      return storage.generateMissingThumbnails(onProgress);
    },
    resyncCatalogAfterMigration: async () => {
      const storage = assetStorageManager.getStorage();
      if (storage.type === "s3" && canUseAssetCatalog()) {
        await resyncAssetCatalogFull().catch((error: ServerError) => {
          console.warn(
            "[asset-catalog] Post-migration catalog resync failed:",
            toServerError(error).message,
          );
        });
      }
    },
    getAssetStorageForTarget: (target) =>
      target && target !== "active"
        ? assetStorageManager.getStorageByType(target)
        : assetStorageManager.getStorage(),
    writeAssetUpload: async (hexFilePath, req) => {
      const writer =
        assetStorageManager.getStorage().createWriteStream(hexFilePath);
      try {
        let received = 0;
        for await (const chunk of req) {
          received += chunk.length;
          if (received > ASSET_WRITE_MAX_BYTES) {
            const error = new Error(
              "Asset exceeds the 100 MB upload limit",
            ) as Error & {
              statusCode: number;
            };
            error.statusCode = 413;
            throw error;
          }
          if (!writer.stream.write(chunk)) await once(writer.stream, "drain");
        }
        writer.stream.end();
        await writer.done();
        await upsertAssetCatalogKey(
          Buffer.from(normalizeAuthHeader(hexFilePath), "hex").toString("utf8"),
          received,
        );
        return { received };
      } catch (error) {
        await writer.abort().catch(() => { });
        throw error;
      }
    },
    cleanLocalAssets: () => assetStorageManager.cleanLocalAssets(),
  },
  bulk: {
    limiter: createHonoRateLimiter({
      windowMs: 60 * 1000,
      max: 20000,
      message: { error: "Too many requests. Please retry shortly." },
    }),
    requireAuth: createHonoAuthMiddleware(evaluateAuth),
    getStorage: () => assetStorageManager.getStorage(),
    resolveCatalogedAssetKeys: (storage, prefix) =>
      resolveCatalogedAssetKeys(storage as AssetStorage, prefix),
    isHexPath: (value) => isHex(value),
    upsertAssetCatalogEntries: (entries) =>
      upsertAssetCatalogEntries(entries),
    writeContentType: BULK_WRITE_CONTENT_TYPE,
    readPrefetchConcurrency: BULK_READ_PREFETCH_CONCURRENCY,
    maxNameBytes: BULK_WRITE_MAX_NAME_BYTES,
    maxChunkBytes: BULK_WRITE_MAX_CHUNK_BYTES,
    maxFiles: BULK_WRITE_MAX_FILES,
    maxOpenFiles: BULK_WRITE_MAX_OPEN_FILES,
    s3BulkUploadConcurrency: S3_BULK_UPLOAD_CONCURRENCY,
    createProtocolError: (message) => createBulkProtocolError(message),
  },
  proxy: {
    limiter: createHonoRateLimiter({
      windowMs: 60 * 1000,
      max: 20000,
      message: { error: "Too many requests. Please retry shortly." },
    }),
    checkProxyAuth: (req, res) => checkProxyAuth(req, res),
    reverseProxyGet: (req, res, next) => reverseProxyFunc_get(req, res, next),
    reverseProxy: (req, res, next) => reverseProxyFunc(req, res, next),
    hubProxy: (req, res) => hubProxyFunc(req, res),
    sanitizeTargetUrl: (url) => sanitizeTargetUrl(url),
    normalizeForwardHeaders: (input) => normalizeForwardHeaders(input),
    normalizeHeartbeatSec: (value) => normalizeHeartbeatSec(value),
    createStreamJob: (input) =>
      createProxyStreamJob({
        heartbeatSec: input.heartbeatSec,
        timeoutMs: input.timeoutMs as number,
      }),
    runStreamJob: (job, input) =>
      void runProxyStreamJob(job as ProxyStreamJob, input as ProxyStreamArgs),
    abortStreamJob: (jobId) => {
      const job = proxyStreamJobs.get(jobId);
      if (!job) return;
      job.abortController.abort();
      markJobDone(job);
      cleanupJob(jobId);
    },
    getStreamJob: (jobId) => proxyStreamJobs.get(jobId),
    getStreamJobCount: () => proxyStreamJobs.size,
    maxBodyBase64Bytes: PROXY_STREAM_MAX_BODY_BASE64_BYTES,
    maxActiveJobs: PROXY_STREAM_MAX_ACTIVE_JOBS,
  },
});
const nodeServerBridge = createHonoBridge(nodeServerApp);
app.use("/api/db-config", nodeServerBridge);
// 인증 핵심 라우트 마운트: 제한자는 공유 인스턴스 유지를 위해 Express 측에
// 남기며, 라우트 본문은 Hono 앱이 서빙한다.
app.use("/api/test_auth", authRouteLimiter, nodeServerBridge);
app.use("/api/login", loginRouteLimiter, nodeServerBridge);
app.use("/api/crypto", nodeServerBridge);
app.use("/api/set_password", loginRouteLimiter, nodeServerBridge);
app.use("/api/health", nodeServerBridge);
app.use("/api/client-capabilities", nodeServerBridge);
app.use("/api/realtime/generation-state", nodeServerBridge);
app.use("/api/realtime/generation-cancel", nodeServerBridge);
app.use("/api/push", nodeServerBridge);
app.use("/api/postgres-config", nodeServerBridge);
app.use("/api/charx-export", nodeServerBridge);
app.use("/api/local-backup/import", nodeServerBridge);
app.use("/api/local-backup/export", nodeServerBridge);
app.use("/api/local-backup/database-stream", nodeServerBridge);
app.use("/api/storage-sync", nodeServerBridge);
app.use("/api/s3-config", nodeServerBridge);
app.use("/api/s3-test", nodeServerBridge);
app.use("/api/s3-stats", nodeServerBridge);
app.use("/api/s3-asset-details", nodeServerBridge);
app.use("/api/storage-assets-delete", nodeServerBridge);
app.use("/api/storage-local-clean", nodeServerBridge);
app.use("/api/s3-migrate", nodeServerBridge);
app.use("/api/s3-rollback", nodeServerBridge);
app.use("/api/s3-generate-thumbnails", nodeServerBridge);
app.use("/api/read", nodeServerBridge);
app.use("/api/remove", nodeServerBridge);
app.use("/api/list", nodeServerBridge);
app.use("/api/asset-catalog/resync", nodeServerBridge);
app.use("/api/write", nodeServerBridge);
app.use("/api/read-bulk", nodeServerBridge);
app.use("/api/write-bulk", nodeServerBridge);
app.use("/proxy", nodeServerBridge);
app.use("/proxy2", nodeServerBridge);
app.use("/proxy-stream-jobs", nodeServerBridge);
app.use("/hub-proxy", nodeServerBridge);
// The root index route is the only non-/api route served by the Hono app;
// every other request keeps falling through to the express chain unchanged.
// 루트 인덱스 라우트가 Hono 앱이 서빙하는 유일한 /api 외 라우트이며, 다른
// 모든 요청은 express 체인에 그대로 통과한다.
app.use((req, res, next) => {
  if (req.path !== "/" && req.path !== "") return next();
  return nodeServerBridge(req, res, next);
});

registerBackupRoutes(app, {
  limiter: authenticatedRouteLimiter,
  checkAuth: async (req, res) => await checkAuth(req, res),
  isSecureConfigRequest: isSecurePostgresConfigRequest,
  getPrimaryStorage: () => postgresStorage,
  getBackupStorage: () => backupStorage,
  setBackupStorage: (storage) => {
    backupStorage = storage;
  },
  getBackupConfig: () => backupConfig,
  setBackupConfig: (config) => {
    backupConfig = config;
  },
  runtime: backupRuntime,
  savePath,
  maskPostgresConnectionString,
  supportedVendors: SUPPORTED_VENDORS,
  testConnection,
  normalizeVendorParams,
  isVendorConfigComplete,
  applyBackupConfig,
  activateBackupStorage,
  syncBackupSnapshotTimer,
  enqueueBackupWrite,
  mirrorFullBackupToBackup,
  restoreBackupToMainDatabase,
  deactivateBackupStorage,
  removeBackupConfig,
  StoragePayloadError,
});

nodeChatExecutor.registerRoutes(app, {
  auth: checkAuth,
  limiter: authenticatedRouteLimiter,
});
const illustrationImages = illusImages.createIllustrationImages(
  () => assetStorageManager.getStorage(),
  upsertAssetCatalogEntries,
  removeAssetCatalogKeys,
);
const illustrationExecutor = illusExecutor.createNodeIllustrationExecutor({
  onProgress: (target) => {
    realtimeEventHub.broadcast("illustration-progress", target);
  },
  getStorage: () => createIllustrationStorageView(postgresStorage),
  commit: commitFromServer,
  imageRuntime: illustrationImages.runtime,
  storeImage: illustrationImages.storeImage,
  removeImage: illustrationImages.removeImage,
});
illustrationExecutor.registerRoutes(app, {
  auth: checkAuth,
  limiter: authenticatedRouteLimiter,
  jsonParser: express.json({ limit: "16mb" }),
});
nodeProviderExecutor.registerRoutes(app, {
  auth: checkAuth,
  limiter: authenticatedRouteLimiter,
});
hypaMemoryExecutor.registerRoutes(app, {
  auth: checkAuth,
  limiter: authenticatedRouteLimiter,
  getScope: getAuthenticatedIndexScope,
});

// JSON 배치 그룹은 Hono로 이전됨: 제한자와 인증은 라우트 단위 미들웨어로
// Hono 앱이 적용하며, 브릿지만 이 영역에 마운트한다.
app.use("/api/tokenize-count", nodeServerBridge);
app.use("/api/lore-match-batch", nodeServerBridge);
app.use("/api/lore-resolve", nodeServerBridge);
app.use("/api/vector-index", nodeServerBridge);

const oauthData: {
  client_id: string;
  client_secret: string;
  config: import("openid-client").Configuration | null;
  code_verifier: string;
} = {
  client_id: "",
  client_secret: "",
  config: null,
  code_verifier: "",
};
function getRequestUrl(req: BaseRequest) {
  const host = req.get("host");
  if (!host) throw new Error("Request host is required for OAuth2");
  return new URL(req.originalUrl || req.url, `${req.protocol}://${host}`);
}
// OAuth2 라우트는 Hono로 이전됨: 제한자는 공유 인스턴스 유지를 위해 Express
// 측에 남기며, 라우트 본문은 Hono 앱이 서빙한다. 핸들러에서 발생한 에러는
// hono onError가 express 에러 미들웨어와 동일한 매핑을 적용한다.
app.get("/api/oauth_login", loginRouteLimiter, nodeServerBridge);
app.get("/api/oauth_callback", loginRouteLimiter, nodeServerBridge);

app.use(
  (error: ServerError, req: Request, res: Response, next: NextFunction) => {
    if (error?.type === "entity.too.large" || error?.status === 413) {
      const isStoragePayload = isLargeStorageJsonRequest(req);
      res.status(413).send({
        error: isStoragePayload
          ? `PostgreSQL JSON payload exceeds the configured ${postgresJsonBodyLimit} limit`
          : "Request payload exceeds the configured 100mb limit",
        code: "payload_too_large",
      });
      return;
    }

    const mapped = mapServerError(error, {
      method: req.method,
      path: req.path,
    });
    if (res.headersSent) return next(error);
    res.status(mapped.status).send(mapped.body);
  },
);

async function getHttpsOptions() {
  const keyPath = path.join(sslPath, "server.key");
  const certPath = path.join(sslPath, "server.crt");

  try {
    await fs.access(keyPath);
    await fs.access(certPath);

    const [key, cert] = await Promise.all([
      fs.readFile(keyPath),
      fs.readFile(certPath),
    ]);

    return { key, cert };
  } catch (error) {
    console.error("[Server] SSL setup errors:", toServerError(error).message);
    console.log("[Server] Start the server with HTTP instead of HTTPS...");
    return null;
  }
}

function setupProxyStreamWebSocket(server: Server) {
  const wsServer = new WebSocketServer({ noServer: true });
  const realtimeWsServer = new WebSocketServer({ noServer: true });
  server.on(
    "upgrade",
    async (
      req: IncomingMessage,
      socket: import("node:stream").Duplex,
      head: Buffer,
    ) => {
      try {
        const reqUrl = new URL(
          req.url ?? "/",
          `http://${req.headers.host ?? "localhost"}`,
        );
        const auth =
          reqUrl.searchParams.get("risu-auth") || req.headers["risu-auth"];

        if (reqUrl.pathname === "/api/realtime/ws") {
          realtimeWsServer.handleUpgrade(req, socket, head, (ws: WebSocket) => {
            realtimeWsServer.emit("connection", ws, req);
          });
          return;
        }

        if (
          !reqUrl.pathname.startsWith("/proxy-stream-jobs/") ||
          !reqUrl.pathname.endsWith("/ws")
        ) {
          socket.destroy();
          return;
        }

        if (
          !(await isAuthorizedProxyRequest({ headers: { "risu-auth": auth } }))
        ) {
          socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
          socket.destroy();
          return;
        }

        const pathParts = reqUrl.pathname.split("/").filter(Boolean);
        const jobId = pathParts.length >= 3 ? pathParts[1] : "";
        const job = proxyStreamJobs.get(jobId);
        if (!job) {
          socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
          socket.destroy();
          return;
        }

        wsServer.handleUpgrade(req, socket, head, (ws: WebSocket) => {
          wsServer.emit("connection", ws, req, jobId);
        });
      } catch {
        socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
        socket.destroy();
      }
    },
  );

  realtimeWsServer.on("connection", (ws: WebSocket) => {
    const authTimer = setTimeout(
      () => ws.close(1008, "Authentication timeout"),
      10_000,
    );
    authTimer.unref?.();
    ws.once("message", async (raw) => {
      try {
        const message = JSON.parse(raw.toString());
        if (message?.type !== "authenticate") {
          throw new Error("Authentication required");
        }
        const authorized = await isAuthorizedProxyRequest({
          headers: { "risu-auth": message.auth },
        });
        if (!authorized) {
          ws.close(1008, "Unauthorized");
          return;
        }
        clearTimeout(authTimer);
        realtimeEventHub.connectWebSocket(ws, {
          clientId: message.clientId,
          lastEventId: message.lastEventId,
        });
      } catch {
        clearTimeout(authTimer);
        ws.close(1008, "Invalid authentication message");
      }
    });
    ws.once("close", () => clearTimeout(authTimer));
  });

  wsServer.on(
    "connection",
    (ws: WebSocket, _req: IncomingMessage, jobId?: string) => {
      const job = jobId === undefined ? undefined : proxyStreamJobs.get(jobId);
      if (!job) {
        ws.close();
        return;
      }

      job.clients.add(ws);
      ws.send(JSON.stringify({ type: "job_accepted", jobId }));
      for (const event of job.pendingEvents) ws.send(event);

      job.pendingEvents = [];
      job.pendingBytes = 0;

      const pingTimer = setInterval(() => {
        if (ws.readyState !== ws.OPEN) return;

        ws.send(JSON.stringify({ type: "ping", ts: Date.now() }));
      }, job.heartbeatSec * 1000);

      ws.on("close", () => {
        clearInterval(pingTimer);
        if (jobId === undefined) return;
        const currentJob = proxyStreamJobs.get(jobId);
        if (!currentJob) return;

        currentJob.clients.delete(ws);
        if (currentJob.done && currentJob.clients.size === 0) {
          cleanupJob(jobId);
        }
      });

      ws.on("error", () => {
        clearInterval(pingTimer);
      });
    },
  );
}

let activeHttpServer: Server | null = null;
let shutdownInProgress = false;

function listenHttpServer(
  server: Server,
  port: number,
  host: string | null = null,
) {
  return new Promise<void>((resolve, reject) => {
    const onError = (error: ServerError) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    if (host) server.listen(port, host);
    else server.listen(port);
  });
}

async function startServer() {
  try {
    const storageTarget = describeStorageTarget(dbVendor, postgresStorage);
    console.log(
      `[Server startup] Storage vendor: ${dbVendor}; target: ${storageTarget}; ` +
      `startup timeout: ${storageStartupSettings.startupTimeoutMs}ms; ` +
      `progress interval: ${storageStartupSettings.heartbeatMs}ms.`,
    );
    try {
      await initializePrimaryStorage(
        postgresStorage,
        dbVendor,
        `Step 1/4 initialize ${dbVendor} storage`,
      );
    } catch (error) {
      console.error(
        `[Server startup] SQL storage is unavailable; continuing in recovery mode: ` +
        sanitizeSensitiveText(toServerError(error).message),
      );
    }
    await runStartupStage(
      {
        scope: "Server startup",
        operation: "Step 2/4 initialize asset storage",
        heartbeatMs: storageStartupSettings.heartbeatMs,
      },
      async () => {
        await assetStorageManager.init();
        assetStorageInitialized = true;
        await reconcileLocalBackupRestoreState();
      },
    );
    await runStartupStage(
      {
        scope: "Server startup",
        operation: "Step 3/4 persist bootstrap configuration",
        heartbeatMs: storageStartupSettings.heartbeatMs,
      },
      async () => {
        if (
          !postgresManagedByEnvironment &&
          !postgresConfigExists &&
          postgresBootstrapUrl
        ) {
          await persistPostgresServerConfig(postgresServerConfig);
        }
      },
    );
    // 자동 마이그레이션 제거: 사용자가 명시적으로 마이그레이션을 승인할 때만 수행.
    // /api/db-config POST (migrate: true) 또는 /api/database-v2/migrate-legacy 에서 트리거.
    const port = process.env.PORT ? Number(process.env.PORT) : 6001;
    const listenHost = resolveListenHost();
    const httpsOptions = await getHttpsOptions();
    const protocol = httpsOptions ? "HTTPS" : "HTTP";
    const server = httpsOptions
      ? https.createServer(httpsOptions, app)
      : http.createServer(app);
    // Large backup uploads on slow connections must outlive Node's default
    // five-minute request deadline. Keep the separate header timeout intact.
    server.requestTimeout = 0;
    activeHttpServer = server;
    setupProxyStreamWebSocket(server);

    await runStartupStage(
      {
        scope: "Server startup",
        operation: `Step 4/4 listen for ${protocol} requests`,
        detail: listenHost
          ? `host=${listenHost}; port=${port}`
          : `port=${port}`,
        timeoutMs: 30000,
        heartbeatMs: storageStartupSettings.heartbeatMs,
      },
      () => listenHttpServer(server, port, listenHost),
    );
    console.log(`[Server] ${protocol} server is running.`);
    console.log(
      `[Server] ${httpsOptions ? "https" : "http"}://${formatListenHost(listenHost)}:${port}/`,
    );
    if (!isPrimaryStorageReady()) {
      console.warn(
        `[Server startup] Recovery mode is active (${primaryStorageRuntime.status}). ` +
        "Application data APIs are locked until SQL storage is ready.",
      );
    }
  } catch (error) {
    console.error(
      `[Server startup] Fatal startup failure: ` +
      `${sanitizeSensitiveText(toServerError(error).name)}: ${sanitizeSensitiveText(toServerError(error).message)}`,
    );
    process.exit(1);
  }
}

async function shutdownServer(signal: NodeJS.Signals) {
  if (shutdownInProgress) {
    console.warn(
      `[Server shutdown] Received ${signal} while shutdown is already in progress.`,
    );
    return;
  }
  shutdownInProgress = true;
  console.warn(
    `[Server shutdown] Received ${signal}; stopping HTTP and storage resources.`,
  );
  const forceExitTimer = setTimeout(() => {
    console.error(
      "[Server shutdown] Graceful shutdown exceeded 10s; forcing process exit.",
    );
    process.exit(1);
  }, 10000);
  forceExitTimer.unref?.();

  try {
    const server = activeHttpServer;
    if (server?.listening) {
      await new Promise((resolve) => server.close(resolve));
    }

    await flushVectorIndexPersistence();
    if (backupStorage && typeof backupStorage.close === "function") {
      await backupStorage.close();
    }

    if (postgresStorage && typeof postgresStorage.close === "function") {
      await postgresStorage.close();
    }

    clearTimeout(forceExitTimer);
    console.log(
      `[Server shutdown] Graceful shutdown after ${signal} completed.`,
    );
    process.exit(0);
  } catch (error) {
    clearTimeout(forceExitTimer);
    console.error(
      `[Server shutdown] Shutdown after ${signal} failed: ` +
      sanitizeSensitiveText(toServerError(error).message),
    );
    process.exit(1);
  }
}

process.once("SIGTERM", () => void shutdownServer("SIGTERM"));
process.once("SIGINT", () => void shutdownServer("SIGINT"));

(async () => {
  setInterval(() => {
    const now = Date.now();
    for (const [jobId, job] of proxyStreamJobs.entries()) {
      if (
        !job.done &&
        now >= job.deadlineAt &&
        !job.abortController.signal.aborted
      ) {
        job.abortController.abort();
      }

      if (
        job.done &&
        job.clients.size === 0 &&
        job.cleanupAt > 0 &&
        now >= job.cleanupAt
      ) {
        cleanupJob(jobId);
        continue;
      }
      if (
        !job.done &&
        now - job.updatedAt >
        Math.max(PROXY_STREAM_DEFAULT_TIMEOUT_MS, job.timeoutMs * 2)
      ) {
        cleanupJob(jobId);
      }
    }
  }, PROXY_STREAM_GC_INTERVAL_MS);
  await startServer();
})();
