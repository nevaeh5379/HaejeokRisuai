import { z } from "zod";
import type { JsonValue } from "../../../shared/protocol/json.ts";
import protocolSettings from "../../../shared/protocol/settings.ts";
import type { StorageRpcWireArg } from "../storageRpcWebSocket.ts";
import { asEntries } from "./wireFields.ts";
import { parseJsonValue } from "../../../shared/protocol/jsonValue.ts";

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
  entries?: [unknown, unknown][];
  error?: string;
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
 * Decodes a wire RPC payload into its JavaScript value (`undefined`, `Map`,
 * or the plain result).
 * 와이어 RPC 페이로드를 JavaScript 값(`undefined`, `Map`, 일반 결과)으로 복원한다.
 *
 * @param body - Wire response payload. 와이어 응답 페이로드.
 * @returns Decoded result value. 복원된 결과 값.
 */
export function decodeWirePayload(body: RpcWirePayload): unknown {
  if (body.__type === "undefined") return undefined;
  if (body.__type === "Map" && body.entries !== undefined) {
    return new Map(body.entries);
  }
  return body.result;
}

const wirePayloadSchema = z.object({
  result: z.unknown().optional(),
  __type: z.string().optional().catch(undefined),
  entries: z.unknown().optional(),
  error: z.string().optional().catch(undefined),
});

const batchWireItemSchema = wirePayloadSchema.extend({
  ok: z.boolean().optional().catch(undefined),
  code: z.string().optional().catch(undefined),
  status: z.number().optional().catch(undefined),
});

const batchResultsEnvelopeSchema = z.object({
  results: z.unknown().optional(),
});

const bodyErrorSchema = z.object({
  error: z.string().optional().catch(undefined),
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
  return {
    result: parsed.data.result,
    __type: parsed.data.__type,
    entries: asEntries(parsed.data.entries),
    error: parsed.data.error,
  };
}

/**
 * Reads one item of an HTTP batch response into a wire item, tolerating
 * non-object items by returning an empty item.
 * HTTP 배치 응답의 항목 하나를 와이어 항목으로 읽으며, 객체가 아닌 항목에
 * 대해서는 빈 항목을 반환한다.
 *
 * @param value - Parsed batch item. 파싱된 배치 항목.
 * @returns Batch wire item. 배치 와이어 항목.
 */
export function readWireItem(value: unknown): BatchRpcWireItem {
  const parsed = batchWireItemSchema.safeParse(value);
  if (!parsed.success) return {};
  return {
    ok: parsed.data.ok,
    code: parsed.data.code,
    status: parsed.data.status,
    error: parsed.data.error,
    __type: parsed.data.__type,
    result: parsed.data.result,
    entries: asEntries(parsed.data.entries),
  };
}

/**
 * Reads the `results` array of a batch response body, validating every
 * element as JSON.
 * 배치 응답 본문의 `results` 배열을 읽으며 모든 요소를 JSON으로 검증한다.
 *
 * @param value - Parsed JSON body. 파싱된 JSON 본문.
 * @returns Parsed results array, or null when absent or invalid. 파싱된 결과 배열, 없거나 잘못된 경우 null.
 */
export function readBatchResults(
  value: unknown,
): Array<JsonValue | undefined> | null {
  const parsedBody = batchResultsEnvelopeSchema.safeParse(value);
  if (!parsedBody.success) return null;
  const parsed = parseJsonValue(parsedBody.data.results);
  if (!Array.isArray(parsed)) return null;
  return parsed;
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
