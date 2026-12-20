//TODO Files requiring code review
import type { JsonObject, JsonValue } from "../../shared/protocol/json.ts";
import type {
  DriverConfig,
  DriverPlatform,
  StorageDriverRegistry,
} from "../../shared/storage/src/driverSpi.ts";
import type { ISqlStorage } from "../../shared/storage/src/sqlStorage.ts";

/**
 * A decoded RPC argument: a JSON wire value, or `undefined` for the
 * `{ __type: "undefined" }` sentinel that `decodeRpcArgs` restores.
 * 디코딩된 RPC 인자: JSON 와이어 값, 또는 `decodeRpcArgs`가 복구하는
 * `{ __type: "undefined" }` 센티넬에 대한 `undefined`.
 */
export type RpcArgument = JsonValue | undefined;

/**
 * Reflective view of a dynamic object surface, used only to look up RPC
 * methods and domain segments by name on the storage instance.
 * 리플렉션용 동적 객체 표면 뷰로, 저장소 인스턴스에서 RPC 메서드와 도메인
 * 세그먼트를 이름으로 조회할 때만 사용합니다.
 */
type RpcMethodHolder = { [key: string]: JsonValue | undefined };

/**
 * One storage call that went through the RPC surface.
 *
 * The router forwards this after a successful call, so a runtime can observe
 * writes without being written into the storage contract.
 * RPC 표면을 지난 저장소 호출 하나입니다. 라우터는 호출이 성공한 뒤 이를 전달하므로,
 * 런타임이 저장소 계약을 건드리지 않고도 쓰기를 관찰할 수 있습니다.
 */
export interface StorageRpcInvocation {
  /** Domain path of the call, e.g. `character` or `authorNote.scriptWrite`. */
  readonly domain: string;
  /** Method name within the domain. 도메인 안의 메서드 이름입니다. */
  readonly method: string;
  /** Arguments the caller supplied. 호출자가 넘긴 인자입니다. */
  readonly args: readonly RpcArgument[];
  /** Value the storage returned. 저장소가 반환한 값입니다. */
  readonly result: unknown;
  /** Revision read after the call, when the storage could report one. 호출 후 읽은 리비전이며, 저장소가 보고할 수 있을 때만 값이 있습니다. */
  readonly revision: number | null;
  /** Client that issued the request, taken from the request headers. 요청 헤더에서 읽은 호출 클라이언트입니다. */
  readonly sourceClientId: string | null;
}

/** Context provided to the platform-agnostic backend API router. */
export interface BackendApiContext {
  readonly platform: DriverPlatform;
  readonly drivers: StorageDriverRegistry;
  getStorage: () => ISqlStorage | null;
  setStorage: (storage: ISqlStorage) => Promise<void> | void;
  /**
   * Called once per successful RPC call, reads included.
   *
   * The router stays free of mutation knowledge: deciding which calls are
   * writes, and what they affect, is the runtime's business.
   * RPC 호출이 성공할 때마다 한 번 호출되며 읽기도 포함합니다. 라우터는 뮤테이션
   * 지식을 갖지 않습니다. 어느 호출이 쓰기이고 무엇에 영향을 주는지는 런타임의
   * 몫입니다.
   */
  onStorageRpc?: (invocation: StorageRpcInvocation) => void;
}

/**
 * Serialized outcome of a single storage RPC invocation, shared across HTTP
 * single-call, HTTP batch, and WebSocket transports.
 * 단일 저장소 RPC 호출의 직렬화 결과로, HTTP 단건·HTTP 배치·WebSocket 전송
 * 계층이 공통으로 사용합니다.
 */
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

/** Input payload for a single storage RPC call. 단일 저장소 RPC 호출의 입력 페이로드입니다. */
export interface StorageRpcCallInput {
  readonly domain?: string;
  readonly method?: string;
  readonly args?: JsonValue[];
  readonly sourceClientId?: string | null;
}

