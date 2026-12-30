import { z } from "zod";
import type {
  DriverConfig,
  DriverPlatform,
  StorageDriverRegistry,
} from "../../shared/storage/src/driverSpi.ts";
import type { ISqlStorage } from "../../shared/storage/src/sqlStorage.ts";
import {
  storageRpcDomainSchema,
  undefinedArgSentinelSchema,
  type StorageRpcDomain,
  type StorageRpcDomainMap,
  type StorageRpcDomainTarget,
  type StorageRpcResult,
} from "../../shared/protocol/src/storageRpc.ts";

/** One storage call that went through the RPC surface. */
export interface StorageRpcInvocation {
  readonly domain: string;
  readonly method: string;
  readonly args: ArrayLike<unknown>;
  readonly result: StorageRpcResult;
  readonly revision: number | null;
  readonly sourceClientId: string | null;
}

/** Context provided to the platform-agnostic backend API router. */
export interface BackendApiContext {
  readonly platform: DriverPlatform;
  readonly drivers: StorageDriverRegistry;
  getStorage: () => ISqlStorage | null;
  setStorage: (storage: ISqlStorage) => Promise<void> | void;
  onStorageRpc?: (invocation: StorageRpcInvocation) => void;
}

/** Serialized outcome of one storage RPC invocation. */
export type StorageRpcDispatchResult =
  | {
      readonly ok: true;
      readonly body:
        | { readonly __type: "undefined" }
        | { readonly result: unknown };
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly error: string;
      readonly code: string;
    };

/** Input payload for a single storage RPC call. */
export interface StorageRpcCallInput {
  readonly domain?: string;
  readonly method?: string;
  readonly args?: unknown;
  readonly sourceClientId?: string | null;
}

/** Platform-agnostic Web Standard HTTP request handler. */
export interface BackendApiRouter {
  fetch(request: Request): Promise<Response>;
  dispatchRpc(call: StorageRpcCallInput): Promise<StorageRpcDispatchResult>;
}

interface RpcErrorDescriptor {
  status: number;
  error: string;
  code: string;
}

const MAX_RPC_BATCH_SIZE = 256;

const BLOCKED_RPC_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const driverConfigSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean()]),
);

const driverActionBodySchema = z.strictObject({
  config: driverConfigSchema.nullable().optional(),
});

const rawRpcCallSchema = z.strictObject({
  domain: z.string().nullable().optional(),
  method: z.string().nullable().optional(),
  args: z.unknown().optional(),
});

const rpcBatchBodySchema = z.strictObject({
  calls: z.array(rawRpcCallSchema),
});

/**
 * Static accessor table mapping each validated RPC domain name to its typed
 * `ISqlStorage` target without allocating a map per call.
 * 검증된 각 RPC 도메인 이름을 호출당 맵 할당 없이 타입이 지정된 `ISqlStorage`
 * 대상으로 연결하는 정적 접근자 테이블.
 */
const STORAGE_DOMAIN_ACCESSORS = {
  root: (storage: ISqlStorage) => storage,
  table: (storage: ISqlStorage) => storage.table,
  stats: (storage: ISqlStorage) => storage.stats,
  revision: (storage: ISqlStorage) => storage.revision,
  chat: (storage: ISqlStorage) => storage.chat,
  "chat.position": (storage: ISqlStorage) => storage.chat.position,
  "chat.folder": (storage: ISqlStorage) => storage.chat.folder,
  message: (storage: ISqlStorage) => storage.message,
  branch: (storage: ISqlStorage) => storage.branch,
  plugin: (storage: ISqlStorage) => storage.plugin,
  "plugin.script": (storage: ISqlStorage) => storage.plugin.script,
  character: (storage: ISqlStorage) => storage.character,
  "character.position": (storage: ISqlStorage) => storage.character.position,
  group: (storage: ISqlStorage) => storage.group,
  authorNote: (storage: ISqlStorage) => storage.authorNote,
  "authorNote.scriptWrite": (storage: ISqlStorage) =>
    storage.authorNote.scriptWrite,
  persona: (storage: ISqlStorage) => storage.persona,
  "persona.active": (storage: ISqlStorage) => storage.persona.active,
  preset: (storage: ISqlStorage) => storage.preset,
  "preset.active": (storage: ISqlStorage) => storage.preset.active,
  lorebook: (storage: ISqlStorage) => storage.lorebook,
  module: (storage: ISqlStorage) => storage.module,
  prompt: (storage: ISqlStorage) => storage.prompt,
  script: (storage: ISqlStorage) => storage.script,
  pluginCustomStorage: (storage: ISqlStorage) => storage.pluginCustomStorage,
  setting: (storage: ISqlStorage) => storage.setting,
  coldStorage: (storage: ISqlStorage) => storage.coldStorage,
  restore: (storage: ISqlStorage) => storage.restore,
  assetCatalog: (storage: ISqlStorage) => storage.assetCatalog,
} satisfies {
  [K in StorageRpcDomain]: (storage: ISqlStorage) => StorageRpcDomainMap[K];
};

