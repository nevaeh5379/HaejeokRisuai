import { z } from "zod";
import protocolSettings from "../../../shared/protocol/settings.ts";
import type { StorageRpcWireArg } from "../storageRpcWebSocket.ts";

/** Relative HTTP path for a single storage RPC call. */
export const RPC_SINGLE_PATH = "/api/v1/storage/rpc";
/** Relative HTTP path for a batched storage RPC call. */
export const RPC_BATCH_PATH = "/api/v1/storage/rpc/batch";

/** Setting keys whose deferred payloads are never kept in `DBCache`. */
export const HEAVY_SETTING_KEYS: ReadonlySet<string> = new Set<string>(
  protocolSettings.DEFERRED_SETTING_KEYS.filter(
    (key) => key !== "customTokenizer",
  ),
);

/** Maximum number of keys requested per chunked `setting.getMany` call. */
export const SETTING_BATCH_CHUNK_SIZE = 256;

/** RPC method names treated as safe read operations for in-flight dedup and WS fallback. */
export const READ_RPC_METHODS: ReadonlySet<string> = new Set([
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

/** Milliseconds concurrent HTTP reads wait before being flushed as one batch. */
export const RPC_BATCH_WINDOW_MS = 8;
/** Maximum number of calls packed into one HTTP batch request. */
export const RPC_BATCH_MAX_SIZE = 32;
/** Root methods that must never be combined into an HTTP batch request. */
export const UNBATCHED_ROOT_METHODS: ReadonlySet<string> = new Set([
  "init",
  "close",
  "commit",
  "replace",
]);

/** Wire payload shape of a single storage RPC response. */
export interface RpcWirePayload {
  result?: unknown;
  __type?: string;
  error?: string;
  code?: string;
  status?: number;
  currentRevision?: number;
}

/**
 * Error thrown by HTTP or WebSocket storage RPC transports, preserving
 * structured server metadata such as `currentRevision` for conflict retries.
 * HTTP 또는 WebSocket 저장소 RPC 전송 계층이 던지는 오류로, 충돌 재시도를
 * 위해 `currentRevision` 등 서버 메타데이터를 보존함.
 */
export class StorageRpcError extends Error {
  readonly code?: string;
  readonly status?: number;
  readonly currentRevision?: number;

  constructor(
    message: string,
    meta?: {
      code?: string;
      status?: number;
      currentRevision?: number;
    },
  ) {
    super(message);
    this.name = "StorageRpcError";
    if (meta?.code !== undefined) this.code = meta.code;
    if (meta?.status !== undefined) this.status = meta.status;
    if (meta?.currentRevision !== undefined) {
      this.currentRevision = meta.currentRevision;
    }
  }
}

/** Wire payload shape of one item inside an HTTP batch response. */
export interface BatchRpcWireItem extends RpcWirePayload {
  ok?: boolean;
  code?: string;
  status?: number;
}

/** One queued HTTP RPC call waiting to be flushed as a batch. */
export interface PendingHttpBatchItem {
  domain: string;
  method: string;
  encodedArgs: StorageRpcWireArg[];
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
}

/**
 * Encodes wire arguments, replacing `undefined` with the
 * `{ __type: "undefined" }` sentinel so optional arguments survive JSON
 * serialization.
 * 와이어 인수를 인코딩하며, 선택 인자가 JSON 직렬화 후에도 보존되도록
 * `undefined`를 `{ __type: "undefined" }` 센티넬로 대체한다.
 *
 * @param args - Raw wire arguments. 원시 와이어 인수.
 * @returns Encoded wire argument array. 인코딩된 와이어 인수 배열.
 */
export function encodeWireArgs(
  args: readonly StorageRpcWireArg[],
): StorageRpcWireArg[] {
  return args.map((arg) => (arg === undefined ? { __type: "undefined" } : arg));
}

/**
 * Decodes a wire RPC payload into its JavaScript value (`undefined` or plain result).
 * 와이어 RPC 페이로드를 JavaScript 값(`undefined` 또는 일반 결과)으로 복원한다.
 *
 * @param body - Wire response payload. 와이어 응답 페이로드.
 * @returns Decoded result value. 복원된 결과 값.
 */
export function decodeWirePayload(body: RpcWirePayload): unknown {
  if (body.__type === "undefined") return undefined;
  return body.result;
}

const wirePayloadSchema = z.object({
  result: z.unknown().optional(),
  __type: z.string().optional(),
  error: z.string().optional(),
  code: z.string().optional(),
  status: z.number().optional(),
  currentRevision: z.number().optional(),
});

const batchWireItemSchema = wirePayloadSchema.extend({
  ok: z.boolean().optional(),
  code: z.string().optional(),
  status: z.number().optional(),
});

const batchResultsEnvelopeSchema = z.object({
  results: z.array(batchWireItemSchema),
});

const bodyErrorSchema = z.object({
  error: z.string().optional(),
});

/**
 * Reads a single-RPC wire payload from a parsed JSON body, tolerating
 * non-object bodies by returning an empty payload.
 * 파싱된 JSON 본문에서 단일 RPC 와이어 페이로드를 읽으며, 객체가 아닌
 * 본문에 대해서는 빈 페이로드를 반환한다.
 *
 * @param value - Parsed JSON body. 파싱된 JSON 본문.
 * @returns Wire payload. 와이어 페이로드.
 */
export function toWirePayload(value: unknown): RpcWirePayload {
  const parsed = wirePayloadSchema.safeParse(value);
  if (!parsed.success) return {};
  return parsed.data;
}

/**
 * Reads and validates the `results` array of a batch response body as decoded
 * batch wire items.
 * 배치 응답 본문의 `results` 배열을 배치 와이어 항목 목록으로 검증해 읽는다.
 *
 * @param value - Parsed JSON body. 파싱된 JSON 본문.
 * @returns Validated batch wire items, or null when absent or invalid. 검증된 배치 와이어 항목 배열, 없거나 잘못된 경우 null.
 */
export function readBatchResults(value: unknown): BatchRpcWireItem[] | null {
  const parsedBody = batchResultsEnvelopeSchema.safeParse(value);
  if (!parsedBody.success) return null;
  return parsedBody.data.results;
}

/**
 * Reads the `error` field of a response body as a string.
 * 응답 본문의 `error` 필드를 문자열로 읽는다.
 *
 * @param value - Parsed JSON body. 파싱된 JSON 본문.
 * @returns Error detail, or undefined. 오류 상세 또는 undefined.
 */
export function readBodyError(value: unknown): string | undefined {
  const parsed = bodyErrorSchema.safeParse(value);
  if (!parsed.success) return undefined;
  return parsed.data.error;
}

/**
 * Normalizes `message.list` calls with omitted or empty options to the
 * explicit `{ mode: "full" }` form so concurrent requests share one in-flight key.
 * 인수가 생략되었거나 비어 있는 `message.list` 호출을 명시적인
 * `{ mode: "full" }` 형태로 정규화해 동시 요청이 동일한 진행 중 키를 공유하게 한다.
 *
 * @param domain - Target storage domain. 대상 저장소 도메인.
 * @param method - Target method name. 대상 메서드 이름.
 * @param args - Raw wire arguments. 원시 와이어 인수.
 * @returns Normalized arguments. 정규화된 인수.
 */
export function normalizeReadArgs(
  domain: string,
  method: string,
  args: readonly StorageRpcWireArg[],
): StorageRpcWireArg[] {
  const needsFullMode =
    domain === "message" &&
    method === "list" &&
    (args.length === 1 || isEmptyMessageOptions(args[1]));
  return needsFullMode ? [args[0], { mode: "full" }] : [...args];
}

function isEmptyMessageOptions(value: StorageRpcWireArg): boolean {
  if (value === undefined) return true;
  if (typeof value !== "object" || value === null) return false;
  return Object.keys(value).length === 0;
}
