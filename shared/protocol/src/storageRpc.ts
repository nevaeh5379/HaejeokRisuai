import { z } from "zod";
import type { ISqlStorage } from "../../storage/src/sqlStorageContracts.ts";

/**
 * Maps each RPC-accessible domain name to its `ISqlStorage` target accessor.
 * RPC로 접근 가능한 도메인 이름을 `ISqlStorage` 대상 접근자에 매핑함.
 */
export const STORAGE_RPC_DOMAIN_ACCESSORS = {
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
} as const;

/** Valid storage RPC domain name. 유효한 저장소 RPC 도메인 이름. */
export type StorageRpcDomain = keyof typeof STORAGE_RPC_DOMAIN_ACCESSORS;

/**
 * Typed domain target instance exposed over storage RPC for domain `D`.
 * 도메인 `D`에 대해 저장소 RPC로 노출되는 타입 지정 도메인 대상 인스턴스.
 */
export type StorageRpcDomainTarget<
  D extends StorageRpcDomain = StorageRpcDomain,
> = ReturnType<(typeof STORAGE_RPC_DOMAIN_ACCESSORS)[D]>;

/** Valid RPC method name on domain `D`. 도메인 `D`의 유효한 RPC 메서드 이름. */
export type StorageRpcMethod<D extends StorageRpcDomain> = {
  [K in keyof StorageRpcDomainTarget<D>]: StorageRpcDomainTarget<D>[K] extends (
    ...args: never[]
  ) => unknown
    ? K
    : never;
}[keyof StorageRpcDomainTarget<D>] &
  string;

/**
 * Exact argument tuple accepted by `domain.method` on `ISqlStorage`.
 * `ISqlStorage`의 `domain.method`가 허용하는 정확한 인수 튜플.
 */
export type StorageRpcMethodArgs<
  D extends StorageRpcDomain,
  M extends StorageRpcMethod<D>,
> = StorageRpcDomainTarget<D>[M] extends (...args: infer Args) => unknown
  ? Args
  : never;

/**
 * Trailing `args` parameter tuple for an RPC call helper, optional when the
 * target method accepts zero arguments.
 * 대상 메서드가 인자 없이 호출 가능할 때 선택적이 되는 RPC 호출 헬퍼의 `args` 튜플.
 */
export type StorageRpcCallArgs<
  D extends StorageRpcDomain,
  M extends StorageRpcMethod<D>,
> = [] extends StorageRpcMethodArgs<D, M>
  ? [args?: StorageRpcMethodArgs<D, M>]
  : [args: StorageRpcMethodArgs<D, M>];

const STORAGE_RPC_DOMAIN_LOOKUP = new Map<
  string,
  (storage: ISqlStorage) => StorageRpcDomainTarget
>(Object.entries(STORAGE_RPC_DOMAIN_ACCESSORS));

/**
 * Selects the typed `ISqlStorage` target for an incoming RPC domain name,
 * returning `null` when the domain is not in the allowlist.
 * 수신된 RPC 도메인 이름에 해당하는 타입 지정 `ISqlStorage` 대상을 선택하며,
 * 허용 목록에 없으면 `null`을 반환함.
 *
 * @param storage - Active SQL storage instance. 활성 SQL 저장소 인스턴스.
 * @param domain - Incoming wire domain name. 수신된 와이어 도메인 이름.
 * @returns The matching domain target, or `null`. 일치하는 도메인 대상 또는 `null`.
 */
export function selectStorageRpcDomain(
  storage: ISqlStorage,
  domain: string,
): StorageRpcDomainTarget | null {
  const accessor = STORAGE_RPC_DOMAIN_LOOKUP.get(domain);
  return accessor ? accessor(storage) : null;
}

/**
 * Wire sentinel used to represent an explicit `undefined` argument across JSON.
 * JSON을 거쳐 명시적 `undefined` 인수를 표현하는 와이어 센티넬.
 */
export const undefinedArgSentinelSchema = z.strictObject({
  __type: z.literal("undefined"),
});

/** Decoded `undefined` argument sentinel type. */
export type UndefinedArgSentinel = z.infer<typeof undefinedArgSentinelSchema>;

/**
 * Base wire payload shape shared by single and batched storage RPC responses.
 * 단일 및 배치 저장소 RPC 응답이 공유하는 기본 와이어 페이로드 형식.
 */
export const storageRpcPayloadSchema = z.strictObject({
  result: z.unknown().optional(),
  __type: z.literal("undefined").optional(),
  error: z.string().optional(),
  code: z.string().optional(),
});

/**
 * One item inside a batched storage RPC response.
 * 배치 저장소 RPC 응답 내부의 단일 항목.
 */
export const storageRpcItemSchema = storageRpcPayloadSchema.extend({
  ok: z.boolean().optional(),
  status: z.number().optional(),
});