/**
 * Reads a method property from an `ISqlStorage` domain instance without
 * traversing onto `Object.prototype`.
 * `Object.prototype`으로 올라가지 않고 `ISqlStorage` 도메인 인스턴스에서
 * 메서드 속성을 읽는다.
 */
function readTargetMethod(
  target: StorageRpcDomainTarget,
  method: string,
): unknown {
  let current: object | null = target;
  while (current !== null && current !== Object.prototype) {
    const descriptor = Object.getOwnPropertyDescriptor(current, method);
    if (descriptor) return descriptor.value;
    const proto: unknown = Object.getPrototypeOf(current);
    current = proto !== null && typeof proto === "object" ? proto : null;
  }
  return undefined;
}

/**
 * Validates and invokes a method on an RPC storage target while blocking prototype-pollution keys.
 * 프로토타입 오염 키를 차단하면서 RPC 저장소 대상의 메서드를 검증하고 호출함.
 */
function invokeTypedMethod(
  target: StorageRpcDomainTarget,
  method: string,
  label: string,
  args: ArrayLike<unknown>,
): unknown {
  if (BLOCKED_RPC_KEYS.has(method)) {
    throw new Error(`Unknown storage method: ${label}`);
  }
  const parsed = z.function().safeParse(readTargetMethod(target, method));
  if (!parsed.success) {
    throw new Error(`Unknown storage method: ${label}`);
  }
  return Reflect.apply(parsed.data, target, args);
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function defaultErrorCode(status: number): string {
  if (status === 404) return "NotFound";
  if (status === 503) return "ServiceUnavailable";
  return "BadRequest";
}

function errorResponse(
  message: string,
  status = 400,
  code = defaultErrorCode(status),
): Response {
  return jsonResponse({ error: message, code }, status);
}

async function readJsonBody(request: Request): Promise<unknown> {
  const text = await request.text();
  if (!text) return {};
  const parsed: unknown = JSON.parse(text);
  return parsed;
}

function readRevision(storage: ISqlStorage): number | null {
  try {
    return storage.getRevision();
  } catch {
    return null;
  }
}

function normalizeRpcResult(value: unknown): StorageRpcResult {
  if (
    typeof value === "function" ||
    typeof value === "symbol" ||
    typeof value === "bigint"
  ) {
    throw new TypeError(`Unsupported storage RPC result type: ${typeof value}`);
  }
  return value;
}

async function handleStorageRpc(
  storage: ISqlStorage,
  domain: string,
  method: string,
  args: ArrayLike<unknown>,
): Promise<StorageRpcResult> {
  const parsedDomain = storageRpcDomainSchema.safeParse(domain);
  if (!parsedDomain.success) {
    throw new Error(`Unknown storage domain: ${domain}`);
  }
  const target = STORAGE_DOMAIN_ACCESSORS[parsedDomain.data](storage);
  const label =
    parsedDomain.data === "root" ? method : `${parsedDomain.data}.${method}`;
  return normalizeRpcResult(
    await Promise.resolve(invokeTypedMethod(target, method, label, args)),
  );
}

function decodeRpcArgs(rawArgs: unknown): ArrayLike<unknown> {
  if (rawArgs === undefined) return [];
  if (Array.isArray(rawArgs) === false) {
    throw new TypeError("Storage RPC args must be an array");
  }
  return rawArgs.map((item: unknown) =>
    undefinedArgSentinelSchema.safeParse(item).success ? undefined : item,
  );
}

function classifyRpcError(error: unknown): RpcErrorDescriptor {
  const message = error instanceof Error ? error.message : String(error);
  const name = error instanceof Error ? error.name : "Error";
  let status = 500;
  if (
    name === "PostgresRevisionConflictError" ||
    name === "StorageRevisionConflictError"
  ) {
    status = 409;
  } else if (
    name === "PostgresPayloadError" ||
    name === "StoragePayloadError"
  ) {
    status = 400;
  }
  return { status, error: message, code: name };
}

function observeRpc(
  ctx: BackendApiContext,
  storage: ISqlStorage,
  invocation: Omit<StorageRpcInvocation, "revision" | "sourceClientId">,
  sourceClientId: string | null | undefined,
): void {
  if (!ctx.onStorageRpc) return;
  try {
    ctx.onStorageRpc({
      ...invocation,
      revision: readRevision(storage),
      sourceClientId: sourceClientId ?? null,
    });
  } catch (error) {
    console.warn("[storage-rpc] observer failed:", error);
  }
}

function encodeRpcResult(result: StorageRpcResult): StorageRpcDispatchResult {
  if (result === undefined) {
    return { ok: true, body: { __type: "undefined" } };
  }
  return { ok: true, body: { result } };
}

async function executeSingleRpc(
  ctx: BackendApiContext,
  storage: ISqlStorage,
  call: StorageRpcCallInput,
): Promise<StorageRpcDispatchResult> {
  const domain = call.domain;
  const method = call.method;
  if (!domain || !method) {
    return {
      ok: false,
      status: 400,
      error: "domain and method are required",
      code: "BadRequest",
    };
  }
  let decodedArgs: ArrayLike<unknown>;
  try {
    decodedArgs = decodeRpcArgs(call.args);
  } catch (error) {
    return { ok: false, status: 400, code: "BadRequest", error: String(error) };
  }
  try {
    const result = await handleStorageRpc(storage, domain, method, decodedArgs);
    observeRpc(ctx, storage, {
      domain,
      method,
      args: decodedArgs,
      result,
    }, call.sourceClientId);
    return encodeRpcResult(result);
  } catch (error) {
    return { ok: false, ...classifyRpcError(error) };
  }
}

async function handleDriverAction(
  ctx: BackendApiContext,
  request: Request,
  driverId: string,
  action: string,
): Promise<Response> {
  const driver = ctx.drivers.get(driverId);
  if (!driver) {
    return errorResponse(`Storage driver not found: ${driverId}`, 404);
  }
  const parsedBody = driverActionBodySchema.safeParse(
    await readJsonBody(request),
  );
  const config: DriverConfig =
    parsedBody.success && parsedBody.data.config
      ? parsedBody.data.config
      : {};
  if (driver.validateConfig) {
    const validation = driver.validateConfig(config);
    if (!validation.valid) {
      return errorResponse(
        validation.error ?? "Invalid driver configuration",
        400,
      );
    }
  }
  if (action === "test") {
    const result = await driver.testConnection(config);
    return jsonResponse(result, result.ok ? 200 : 400);
  }
  const nextStorage = await driver.createStorage(config);
  await ctx.setStorage(nextStorage);
  return jsonResponse({
    ok: true,
    driverId,
    revision: nextStorage.getRevision(),
  });
}

async function handleDriverRegistry(
  ctx: BackendApiContext,
  request: Request,
  pathname: string,
  method: string,
): Promise<Response | null> {
  if (method === "GET" && pathname === "/api/v1/drivers") {
    return jsonResponse({
      platform: ctx.platform,
      drivers: ctx.drivers.list(ctx.platform),
    });
  }
  const match = pathname.match(
    /^\/api\/v1\/drivers\/([^/]+)\/(test|activate)$/,
  );
  if (method !== "POST" || !match) return null;
  return handleDriverAction(
    ctx,
    request,
    decodeURIComponent(match[1]),
    match[2],
  );
}

async function readStorageRpcCall(
  request: Request,
): Promise<StorageRpcCallInput> {
  const body = await readJsonBody(request);
  const call = rawRpcCallSchema.safeParse(body);
  return call.success ? normalizeBatchCall(call.data) : {};
}

async function handleStorageRpcRoute(
  ctx: BackendApiContext,
  storage: ISqlStorage,
  request: Request,
): Promise<Response> {
  const call = await readStorageRpcCall(request);
  const outcome = await executeSingleRpc(ctx, storage, call);
  if (!outcome.ok) {
    return jsonResponse(
      { error: outcome.error, code: outcome.code },
      outcome.status,
    );
  }
  return jsonResponse(outcome.body);
}

async function handleStorageState(
  storage: ISqlStorage,
  pathname: string,
  method: string,
): Promise<Response | null> {
  if (method === "GET" && pathname === "/api/v1/storage/state") {
    return jsonResponse(await storage.getState());
  }
  if (method === "GET" && pathname === "/api/v1/storage/summary") {
    return jsonResponse(await storage.getStorageSyncSummary());
  }
  return null;
}

function normalizeBatchCall(call: z.infer<typeof rawRpcCallSchema>): StorageRpcCallInput {
  return {
    domain: call.domain ?? undefined,
    method: call.method ?? undefined,
    args: call.args,
  };
}

function batchResult(
  outcome: StorageRpcDispatchResult,
):
  | ({ ok: true } & Extract<StorageRpcDispatchResult, { ok: true }>["body"])
  | { ok: false; error: string; code: string; status: number } {
  if (outcome.ok) return { ok: true, ...outcome.body };
  return {
    ok: false,
    error: outcome.error,
    code: outcome.code,
    status: outcome.status,
  };
}

async function handleRpcBatch(
  ctx: BackendApiContext,
  storage: ISqlStorage,
  request: Request,
): Promise<Response> {
  const body = await readJsonBody(request);
  const parsedBody = rpcBatchBodySchema.safeParse(body);
  if (!parsedBody.success) {
    return errorResponse("calls array is required", 400);
  }
  const rawCalls = parsedBody.data.calls;
  if (rawCalls.length > MAX_RPC_BATCH_SIZE) {
    return errorResponse(
      `Batch size ${rawCalls.length} exceeds limit of ${MAX_RPC_BATCH_SIZE}`,
      400,
    );
  }
  const sourceClientId = request.headers.get("x-risu-client-id");
  const results = [];
  for (const entry of rawCalls) {
    const outcome = await executeSingleRpc(
      ctx,
      storage,
      { ...normalizeBatchCall(entry), sourceClientId },
    );
    results.push(batchResult(outcome));
  }
  return jsonResponse({ results });
}

/**
 * Creates a platform-agnostic Web Standard API router.
 * 플랫폼 중립 Web Standard API 라우터를 만듭니다.
 */
export function createBackendApiRouter(
  ctx: BackendApiContext,
): BackendApiRouter {
  return {
    async dispatchRpc(
      call: StorageRpcCallInput,
    ): Promise<StorageRpcDispatchResult> {
      const storage = ctx.getStorage();
      if (!storage) {
        return {
          ok: false,
          status: 503,
          error: "No active storage driver configured",
          code: "ServiceUnavailable",
        };
      }
      return executeSingleRpc(ctx, storage, call);
    },

    async fetch(request: Request): Promise<Response> {
      try {
        const url = new URL(request.url, "http://localhost");
        const pathname = url.pathname;
        const method = request.method.toUpperCase();
        const driverResponse = await handleDriverRegistry(
          ctx,
          request,
          pathname,
          method,
        );
        if (driverResponse) return driverResponse;
        const storage = ctx.getStorage();
        if (!storage) {
          return errorResponse("No active storage driver configured", 503);
        }
        const stateResponse = await handleStorageState(
          storage,
          pathname,
          method,
        );
        if (stateResponse) return stateResponse;
        if (method === "POST" && pathname === "/api/v1/storage/rpc") {
          return handleStorageRpcRoute(ctx, storage, request);
        }
        if (method === "POST" && pathname === "/api/v1/storage/rpc/batch") {
          return handleRpcBatch(ctx, storage, request);
        }
        return errorResponse(`Not found: ${method} ${pathname}`, 404);
      } catch (error) {
        const classified = classifyRpcError(error);
        return jsonResponse(
          { error: classified.error, code: classified.code },
          classified.status,
        );
      }
    },
  };
}
