import { z } from "zod";
import type { JsonObject, JsonValue } from "../../shared/protocol/json.ts";
import {
  parseJsonObject,
  parseJsonValue,
} from "../../shared/protocol/jsonValue.ts";
import type {
  DriverConfig,
  DriverPlatform,
  StorageDriverRegistry,
} from "../../shared/storage/src/driverSpi.ts";
import type { ISqlStorage } from "../../shared/storage/src/sqlStorage.ts";

/** A decoded RPC argument. */
export type RpcArgument = JsonValue | undefined;

/** One storage call that went through the RPC surface. */
export interface StorageRpcInvocation {
  readonly domain: string;
  readonly method: string;
  readonly args: readonly RpcArgument[];
  readonly result: unknown;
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
      readonly currentRevision?: number;
    };

/** Input payload for a single storage RPC call. */
export interface StorageRpcCallInput {
  readonly domain?: string;
  readonly method?: string;
  readonly args?: JsonValue[];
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
  currentRevision?: number;
}

const MAX_RPC_BATCH_SIZE = 256;

const BLOCKED_RPC_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const undefinedSentinelSchema = z.object({
  __type: z.literal("undefined"),
});

const driverActionBodySchema = z.object({
  config: z.unknown().optional(),
});

const rawRpcCallSchema = z.object({
  domain: z.string().optional().catch(undefined),
  method: z.string().optional().catch(undefined),
  args: z.unknown().optional(),
});

const rpcBatchBodySchema = z.object({
  calls: z.array(z.unknown()),
});

/**
 * Builds an explicit map of RPC-accessible `ISqlStorage` domain objects.
 * RPC로 접근 가능한 `ISqlStorage` 도메인 객체의 명시적 맵을 생성함.
 */
function getStorageDomainMap(storage: ISqlStorage): ReadonlyMap<string, object> {
  return new Map<string, object>([
    ["table", storage.table],
    ["stats", storage.stats],
    ["revision", storage.revision],
    ["chat", storage.chat],
    ["chat.position", storage.chat.position],
    ["chat.folder", storage.chat.folder],
    ["message", storage.message],
    ["branch", storage.branch],
    ["plugin", storage.plugin],
    ["plugin.script", storage.plugin.script],
    ["character", storage.character],
    ["group", storage.group],
    ["authorNote", storage.authorNote],
    ["authorNote.scriptWrite", storage.authorNote.scriptWrite],
    ["persona", storage.persona],
    ["persona.active", storage.persona.active],
    ["preset", storage.preset],
    ["preset.active", storage.preset.active],
    ["lorebook", storage.lorebook],
    ["module", storage.module],
    ["prompt", storage.prompt],
    ["script", storage.script],
    ["pluginCustomStorage", storage.pluginCustomStorage],
    ["setting", storage.setting],
    ["coldStorage", storage.coldStorage],
    ["restore", storage.restore],
    ["assetCatalog", storage.assetCatalog],
  ]);
}

/**
 * Validates and invokes a method on an RPC storage target while blocking prototype-pollution keys.
 * 프로토타입 오염 키를 차단하면서 RPC 저장소 대상의 메서드를 검증하고 호출함.
 */
function invokeTypedMethod(
  target: object,
  method: string,
  label: string,
  args: RpcArgument[],
): unknown {
  if (BLOCKED_RPC_KEYS.has(method)) {
    throw new Error(`Unknown storage method: ${label}`);
  }
  const methodSchema = z.object({
    [method]: z.function(),
  });
  const parsed = methodSchema.safeParse(target);
  if (!parsed.success) {
    throw new Error(`Unknown storage method: ${label}`);
  }
  return Reflect.apply(parsed.data[method], target, args);
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function errorResponse(message: string, status = 400): Response {
  return jsonResponse({ error: message }, status);
}

async function readJsonObject(request: Request): Promise<JsonObject> {
  const text = await request.text();
  if (!text) return {};
  return parseJsonObject(JSON.parse(text)) ?? {};
}

function toDriverConfig(raw: JsonValue | undefined): DriverConfig {
  const config: DriverConfig = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return config;
  for (const [key, value] of Object.entries(raw)) {
    if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ) {
      config[key] = value;
    }
  }
  return config;
}

function readRevision(storage: ISqlStorage): number | null {
  try {
    return storage.getRevision();
  } catch {
    return null;
  }
}