/** Platform-agnostic Web Standard HTTP request handler. */
export interface BackendApiRouter {
  fetch(request: Request): Promise<Response>;
  /**
   * Executes one storage RPC call directly against the active storage without
   * wrapping it in an HTTP `Request`/`Response` pair.
   * HTTP `Request`/`Response` 쌍으로 감싸지 않고 활성 저장소에 단일 저장소
   * RPC 호출을 직접 실행합니다.
   */
  dispatchRpc(call: StorageRpcCallInput): Promise<StorageRpcDispatchResult>;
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

async function readJsonBody<T = JsonObject>(request: Request): Promise<T> {
  const text = await request.text();
  if (!text) return {} as T;
  return JSON.parse(text) as T;
}

/**
 * Narrows a raw JSON request value into a {@link DriverConfig}, keeping only
 * the scalar values a driver configuration field can hold.
 * 원시 JSON 요청 값을 {@link DriverConfig}로 좁히며, 드라이버 설정 필드가
 * 가질 수 있는 스칼라 값만 남깁니다.
 */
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

/**
 * Creates a platform-agnostic Web Standard (`Request -> Response`) API router
 * that serves driver management and {@link ISqlStorage} operations identically
 * across Node HTTP servers, Web Workers, Tauri, and Android.
 *
 * @param ctx - Runtime context supplying the driver registry and active storage handle.
 * @returns A {@link BackendApiRouter} exposing `fetch(request)`.
 */
export function createBackendApiRouter(
  ctx: BackendApiContext,
): BackendApiRouter {
  /** Reads the current revision without letting a failing storage break the call. */
  function readRevision(storage: ISqlStorage): number | null {
    try {
      return storage.getRevision();
    } catch {
      return null;
    }
  }

  async function handleStorageRpc(
    storage: ISqlStorage,
    domain: string,
    method: string,
    args: RpcArgument[],
  ): Promise<unknown> {
    if (domain === "root") {
      const fn = (storage as unknown as RpcMethodHolder)[method];
      if (typeof fn !== "function") {
        throw new Error(`Unknown storage method: ${method}`);
      }
      return (fn as (...a: RpcArgument[]) => JsonValue).apply(storage, args);
    }

    const parts = domain.split(".");
    let target: unknown = storage;
    for (const part of parts) {
      if (target && typeof target === "object" && part in target) {
        target = (target as RpcMethodHolder)[part];
      } else {
        throw new Error(`Unknown storage domain: ${domain}`);
      }
    }

    const fn =
      target && typeof target === "object"
        ? (target as RpcMethodHolder)[method]
        : undefined;
    if (typeof fn !== "function") {
      throw new Error(`Unknown storage method: ${domain}.${method}`);
    }
    return (fn as (...a: RpcArgument[]) => JsonValue).apply(target, args);
  }

  const MAX_RPC_BATCH_SIZE = 256;

  /**
   * Decodes JSON-encoded RPC arguments (restoring `{ __type: "undefined" }` sentinels).
   * JSON으로 인코딩된 RPC 인자를 복원합니다(`{ __type: "undefined" }` 센티넬 복구).
   *
   * @param rawArgs - Raw arguments array from a JSON payload. JSON 페이로드의 원시 인자 배열입니다.
   * @returns Decoded arguments array. 복원된 인자 배열입니다.
   */
  function decodeRpcArgs(rawArgs: unknown): RpcArgument[] {
    if (!Array.isArray(rawArgs)) return [];
    return rawArgs.map((arg) =>
      arg &&
      typeof arg === "object" &&
      !Array.isArray(arg) &&
      (arg as { __type?: unknown }).__type === "undefined"
        ? undefined
        : arg,
    );
  }

  /**
   * Maps a thrown storage error to its HTTP status code, message, and error name.
   * 저장소 오류를 HTTP 상태 코드, 메시지, 오류 이름으로 변환합니다.
   *
   * @param error - Unknown error value thrown during RPC execution. RPC 실행 중 발생한 오류 값입니다.
   * @returns Normalized error descriptor. 정규화된 오류 정보입니다.
   */
  function classifyRpcError(error: unknown): {
    status: number;
    error: string;
    code: string;
  } {
    const message = error instanceof Error ? error.message : String(error);
    const name = error instanceof Error ? error.name : "Error";
    const status =
      name === "PostgresRevisionConflictError" ||
      name === "StorageRevisionConflictError"
        ? 409
        : name === "PostgresPayloadError" || name === "StoragePayloadError"
          ? 400
          : 500;
    return { status, error: message, code: name };
  }

  /**
   * Executes a single storage RPC call against the given storage, notifies
   * `ctx.onStorageRpc`, and encodes the result for wire transport.
   * 지정한 저장소에 단일 저장소 RPC 호출을 실행하고 `ctx.onStorageRpc`에 알린 뒤
   * 전송용 결과 형식으로 인코딩합니다.
   *
   * @param storage - Active storage instance. 활성 저장소 인스턴스입니다.
   * @param call - RPC call descriptor. RPC 호출 정보입니다.
   * @returns Serialized dispatch result. 직렬화된 실행 결과입니다.
   */
  async function executeSingleRpc(
    storage: ISqlStorage,
    call: StorageRpcCallInput,
  ): Promise<StorageRpcDispatchResult> {
    if (!call.domain || !call.method) {
      return {
        ok: false,
        status: 400,
        error: "domain and method are required",
        code: "BadRequest",
      };
    }

    try {
      const decodedArgs = decodeRpcArgs(call.args);
      const result = await handleStorageRpc(
        storage,
        call.domain,
        call.method,
        decodedArgs,
      );

      if (ctx.onStorageRpc) {
        try {
          ctx.onStorageRpc({
            domain: call.domain,
            method: call.method,
            args: decodedArgs,
            result,
            revision: readRevision(storage),
            sourceClientId: call.sourceClientId ?? null,
          });
        } catch (error) {
          // Observation must never turn a committed write into an error.
          // 관찰 때문에 이미 커밋된 쓰기가 오류가 되어서는 안 됩니다.
          console.warn("[storage-rpc] observer failed:", error);
        }
      }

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
    } catch (error) {
      return { ok: false, ...classifyRpcError(error) };
    }
  }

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
      return executeSingleRpc(storage, call);
    },

