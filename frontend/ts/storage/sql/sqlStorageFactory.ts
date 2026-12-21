import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import type { JsonValue } from "@risuai/protocol/json.ts";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";
import { beginSave } from "./saveActivity.svelte";
import {
  notifyAllStorageChanged,
  notifySettingChanged,
  notifyStorageChanged,
  onStorageChanged,
  type StorageDomain,
} from "./storageEvents.svelte";
import { isCapacitor, isTauri, isNodeServer } from "../../core/platform";
import { StorageProfileRepository } from "../runtime/storageProfile";
import { getLogger } from "@logtape/logtape";

let storageSingleton: ISqlStorage | null = null;
let storageCreationPromise: Promise<ISqlStorage> | null = null;

const logger = getLogger(["haejeok", "storage"]);

const STORAGE_DOMAINS: readonly StorageDomain[] = [
  "authorNote",
  "branch",
  "character",
  "chat",
  "lorebook",
  "message",
  "module",
  "persona",
  "plugin",
  "pluginCustomStorage",
  "preset",
  "prompt",
  "script",
  "setting",
];

const DOMAIN_MUTATION_METHODS: Record<StorageDomain, ReadonlySet<string>> = {
  authorNote: new Set(["create", "update", "delete"]),
  branch: new Set(["create", "activate"]),
  character: new Set(["create", "update"]),
  chat: new Set(["create", "update", "delete", "move"]),
  lorebook: new Set(["create", "update", "delete", "move"]),
  message: new Set(["save", "delete"]),
  module: new Set(["create", "update", "delete", "move"]),
  persona: new Set(["create", "update", "delete", "move"]),
  plugin: new Set([
    "upsert",
    "upsertMany",
    "delete",
    "deleteMany",
    "setEnabled",
    "reorder",
  ]),
  pluginCustomStorage: new Set(["set", "delete", "clear"]),
  preset: new Set(["create", "update", "delete", "move"]),
  prompt: new Set(["update"]),
  script: new Set(["create", "update", "delete", "move"]),
  setting: new Set(["set", "delete"]),
};

const NESTED_MUTATION_SUBDOMAINS: Partial<
  Record<StorageDomain, Readonly<Record<string, ReadonlySet<string>>>>
> = {
  authorNote: { scriptWrite: new Set(["set"]) },
  chat: { folder: new Set(["create", "update", "delete", "move"]) },
  persona: { active: new Set(["set"]) },
  plugin: { script: new Set(["upsert", "upsertMany"]) },
  preset: { active: new Set(["set"]) },
};

/**
 * Reads a property across the prototype chain without type assertions.
 * 타입 단언 없이 프로토타입 체인을 따라 속성을 읽습니다.
 */
function readProxyProperty(target: object, property: PropertyKey): unknown {
  if (typeof property === "string") return objectProperty(target, property);
  let current: object | null = target;
  while (current !== null && current !== Object.prototype) {
    const descriptor = Object.getOwnPropertyDescriptor(current, property);
    if (descriptor) {
      return descriptor.get
        ? Reflect.apply(descriptor.get, target, [])
        : descriptor.value;
    }
    current = Reflect.getPrototypeOf(current);
  }
  return undefined;
}

/**
 * Invokes a runtime method while tracking save activity.
 * 저장 활동을 추적하면서 런타임 메서드를 호출합니다.
 */
async function invokeWrappedMethod(
  fn: unknown,
  receiver: object,
  args: JsonValue[],
  onSuccess: () => void,
): Promise<unknown> {
  const finish = beginSave();
  try {
    const result: unknown =
      typeof fn === "function" ? Reflect.apply(fn, receiver, args) : undefined;
    await Promise.resolve(result);
    onSuccess();
    return result;
  } finally {
    finish();
  }
}

/**
 * Wraps a nested mutation subdomain in a forwarding proxy.
 * 중첩 변경 하위 도메인을 전달 프록시로 감쌉니다.
 */
interface NestedDomainWrapInput {
  value: object;
  prop: string;
  nestedMutators: ReadonlySet<string>;
  domain: StorageDomain;
  nestedCache: Map<string, object>;
}

