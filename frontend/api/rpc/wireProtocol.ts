import { z } from "zod";
import type { JsonObject, JsonValue } from "../../../shared/protocol/json.ts";
import protocolSettings from "../../../shared/protocol/settings.ts";
import type { StorageRpcWireArg } from "../storageRpcWebSocket.ts";
import { asEntries } from "./wireFields.ts";
import { parseJsonObject, parseJsonValue } from "../../../shared/protocol/jsonValue.ts";

/** Relative HTTP path for a single storage RPC call. */
export const RPC_SINGLE_PATH = "/api/v1/storage/rpc";
/** Relative HTTP path for a batched storage RPC call. */
export const RPC_BATCH_PATH = "/api/v1/storage/rpc/batch";

/** Setting keys whose deferred payloads are never kept in the key cache. */
export const HEAVY_SETTING_KEYS: ReadonlySet<string> = new Set<string>(
  protocolSettings.DEFERRED_SETTING_KEYS.filter(
    (key) => key !== "customTokenizer",
  ),
);

/** Maximum number of lightweight setting keys kept in the key cache. */
export const SETTING_KEY_CACHE_MAX = 256;
/** Maximum number of keys requested per chunked `setting.getMany` RPC. */
export const SETTING_BATCH_CHUNK_SIZE = 256;

/** RPC method names treated as safe, cacheable reads. */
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

/** Domains whose reads are kept in the short-lived coalescing cache. */
export const COALESCE_DOMAINS: ReadonlySet<string> = new Set([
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

/** Coalescing TTL for ordinary domain reads. */
export const COALESCE_TTL_MS = 60_000;
/** Coalescing TTL for message reads. */
export const MESSAGE_COALESCE_TTL_MS = 5_000;
/** Maximum number of coalesced ordinary domain entries. */
export const COALESCE_MAX_ENTRIES = 64;
/** Maximum number of coalesced message entries. */
export const MESSAGE_COALESCE_MAX_ENTRIES = 4;
/** Maximum number of per-record field cache entries. */
export const RECORD_FIELD_CACHE_MAX = 16;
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

/** Record-patch mutation scope with its record id and patch fields. */
export interface MutationRecordScope {
  kind: "record";
  root: string;
  id: string;
  patch: JsonObject;
}

/** Cache scope to apply before a mutation RPC is sent. */
export type MutationScope =
  | { kind: "all" }
  | { kind: "domain"; root: string }
  | { kind: "setting"; key: string }
  | MutationRecordScope;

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
 * explicit `{ mode: "full" }` form so they share one coalescing cache key.
 * 인수가 생략되었거나 비어 있는 `message.list` 호출을 명시적인
 * `{ mode: "full" }` 형태로 정규화해 동일한 병합 캐시 키를 공유하게 한다.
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

/**
 * Checks whether a `message.list` options argument is absent or an empty
 * object.
 * `message.list` 옵션 인수가 없거나 빈 객체인지 확인한다.
 *
 * @param value - Options argument. 옵션 인수.
 * @returns True when the options carry no explicit mode. 옵션에 명시적 모드가 없으면 true.
 */
function isEmptyMessageOptions(value: StorageRpcWireArg): boolean {
  if (value === undefined) return true;
  if (typeof value !== "object" || value === null) return false;
  return Object.keys(value).length === 0;
}

/**
 * Classifies the cache invalidation scope required before sending a mutation
 * RPC: whole-cache reset for root commits, single-key eviction for setting
 * writes, field-level eviction for record patches, and domain eviction
 * otherwise.
 * 변이 RPC 전송 전에 필요한 캐시 무효화 범주를 분류한다: 루트 커밋은 전체
 * 캐시 초기화, 설정 쓰기는 단일 키 제거, 레코드 패치는 필드 단위 제거,
 * 그 외에는 도메인 단위 제거다.
 *
 * @param domain - Target storage domain. 대상 저장소 도메인.
 * @param method - Target method name. 대상 메서드 이름.
 * @param args - Raw wire arguments. 원시 와이어 인수.
 * @returns Invalidation scope to apply. 적용할 무효화 범위.
 */
export function classifyMutation(
  domain: string,
  method: string,
  args: readonly StorageRpcWireArg[],
): MutationScope {
  if (domain === "root" && (method === "commit" || method === "replace")) {
    return { kind: "all" };
  }
  if (
    domain === "setting" &&
    (method === "set" || method === "delete") &&
    typeof args[0] === "string"
  ) {
    return { kind: "setting", key: args[0] };
  }
  const root = domain.split(".")[0];
  const patch = readRecordPatch(domain, method, args);
  if (patch) return { kind: "record", root, id: patch.id, patch: patch.patch };
  return { kind: "domain", root };
}

/**
 * Detects a record patch mutation (`character`/`group`/`chat` `update` with a
 * string id and an object patch) and extracts its id and patch fields.
 * 레코드 패치 변이(문자열 id와 객체 패치를 가진 `character`/`group`/`chat` `update`)를
 * 감지해 id와 패치 필드를 추출한다.
 *
 * @param domain - Target storage domain. 대상 저장소 도메인.
 * @param method - Target method name. 대상 메서드 이름.
 * @param args - Raw wire arguments. 원시 와이어 인수.
 * @returns Patch descriptor, or null when the call is not a record patch. 패치 서술자, 레코드 패치가 아니면 null.
 */
const RECORD_PATCH_DOMAINS: ReadonlySet<string> = new Set([
  "character",
  "group",
  "chat",
  "preset",
]);

function readRecordPatch(
  domain: string,
  method: string,
  args: readonly StorageRpcWireArg[],
): { id: string; patch: JsonObject } | null {
  if (!RECORD_PATCH_DOMAINS.has(domain) || method !== "update") return null;
  const id = args[0];
  const rawPatch = args[1];
  if (typeof id !== "string") return null;
  if (typeof rawPatch !== "object" || rawPatch === null) return null;
  const patch = parseJsonObject(rawPatch);
  if (!patch || Object.keys(patch).length !== Object.keys(rawPatch).length) {
    return null;
  }
  return { id, patch };
}