    async fetch(request: Request): Promise<Response> {
      try {
        const url = new URL(request.url, "http://localhost");
        const pathname = url.pathname;
        const method = request.method.toUpperCase();

        // ── Driver Registry API ──────────────────────────────────────
        if (method === "GET" && pathname === "/api/v1/drivers") {
          return jsonResponse({
            platform: ctx.platform,
            drivers: ctx.drivers.list(ctx.platform),
          });
        }

        const driverActionMatch = pathname.match(
          /^\/api\/v1\/drivers\/([^/]+)\/(test|activate)$/,
        );
        if (method === "POST" && driverActionMatch) {
          const driverId = decodeURIComponent(driverActionMatch[1]);
          const action = driverActionMatch[2];
          const driver = ctx.drivers.get(driverId);
          if (!driver) {
            return errorResponse(`Storage driver not found: ${driverId}`, 404);
          }

          const body = await readJsonBody<{ config?: JsonValue }>(request);
          const config = toDriverConfig(body.config);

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

        // ── Storage Lifecycle & Unified Domain RPC ───────────────────
        const storage = ctx.getStorage();
        if (!storage) {
          return errorResponse("No active storage driver configured", 503);
        }

        if (method === "GET" && pathname === "/api/v1/storage/state") {
          return jsonResponse(await storage.getState());
        }

        if (method === "GET" && pathname === "/api/v1/storage/summary") {
          return jsonResponse(await storage.getStorageSyncSummary());
        }

        if (method === "POST" && pathname === "/api/v1/storage/rpc") {
          const body = await readJsonBody<{
            domain?: string;
            method?: string;
            args?: JsonValue[];
          }>(request);

          const outcome = await executeSingleRpc(storage, {
            domain: body.domain,
            method: body.method,
            args: body.args,
            sourceClientId: request.headers.get("x-risu-client-id"),
          });

          if (!outcome.ok) {
            return jsonResponse(
              { error: outcome.error, code: outcome.code },
              outcome.status,
            );
          }

          return jsonResponse(outcome.body);
        }

        if (method === "POST" && pathname === "/api/v1/storage/rpc/batch") {
          const body = await readJsonBody<{
            calls?: Array<{
              domain?: string;
              method?: string;
              args?: JsonValue[];
            }>;
          }>(request);

          if (!Array.isArray(body.calls)) {
            return errorResponse("calls array is required", 400);
          }
          if (body.calls.length > MAX_RPC_BATCH_SIZE) {
            return errorResponse(
              `Batch size ${body.calls.length} exceeds limit of ${MAX_RPC_BATCH_SIZE}`,
              400,
            );
          }

          const sourceClientId = request.headers.get("x-risu-client-id");
          const results: Array<
            | ({ ok: true } & Extract<StorageRpcDispatchResult, { ok: true }>["body"])
            | { ok: false; error: string; code: string; status: number }
          > = [];

          for (const call of body.calls) {
            const outcome = await executeSingleRpc(storage, {
              domain: call?.domain,
              method: call?.method,
              args: call?.args,
              sourceClientId,
            });
            if (outcome.ok) {
              results.push({ ok: true, ...outcome.body });
            } else {
              results.push({
                ok: false,
                error: outcome.error,
                code: outcome.code,
                status: outcome.status,
              });
            }
          }

          return jsonResponse({ results });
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