function wrapNestedDomainObject(input: NestedDomainWrapInput): object {
  const { value, prop, nestedMutators, domain, nestedCache } = input;
  const cached = nestedCache.get(prop);
  if (cached) return cached;
  const wrapped = new Proxy(value, {
    get(subObj, subProp) {
      const subVal = readProxyProperty(subObj, subProp);
      if (
        typeof subProp === "string" &&
        nestedMutators.has(subProp) &&
        typeof subVal === "function"
      ) {
        return async (...args: JsonValue[]): Promise<unknown> =>
          await invokeWrappedMethod(subVal, subObj, args, () => {
            logger.debug("SQL mutation: {domain}.{method}", {
              domain,
              method: `${prop}.${subProp}`,
            });
            notifyStorageChanged(domain);
          });
      }
      return subVal;
    },
  });
  nestedCache.set(prop, wrapped);
  return wrapped;
}

/**
 * Builds an async wrapper for one mutating domain method.
 * 변경 도메인 메서드 하나에 대한 비동기 래퍼를 만듭니다.
 */
function createDomainMutationWrapper(
  fn: unknown,
  receiver: object,
  domain: StorageDomain,
  method: string,
): (...args: JsonValue[]) => Promise<unknown> {
  return async (...args: JsonValue[]): Promise<unknown> =>
    await invokeWrappedMethod(fn, receiver, args, () => {
      logger.debug("SQL mutation: {domain}.{method}", {
        domain,
        method,
      });
      if (
        domain === "setting" &&
        (method === "set" || method === "delete") &&
        typeof args[0] === "string"
      ) {
        notifySettingChanged(args[0]);
      } else {
        notifyStorageChanged(domain);
      }
    });
}

function wrapDomainProxy<T extends object>(
  domain: StorageDomain,
  target: T,
): T {
  const mutators = DOMAIN_MUTATION_METHODS[domain];
  const nestedMap = NESTED_MUTATION_SUBDOMAINS[domain];
  const nestedCache = new Map<string, object>();

  return new Proxy(target, {
    get(obj, prop) {
      const value = readProxyProperty(obj, prop);
      if (typeof prop !== "string") return value;
      const nestedMutators = nestedMap?.[prop];
      if (
        nestedMutators &&
        value !== null &&
        typeof value === "object"
      ) {
        return wrapNestedDomainObject({
          value,
          prop,
          nestedMutators,
          domain,
          nestedCache,
        });
      }
      if (mutators.has(prop) && typeof value === "function") {
        return createDomainMutationWrapper(value, obj, domain, prop);
      }
      return value;
    },
  });
}

function parseStorageDomain(value: string): StorageDomain | null {
  for (const domain of STORAGE_DOMAINS) {
    if (domain === value) return domain;
  }
  return null;
}

function resolveWrappedDomain(
  target: ISqlStorage,
  prop: string,
  domain: StorageDomain,
  wrappedDomains: Map<string, object>,
): unknown {
  const domainObj = readProxyProperty(target, prop);
  if (!domainObj || typeof domainObj !== "object") return domainObj;
  const existing = wrappedDomains.get(prop);
  if (existing) return existing;
  const wrapped = wrapDomainProxy(domain, domainObj);
  wrappedDomains.set(prop, wrapped);
  return wrapped;
}

/**
 * Wraps an {@link ISqlStorage} instance so domain mutations drive the save
 * activity indicator and bump lightweight reactive invalidation counters in
 * {@link storageEvents.svelte.ts}.
 *
 * @param inner - Underlying SQL storage driver/RPC client.
 */
function wrapWithStorageEvents(inner: ISqlStorage): ISqlStorage {
  const wrappedDomains = new Map<string, object>();
  const invalidate = objectProperty(inner, "invalidateReadCache");
  if (typeof invalidate === "function") {
    for (const domain of STORAGE_DOMAINS) {
      onStorageChanged(domain, (changedKey) => {
        Reflect.apply(invalidate, inner, [domain, changedKey]);
      });
    }
  }

  return new Proxy(inner, {
    get(target, prop) {
      if (prop === "replace") {
        return async (
          ...args: Parameters<ISqlStorage["replace"]>
        ): ReturnType<ISqlStorage["replace"]> => {
          const finish = beginSave();
          try {
            const result = await target.replace(...args);
            notifyAllStorageChanged();
            return result;
          } finally {
            finish();
          }
        };
      }

      if (typeof prop === "string") {
        const domain = parseStorageDomain(prop);
        if (domain) {
          return resolveWrappedDomain(target, prop, domain, wrappedDomains);
        }
      }

      return readProxyProperty(target, prop);
    },
  });
}

/**
 * Returns whether the Android E2E remote storage URL is configured.
 * Android E2E 원격 저장소 URL이 설정되어 있는지 반환합니다.
 */