function handleStorageRpc(
  storage: ISqlStorage,
  domain: string,
  method: string,
  args: RpcArgument[],
): unknown {
  if (domain === "root") {
    return invokeTypedMethod(storage, method, method, args);
  }
  const target = getStorageDomainMap(storage).get(domain);
  if (!target) {
    throw new Error(`Unknown storage domain: ${domain}`);
  }
  return invokeTypedMethod(target, method, `${domain}.${method}`, args);
}

function isUndefinedSentinel(value: unknown): boolean {
  return undefinedSentinelSchema.safeParse(value).success;
}

function decodeRpcArgs(rawArgs: unknown): RpcArgument[] {
  if (!Array.isArray(rawArgs)) return [];
  return rawArgs.flatMap((arg) => {
    if (isUndefinedSentinel(arg)) return [undefined];
    const parsed = parseJsonValue(arg);
    return [parsed === null && arg !== null ? undefined : parsed];
  });
}

const revisionConflictErrorSchema = z.object({
  currentRevision: z.number().refine(Number.isSafeInteger).optional(),
  revision: z.number().refine(Number.isSafeInteger).optional(),
});

/**
 * Extracts a safe integer storage revision from a conflict error.
 * 충돌 오류에서 안전한 정수형 저장소 리비전을 추출함.
 *
 * @param error - Thrown error value. 발생한 오류 값.
 * @returns Current storage revision when present, otherwise `undefined`. 현재 저장소 리비전, 없으면 `undefined`.
 */
function readErrorCurrentRevision(error: unknown): number | undefined {
  const parsed = revisionConflictErrorSchema.safeParse(error);
  if (!parsed.success) return undefined;
  return parsed.data.currentRevision ?? parsed.data.revision;
}

function classifyRpcError(error: unknown): RpcErrorDescriptor {
  const message = error instanceof Error ? error.message : String(error);
  const name = error instanceof Error ? error.name : "Error";
  let status = 500;
  let currentRevision: number | undefined;
  if (
    name === "PostgresRevisionConflictError" ||
    name === "StorageRevisionConflictError"
  ) {
    status = 409;
    currentRevision = readErrorCurrentRevision(error);
  } else if (
    name === "PostgresPayloadError" ||
    name === "StoragePayloadError"
  ) {
    status = 400;
  }
  return currentRevision !== undefined
    ? { status, error: message, code: name, currentRevision }
    : { status, error: message, code: name };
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

function encodeRpcResult(result: unknown): StorageRpcDispatchResult {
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
  try {
    const decodedArgs = decodeRpcArgs(call.args);
    const result = await Promise.resolve(
      handleStorageRpc(storage, domain, method, decodedArgs),
    );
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
  const body = await readJsonObject(request);
  const parsedBody = driverActionBodySchema.safeParse(body);
  const rawConfig = parsedBody.success ? parsedBody.data.config : undefined;
  const config = toDriverConfig(
    rawConfig === undefined ? undefined : parseJsonValue(rawConfig) ?? undefined,
  );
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
  const body = await readJsonObject(request);
  return normalizeBatchCall(body);
}

function readJsonArray(value: unknown): JsonValue[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => parseJsonValue(item) ?? null);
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
      {
        error: outcome.error,
        code: outcome.code,
        ...(outcome.currentRevision !== undefined
          ? { currentRevision: outcome.currentRevision }
          : {}),
      },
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

function normalizeBatchCall(value: unknown): StorageRpcCallInput {
  const parsed = rawRpcCallSchema.safeParse(value);
  if (!parsed.success) {
    return { domain: undefined, method: undefined, args: [] };
  }
  return {
    domain: parsed.data.domain,
    method: parsed.data.method,
    args: readJsonArray(parsed.data.args),
  };
}

function batchResult(
  outcome: StorageRpcDispatchResult,
):
  | ({ ok: true } & Extract<StorageRpcDispatchResult, { ok: true }>["body"])
  | {
      ok: false;
      error: string;
      code: string;
      status: number;
      currentRevision?: number;
    } {
  if (outcome.ok) return { ok: true, ...outcome.body };
  return {
    ok: false,
    error: outcome.error,
    code: outcome.code,
    status: outcome.status,
    ...(outcome.currentRevision !== undefined
      ? { currentRevision: outcome.currentRevision }
      : {}),
  };
}

async function handleRpcBatch(
  ctx: BackendApiContext,
  storage: ISqlStorage,
  request: Request,
): Promise<Response> {
  const body = await readJsonObject(request);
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
          {
            error: classified.error,
            code: classified.code,
            ...(classified.currentRevision !== undefined
              ? { currentRevision: classified.currentRevision }
              : {}),
          },
          classified.status,
        );
      }
    },
  };
}
