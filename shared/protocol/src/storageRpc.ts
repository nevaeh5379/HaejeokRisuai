import { z } from "zod";
import type { ISqlStorage } from "../../storage/src/sqlStorageContracts.ts";

/**
 * Explicit map of every RPC-accessible domain on `ISqlStorage`.
 * `ISqlStorage`에서 RPC로 접근 가능한 모든 도메인의 명시적 매핑.
 */
export interface StorageRpcDomainMap {
  root: ISqlStorage;
  table: ISqlStorage["table"];
  stats: ISqlStorage["stats"];
  revision: ISqlStorage["revision"];
  chat: ISqlStorage["chat"];
  "chat.position": ISqlStorage["chat"]["position"];
  "chat.folder": ISqlStorage["chat"]["folder"];
  message: ISqlStorage["message"];
  branch: ISqlStorage["branch"];
  plugin: ISqlStorage["plugin"];
  "plugin.script": ISqlStorage["plugin"]["script"];
  character: ISqlStorage["character"];
  "character.position": ISqlStorage["character"]["position"];
  group: ISqlStorage["group"];
  authorNote: ISqlStorage["authorNote"];
  "authorNote.scriptWrite": ISqlStorage["authorNote"]["scriptWrite"];
  persona: ISqlStorage["persona"];
  "persona.active": ISqlStorage["persona"]["active"];
  preset: ISqlStorage["preset"];
  "preset.active": ISqlStorage["preset"]["active"];
  lorebook: ISqlStorage["lorebook"];
  module: ISqlStorage["module"];
  prompt: ISqlStorage["prompt"];
  script: ISqlStorage["script"];
  pluginCustomStorage: ISqlStorage["pluginCustomStorage"];
  setting: ISqlStorage["setting"];
  coldStorage: ISqlStorage["coldStorage"];
  restore: ISqlStorage["restore"];
  assetCatalog: ISqlStorage["assetCatalog"];
}

/** Valid storage RPC domain name. 유효한 저장소 RPC 도메인 이름. */
export type StorageRpcDomain = keyof StorageRpcDomainMap;

/**
 * Union of every domain target instance exposed over storage RPC.
 * 저장소 RPC로 노출되는 모든 도메인 대상 인스턴스의 유니언.
 */
export type StorageRpcDomainTarget = StorageRpcDomainMap[StorageRpcDomain];

/**
 * Zod schema validating an incoming wire RPC domain name.
 * 수신된 와이어 RPC 도메인 이름을 검증하는 Zod 스키마.
 */
export const storageRpcDomainSchema = z.enum([
  "root",
  "table",
  "stats",
  "revision",
  "chat",
  "chat.position",
  "chat.folder",
  "message",
  "branch",
  "plugin",
  "plugin.script",
  "character",
  "character.position",
  "group",
  "authorNote",
  "authorNote.scriptWrite",
  "persona",
  "persona.active",
  "preset",
  "preset.active",
  "lorebook",
  "module",
  "prompt",
  "script",
  "pluginCustomStorage",
  "setting",
  "coldStorage",
  "restore",
  "assetCatalog",
] as const satisfies readonly StorageRpcDomain[]);

/** Valid RPC method name on domain `D`. 도메인 `D`의 유효한 RPC 메서드 이름. */
export type StorageRpcMethod<D extends StorageRpcDomain> = {
  [K in keyof StorageRpcDomainMap[D]]: StorageRpcDomainMap[D][K] extends (
    ...args: never[]
  ) => unknown
    ? K
    : never;
}[keyof StorageRpcDomainMap[D]] &
  string;

/**
 * Exact argument tuple accepted by `domain.method` on `ISqlStorage`.
 * `ISqlStorage`의 `domain.method`가 허용하는 정확한 인수 튜플.
 */
export type StorageRpcMethodArgs<
  D extends StorageRpcDomain,
  M extends StorageRpcMethod<D>,
> = StorageRpcDomainMap[D][M] extends (...args: infer Args) => unknown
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
 * Opaque transport result before the domain-specific Zod schema parses it.
 * 도메인별 Zod 스키마가 파싱하기 전의 불투명 전송 결과.
 */
export type StorageRpcResult = unknown;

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