function hasAndroidE2ERemoteUrl(): boolean {
  const env: unknown = import.meta.env;
  if (env === null || typeof env !== "object") return false;
  const flag = objectProperty(env, "VITE_ANDROID_E2E");
  const url = objectProperty(env, "VITE_ANDROID_E2E_REMOTE_URL");
  return flag === "TRUE" && typeof url === "string" && url.trim().length > 0;
}

/**
 * Detects whether the configured storage profile requires the node runtime.
 * 구성된 저장소 프로필이 노드 런타임을 요구하는지 감지합니다.
 */
function isRemoteStorageProfile(): boolean {
  if (isNodeServer) return true;
  if (typeof localStorage !== "undefined") {
    const loaded = new StorageProfileRepository(localStorage).load();
    if (loaded?.mode === "remote") return true;
  }
  return hasAndroidE2ERemoteUrl();
}

async function createCapacitorSqlStorage(): Promise<ISqlStorage> {
  const [{ createCapacitorSqliteExecutor }, { SqliteStorage }] =
    await Promise.all([
      import("@risuai/drivers/sqlite/adapters/capacitorAdapter"),
      import("@risuai/drivers/sqlite/storage"),
    ]);
  const executor = await createCapacitorSqliteExecutor("risuai-local");
  const storage = new SqliteStorage(executor, "capacitor-sqlite");
  await storage.init();
  return wrapWithStorageEvents(storage);
}

async function createTauriSqlStorage(): Promise<ISqlStorage> {
  const [{ createTauriSqliteExecutor }, { SqliteStorage }] =
    await Promise.all([
      import("@risuai/drivers/sqlite/adapters/tauriAdapter"),
      import("@risuai/drivers/sqlite/storage"),
    ]);
  const executor = await createTauriSqliteExecutor();
  const storage = new SqliteStorage(executor, "tauri-sqlite");
  await storage.init();
  return wrapWithStorageEvents(storage);
}

async function createWebSqlStorage(): Promise<ISqlStorage> {
  const { createWorkerFetchTransport } = await import("../../../api/transport");
  const { RpcSqlStorage } = await import("../../../api/rpcSqlStorage");
  const worker = new Worker(
    new URL(
      "../../../../backend/runtimes/worker/localSqliteWorker.ts",
      import.meta.url,
    ),
    { type: "module" },
  );
  const transport = createWorkerFetchTransport(worker);
  return wrapWithStorageEvents(
    new RpcSqlStorage(transport, "web-sqlite", () => worker.terminate()),
  );
}

async function createSqlStorage(): Promise<ISqlStorage> {
  const { forageStorage } = await import("../../core/globalApi.svelte");
  const { NodeStorage } = await import("../files/nodeStorage");
  if (forageStorage.realStorage instanceof NodeStorage) {
    return wrapWithStorageEvents(forageStorage.realStorage.sql);
  }

  if (isRemoteStorageProfile()) {
    throw new Error(
      "Remote SQL storage requires the initialized Node asset storage runtime.",
    );
  }

  if (isCapacitor) return await createCapacitorSqlStorage();
  if (isTauri) return await createTauriSqlStorage();
  return await createWebSqlStorage();
}

export async function getSqlStorage(): Promise<ISqlStorage> {
  if (storageSingleton) return storageSingleton;
  logger.debug("storageSingleton is null");

  storageCreationPromise ??= createSqlStorage();
  try {
    storageSingleton = await storageCreationPromise;
    return storageSingleton;
  } finally {
    storageCreationPromise = null;
  }
}

/**
 * Returns whether the SQL storage singleton has already been initialized.
 */
export function hasSqlStorage(): boolean {
  return storageSingleton !== null;
}

/**
 * Returns the initialized SQL storage singleton synchronously.
 *
 * @throws Error if {@link getSqlStorage} has not resolved yet.
 */
export function getSqlStorageSync(): ISqlStorage {
  if (!storageSingleton) {
    throw new Error("SQL storage has not been initialized yet.");
  }
  return storageSingleton;
}

/**
 * Reset the cached storage instance (used when switching backends, e.g.
 * after configuring SQL on the Node server).
 */
export function resetSqlStorage(): void {
  storageSingleton = null;
}

export function setSqlStorageForTesting(storage: ISqlStorage | null): void {
  storageSingleton = storage ? wrapWithStorageEvents(storage) : null;
}
