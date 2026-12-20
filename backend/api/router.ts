import type { JsonObject, JsonValue } from "../../shared/protocol/json.ts";
import {
  parseJsonObject,
  parseJsonValue,
} from "../../shared/protocol/jsonValue.ts";
import { objectProperty } from "../../shared/protocol/objectProperty.ts";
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
        | { readonly __type: "Map"; readonly entries: [unknown, unknown][] }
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
}

const MAX_RPC_BATCH_SIZE = 256;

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

function invokeStorageMethod(
  target: object,
  method: string,
  args: RpcArgument[],
): unknown {
  const fn = objectProperty(target, method);
  if (typeof fn !== "function") {
    throw new Error(`Unknown storage method: ${method}`);
  }
  return Reflect.apply(fn, target, args);
}

function resolveStorageDomain(storage: ISqlStorage, domain: string): object {
  let target: object = storage;
  for (const part of domain.split(".")) {
    if (!(part in target)) {
      throw new Error(`Unknown storage domain: ${domain}`);
    }
    const next = objectProperty(target, part);
    if (!next || typeof next !== "object") {
      throw new Error(`Unknown storage domain: ${domain}`);
    }
    target = next;
  }
  return target;
}

function handleStorageRpc(
  storage: ISqlStorage,
  domain: string,
  method: string,
  args: RpcArgument[],
): unknown {
  if (domain === "root") {
    return invokeStorageMethod(storage, method, args);
  }
  const target = resolveStorageDomain(storage, domain);
  const fn = objectProperty(target, method);
  if (typeof fn !== "function") {
    throw new Error(`Unknown storage method: ${domain}.${method}`);
  }
  return Reflect.apply(fn, target, args);
}

function isUndefinedSentinel(value: unknown): boolean {
  const parsed = parseJsonObject(value);
  return parsed ? objectProperty(parsed, "__type") === "undefined" : false;
}

function decodeRpcArgs(rawArgs: unknown): RpcArgument[] {
  if (!Array.isArray(rawArgs)) return [];
  return rawArgs.flatMap((arg) => {
    if (isUndefinedSentinel(arg)) return [undefined];
    const parsed = parseJsonValue(arg);
    return [parsed === null && arg !== null ? undefined : parsed];
  });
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

function encodeRpcResult(result: unknown): StorageRpcDispatchResult {
  if (result === undefined) {
    return { ok: true, body: { __type: "undefined" } };
  }
  if (result instanceof Map) {
    return {
      ok: true,
      body: {
        __type: "Map",
        entries: Array.from(result.entries()),
      },
    };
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
  const rawConfig = objectProperty(body, "config");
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
  return {
    domain: readOptionalString(objectProperty(body, "domain")),
    method: readOptionalString(objectProperty(body, "method")),
    args: readJsonArray(objectProperty(body, "args")),
  };
}

function readOptionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function readJsonArray(value: unknown): JsonValue[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const parsed = parseJsonValue(item);
    return parsed === null ? [] : [parsed];
  });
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

function normalizeBatchCall(value: unknown): StorageRpcCallInput {
  const call = parseJsonObject(value);
  return {
    domain: call ? readOptionalString(objectProperty(call, "domain")) : undefined,
    method: call ? readOptionalString(objectProperty(call, "method")) : undefined,
    args: readJsonArray(call ? objectProperty(call, "args") : undefined),
  };
}

function batchResult(
  outcome: StorageRpcDispatchResult,
):
  | { ok: true; body: Extract<StorageRpcDispatchResult, { ok: true }>["body"] }
  | { ok: false; error: string; code: string; status: number } {
  if (outcome.ok) return { ok: true, body: outcome.body };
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
  const body = await readJsonObject(request);
  const rawCalls = objectProperty(body, "calls");
  if (!Array.isArray(rawCalls)) {
    return errorResponse("calls array is required", 400);
  }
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
