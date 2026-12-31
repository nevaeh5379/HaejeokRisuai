import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import {
  MODULE_ROOT_KEYS,
  PERSONA_ROOT_KEYS,
  PLUGIN_ROOT_KEYS,
  PRESET_ROOT_KEYS,
} from "./sqlDeferredSettings";
import { beginSave } from "./saveActivity.svelte";
import {
  notifyAllStorageChanged,
  notifyDomainKeysChanged,
  notifySettingChanged,
  notifyStorageChanged,
  type StorageDomain,
} from "./storageEvents.svelte";
import { isCapacitor, isTauri, isNodeServer } from "../../core/platform";
import { androidDiagnosticCheckpoint } from "../../android/androidCrashDiagnostics";
import {
  releaseDBCache,
  wrapWithDBCache,
} from "./storageReadCaches";
import { StorageProfileRepository } from "../runtime/storageProfile";
import { getLogger } from "@logtape/logtape";

let storageSingleton: ISqlStorage | null = null;
let storageCreationPromise: Promise<ISqlStorage> | null = null;

const logger = getLogger(["haejeok", "storage"]);

/**
 * Runs a storage mutation while tracking save activity and broadcasting domain invalidation.
 * 저장 활동을 추적하고 도메인 무효화를 알리면서 저장소 변경 작업을 실행함.
 */
async function runTrackedMutation<T>(
  domain: StorageDomain | readonly StorageDomain[],
  method: string,
  run: () => Promise<T>,
  changedKeys?: readonly string[],
): Promise<T> {
  const finish = beginSave();
  try {
    const result = await run();
    const domains = typeof domain === "string" ? [domain] : domain;
    logger.debug("SQL mutation: {domain}.{method}", {
      domain: domains.join(","),
      method,
    });
    if (domains.length === 1 && changedKeys && changedKeys.length > 0) {
      if (domains[0] === "setting") {
        notifySettingChanged(...changedKeys);
        notifySettingDomains(changedKeys);
      } else {
        notifyDomainKeysChanged(domains[0], ...changedKeys);
      }
    } else {
      notifyStorageChanged(...domains);
    }
    return result;
  } finally {
    finish();
  }
}

/**
 * Invalidates domains affected by changed root settings.
 * 변경된 루트 설정의 영향을 받는 도메인을 무효화한다.
 *
 * @param rootKeys - Changed root setting keys. 변경된 루트 설정 키.
 */
function notifySettingDomains(rootKeys: readonly string[]): void {
  const domains: StorageDomain[] = [];
  if (rootKeys.some((key) => PERSONA_ROOT_KEYS.has(key))) {
    domains.push("persona");
  }
  if (rootKeys.some((key) => MODULE_ROOT_KEYS.has(key))) {
    domains.push("module");
  }
  if (rootKeys.some((key) => PRESET_ROOT_KEYS.has(key))) {
    domains.push("preset");
  }
  if (rootKeys.some((key) => PLUGIN_ROOT_KEYS.has(key))) {
    domains.push("plugin");
  }
  if (domains.length) notifyStorageChanged(...domains);
}

/**
 * Wraps the `authorNote` domain with mutation tracking.
 * `authorNote` 도메인에 변경 추적을 적용함.
 */
function wrapAuthorNoteDomain(
  authorNote: ISqlStorage["authorNote"],
): ISqlStorage["authorNote"] {
  return {
    ...authorNote,
    createMany: (...args) => runTrackedMutation("authorNote", "createMany", () => authorNote.createMany(...args)),
    create: (name, content) =>
      runTrackedMutation("authorNote", "create", () =>
        authorNote.create(name, content),
      ),
    update: (id, patch) =>
      runTrackedMutation("authorNote", "update", () =>
        authorNote.update(id, patch),
      ),
    delete: (id) =>
      runTrackedMutation("authorNote", "delete", () => authorNote.delete(id)),
    scriptWrite: {
      ...authorNote.scriptWrite,
      set: (enabled) =>
        runTrackedMutation("authorNote", "scriptWrite.set", () =>
          authorNote.scriptWrite.set(enabled),
        ),
    },
  };
}

/**
 * Wraps the `chat` domain and its `folder` subdomain with mutation tracking.
 * `chat` 도메인 및 `folder` 하위 도메인에 변경 추적을 적용함.
 */
function wrapChatDomain(chat: ISqlStorage["chat"]): ISqlStorage["chat"] {
  return {
    ...chat,
    createMany: (...args) => runTrackedMutation(["chat", "branch"], "createMany", () => chat.createMany(...args)),
    create: (characterId, name, position) =>
      runTrackedMutation("chat", "create", () =>
        chat.create(characterId, name, position),
      ),
    update: (id, patch) =>
      runTrackedMutation(
        "chat",
        "update",
        () => chat.update(id, patch),
        Object.keys(patch),
      ),
    delete: (id) => runTrackedMutation("chat", "delete", () => chat.delete(id)),
    move: (id, position) =>
      runTrackedMutation("chat", "move", () => chat.move(id, position)),
    folder: {
      ...chat.folder,
      create: (characterId, name, position) =>
        runTrackedMutation("chat", "folder.create", () =>
          chat.folder.create(characterId, name, position),
        ),
      update: (characterId, folderId, patch) =>
        runTrackedMutation("chat", "folder.update", () =>
          chat.folder.update(characterId, folderId, patch),
        ),
      delete: (characterId, folderId) =>
        runTrackedMutation("chat", "folder.delete", () =>
          chat.folder.delete(characterId, folderId),
        ),
      move: (characterId, folderId, position) =>
        runTrackedMutation("chat", "folder.move", () =>
          chat.folder.move(characterId, folderId, position),
        ),
    },
  };
}

/**
 * Wraps the `persona` and `preset` domains with mutation tracking.
 * `persona` 및 `preset` 도메인에 변경 추적을 적용함.
 */
function wrapSelectionDomains(inner: ISqlStorage): Pick<ISqlStorage, "persona" | "preset"> {
  const { persona, preset } = inner;
  return {
    persona: {
      ...persona,
      create: (name, initial) =>
        runTrackedMutation("persona", "create", () => persona.create(name, initial)),
      update: (id, patch) =>
        runTrackedMutation("persona", "update", () => persona.update(id, patch)),
      delete: (id) =>
        runTrackedMutation("persona", "delete", () => persona.delete(id)),
      move: (id, position) =>
        runTrackedMutation("persona", "move", () => persona.move(id, position)),
      active: {
        ...persona.active,
        set: (id) =>
          runTrackedMutation("persona", "active.set", () =>
            persona.active.set(id),
          ),
      },
    },
    preset: {
      ...preset,
      createMany: (...args) => runTrackedMutation("preset", "createMany", () => preset.createMany(...args)),
      create: (name, initial) =>
        runTrackedMutation("preset", "create", () => preset.create(name, initial)),
      update: (id, patch) =>
        runTrackedMutation(
          "preset",
          "update",
          () => preset.update(id, patch),
          Object.keys(patch),
        ),
      delete: (id) =>
        runTrackedMutation("preset", "delete", () => preset.delete(id)),
      move: (id, position) =>
        runTrackedMutation("preset", "move", () => preset.move(id, position)),
      active: {
        ...preset.active,
        set: (id) =>
          runTrackedMutation("preset", "active.set", () =>
            preset.active.set(id),
          ),
      },
    },
  };
}

/**
 * Wraps the `plugin` domain and its `script` subdomain with mutation tracking.
 * `plugin` 도메인 및 `script` 하위 도메인에 변경 추적을 적용함.
 */
function wrapPluginDomain(
  plugin: ISqlStorage["plugin"],
): ISqlStorage["plugin"] {
  return {
    ...plugin,
    upsert: (item) =>
      runTrackedMutation("plugin", "upsert", () => plugin.upsert(item)),
    upsertMany: (items) =>
      runTrackedMutation("plugin", "upsertMany", () =>
        plugin.upsertMany(items),
      ),
    delete: (id) =>
      runTrackedMutation("plugin", "delete", () => plugin.delete(id)),
    deleteMany: (ids) =>
      runTrackedMutation("plugin", "deleteMany", () => plugin.deleteMany(ids)),
    patchArguments: (id, patch) =>
      runTrackedMutation("plugin", "patchArguments", () => plugin.patchArguments(id, patch)),
    setEnabled: (id, enabled) =>
      runTrackedMutation("plugin", "setEnabled", () =>
        plugin.setEnabled(id, enabled),
      ),
    reorder: (ids) =>
      runTrackedMutation("plugin", "reorder", () => plugin.reorder(ids)),
    script: {
      ...plugin.script,
      upsert: (script) =>
        runTrackedMutation("plugin", "script.upsert", () =>
          plugin.script.upsert(script),
        ),
      upsertMany: (scripts) =>
        runTrackedMutation("plugin", "script.upsertMany", () =>
          plugin.script.upsertMany(scripts),
        ),
    },
  };
}

/**
 * Wraps the `lorebook`, `module`, and `script` domains with mutation tracking.
 * `lorebook`, `module`, `script` 도메인에 변경 추적을 적용함.
 */
function wrapContentDomains(
  inner: ISqlStorage,
): Pick<ISqlStorage, "lorebook" | "module" | "script"> {
  const { lorebook, module, script } = inner;
  return {
    lorebook: {
      ...lorebook,
      create: (name) =>
        runTrackedMutation("lorebook", "create", () => lorebook.create(name)),
      update: (position, patch) =>
        runTrackedMutation("lorebook", "update", () =>
          lorebook.update(position, patch),
        ),
      delete: (position) =>
        runTrackedMutation("lorebook", "delete", () => lorebook.delete(position)),
      move: (position, to) =>
        runTrackedMutation("lorebook", "move", () => lorebook.move(position, to)),
    },
    module: {
      ...module,
      createMany: (...args) => runTrackedMutation("module", "createMany", () => module.createMany(...args)),
      create: (name, initial) =>
        runTrackedMutation("module", "create", () => module.create(name, initial)),
      update: (id, patch) =>
        runTrackedMutation("module", "update", () => module.update(id, patch)),
      delete: (id) =>
        runTrackedMutation("module", "delete", () => module.delete(id)),
      move: (id, position) =>
        runTrackedMutation("module", "move", () => module.move(id, position)),
    },
    script: {
      ...script,
      create: (value, position) =>
        runTrackedMutation("script", "create", () =>
          script.create(value, position),
        ),
      update: (position, patch) =>
        runTrackedMutation("script", "update", () =>
          script.update(position, patch),
        ),
      delete: (position) =>
        runTrackedMutation("script", "delete", () => script.delete(position)),
      move: (position, to) =>
        runTrackedMutation("script", "move", () => script.move(position, to)),
    },
  };
}

const GROUP_MEMBERSHIP_KEYS: readonly string[] = [
  "characters",
  "characterTalks",
  "characterActive",
];

/**
 * Expands group update keys so modifying any membership array also notifies
 * coupled membership fields (`characters`, `characterTalks`, `characterActive`).
 * 그룹 멤버십 배열 중 하나라도 변경되면 연동된 모든 멤버십 필드(`characters`,
 * `characterTalks`, `characterActive`)가 함께 무효화되도록 변경 키를 확장함.
 *
 * @param keys - Patched field keys. 패치된 필드 키 목록.
 * @returns Expanded changed keys. 확장된 변경 키 목록.
 */
function expandGroupChangedKeys(keys: readonly string[]): string[] {
  const touchesMembership = keys.some((key) =>
    GROUP_MEMBERSHIP_KEYS.includes(key),
  );
  if (!touchesMembership) return [...keys];
  return [...new Set([...keys, ...GROUP_MEMBERSHIP_KEYS])];
}

/** Tracks graph writes and invalidates affected message and chat reads. 그래프 쓰기를 추적하고 관련 메시지 및 채팅 조회를 무효화한다. */
function wrapBranchDomain(branch: ISqlStorage["branch"]): ISqlStorage["branch"] {
  return {
      ...branch,
      upsertLinks: (...args) => runTrackedMutation(["branch", "message", "chat"], "upsertLinks", () => branch.upsertLinks(...args)),
      replaceGraphs: (...args) => runTrackedMutation(["branch", "message", "chat"], "replaceGraphs", () => branch.replaceGraphs(...args)),
      create: (input) =>
        runTrackedMutation("branch", "create", () => branch.create(input)),
      activate: (chatId, branchId) =>
        runTrackedMutation(["branch", "chat"], "activate", () =>
          branch.activate(chatId, branchId),
        ),
    };
}

/**
 * Wraps the `branch`, `character`, and `message` domains with mutation tracking.
 * `branch`, `character`, `message` 도메인에 변경 추적을 적용함.
 */
function wrapRecordDomains(
  inner: ISqlStorage,
): Pick<ISqlStorage, "branch" | "character" | "group" | "message"> {
  const { branch, character, group, message } = inner;
  return {
    branch: wrapBranchDomain(branch),
    character: {
      ...character,
      createMany: (...args) => runTrackedMutation("character", "createMany", () => character.createMany(...args)),
      create: (name, chaId) =>
        runTrackedMutation("character", "create", () =>
          character.create(name, chaId),
        ),
      update: (id, patch) =>
        runTrackedMutation(
          "character",
          "update",
          () => character.update(id, patch),
          Object.keys(patch),
        ),
      delete: (id) =>
        runTrackedMutation("character", "delete", () => character.delete(id)),
    },
    group: {
      ...group,
      createMany: (...args) => runTrackedMutation("character", "createMany", () => group.createMany(...args)),
      create: (name, chaId) =>
        runTrackedMutation("character", "group.create", () =>
          group.create(name, chaId),
        ),
      update: (id, patch) =>
        runTrackedMutation(
          "character",
          "group.update",
          () => group.update(id, patch),
          expandGroupChangedKeys(Object.keys(patch)),
        ),
      delete: (id) =>
        runTrackedMutation("character", "group.delete", () => group.delete(id)),
    },
    message: {
      ...message,
      createMany: (...args) => runTrackedMutation(["message", "branch", "chat"], "createMany", () => message.createMany(...args)),
      create: (chatId, msg) =>
        runTrackedMutation("message", "create", () =>
          message.create(chatId, msg),
        ),
      update: (id, patch, revision) =>
        runTrackedMutation("message", "update", () => message.update(id, patch, revision)),
      delete: (id) =>
        runTrackedMutation("message", "delete", () => message.delete(id)),
    },
  };
}

/**
 * Wraps the `prompt`, `pluginCustomStorage`, and `setting` domains with mutation tracking.
 * `prompt`, `pluginCustomStorage`, `setting` 도메인에 변경 추적을 적용함.
 */
function wrapKvDomains(
  inner: ISqlStorage,
): Pick<ISqlStorage, "prompt" | "pluginCustomStorage" | "setting"> {
  const { prompt, pluginCustomStorage, setting } = inner;
  return {
    prompt: {
      ...prompt,
      update: (patch) =>
        runTrackedMutation("prompt", "update", () => prompt.update(patch)),
    },
    pluginCustomStorage: {
      ...pluginCustomStorage,
      setMany: (...args) => runTrackedMutation("pluginCustomStorage", "setMany", () => pluginCustomStorage.setMany(...args)),
      set: (key, value) =>
        runTrackedMutation("pluginCustomStorage", "set", () =>
          pluginCustomStorage.set(key, value),
        ),
      delete: (key) =>
        runTrackedMutation("pluginCustomStorage", "delete", () =>
          pluginCustomStorage.delete(key),
        ),
      clear: () =>
        runTrackedMutation("pluginCustomStorage", "clear", () =>
          pluginCustomStorage.clear(),
        ),
    },
    setting: {
      ...setting,
      set: (key, value) =>
        runTrackedMutation(
          "setting",
          "set",
          () => setting.set(key, value),
          [key],
        ),
      setMany: (patch) =>
        runTrackedMutation(
          "setting",
          "setMany",
          () => setting.setMany(patch),
          Object.keys(patch),
        ),
      delete: (key) =>
        runTrackedMutation("setting", "delete", () => setting.delete(key), [
          key,
        ]),
    },
  };
}

/**
 * Optional SQL storage extension exposing the most recent initialization error.
 * 가장 최근 초기화 오류를 노출하는 선택적 SQL 저장소 확장 인터페이스.
 */
export interface SqlStorageWithInitError extends ISqlStorage {
  getLastInitError?: () => string | Error | null | undefined;
}

/**
 * Attaches optional `getLastInitError` forwarding when exposed by the underlying backend.
 * 하위 백엔드가 `getLastInitError`를 노출하는 경우 선택적으로 전달 메서드를 연결함.
 */
function withOptionalInitErrorReader(
  inner: SqlStorageWithInitError,
  wrapped: ISqlStorage,
): ISqlStorage {
  const readLastInitError = inner.getLastInitError;
  if (typeof readLastInitError !== "function") return wrapped;
  const result: SqlStorageWithInitError = {
    ...wrapped,
    getLastInitError: () => readLastInitError.call(inner),
  };
  return result;
}

/**
 * Wraps an {@link ISqlStorage} instance so domain mutations drive the save
 * activity indicator and bump lightweight reactive invalidation counters in
 * {@link storageEvents.svelte.ts}.
 *
 * @param inner - Underlying SQL storage driver/RPC client.
 */
function wrapWithStorageEvents(inner: ISqlStorage): ISqlStorage {
  const wrapped: ISqlStorage = {
    table: inner.table,
    stats: inner.stats,
    revision: inner.revision,
    coldStorage: inner.coldStorage,
    restore: {
      begin: input => inner.restore.begin(input),
      append: records => inner.restore.append(records),
      abort: () => inner.restore.abort(),
      status: () => inner.restore.status(),
      apply: async options => {
        const finish = beginSave();
        try {
          return await inner.restore.apply(options);
        } finally {
          notifyAllStorageChanged();
          finish();
        }
      },
    },
    assetCatalog: inner.assetCatalog,
    backendKind: inner.backendKind,
    isEnabled: () => inner.isEnabled(),
    getRevision: () => inner.getRevision(),
    getState: () => inner.getState(),
    init: () => inner.init(),
    close: () => inner.close(),
    getStorageSyncSummary: () => inner.getStorageSyncSummary(),
    exportSnapshot: () => inner.exportSnapshot(),
    reset: async () => {
      await inner.reset();
      notifyAllStorageChanged();
    },
    replace: async (database, onProgress) => {
      const finish = beginSave();
      try {
        const result = await inner.replace(database, onProgress);
        notifyAllStorageChanged();
        return result;
      } finally {
        finish();
      }
    },
    authorNote: wrapAuthorNoteDomain(inner.authorNote),
    chat: wrapChatDomain(inner.chat),
    plugin: wrapPluginDomain(inner.plugin),
    ...wrapSelectionDomains(inner),
    ...wrapContentDomains(inner),
    ...wrapRecordDomains(inner),
    ...wrapKvDomains(inner),
  };

  return wrapWithDBCache(withOptionalInitErrorReader(inner, wrapped));
}

/**
 * Returns whether the Android E2E remote storage URL is configured.
 * Android E2E 원격 저장소 URL이 설정되어 있는지 반환함.
 */
function hasAndroidE2ERemoteUrl(): boolean {
  const env: unknown = import.meta.env;
  if (
    env === null ||
    typeof env !== "object" ||
    !("VITE_ANDROID_E2E" in env) ||
    !("VITE_ANDROID_E2E_REMOTE_URL" in env)
  ) {
    return false;
  }
  return (
    env.VITE_ANDROID_E2E === "TRUE" &&
    typeof env.VITE_ANDROID_E2E_REMOTE_URL === "string" &&
    env.VITE_ANDROID_E2E_REMOTE_URL.trim().length > 0
  );
}

/**
 * Detects whether the configured storage profile requires the node runtime.
 * 구성된 저장소 프로필이 노드 런타임을 요구하는지 감지함.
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
  const [
    { createCapacitorSqliteExecutor },
    { SqliteStorage },
    { LoadingStatusState },
  ] = await Promise.all([
    import("@risuai/drivers/sqlite/adapters/capacitorAdapter"),
    import("@risuai/drivers/sqlite/storage"),
    import("../../core/stores.svelte"),
  ]);
  const executor = await createCapacitorSqliteExecutor("risuai-local");
  let lastMigrationStage: string | null = null;
  const storage = new SqliteStorage(executor, "capacitor-sqlite", {
    onMigrationProgress: (progress) => {
      LoadingStatusState.text = progress.message;
      if (progress.stage !== lastMigrationStage) {
        lastMigrationStage = progress.stage;
        void androidDiagnosticCheckpoint(`startup:sql-migrate-${progress.stage}`);
      }
    },
  });
  await storage.init();
  return wrapWithStorageEvents(storage);
}

async function createTauriSqlStorage(): Promise<ISqlStorage> {
  const [
    { createTauriSqliteExecutor },
    { SqliteStorage },
    { LoadingStatusState },
  ] = await Promise.all([
    import("@risuai/drivers/sqlite/adapters/tauriAdapter"),
    import("@risuai/drivers/sqlite/storage"),
    import("../../core/stores.svelte"),
  ]);
  const executor = await createTauriSqliteExecutor();
  const storage = new SqliteStorage(executor, "tauri-sqlite", {
    onMigrationProgress: (progress) => {
      LoadingStatusState.text = progress.message;
    },
  });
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
  releaseDBCache();
  storageSingleton = null;
}

export function setSqlStorageForTesting(storage: ISqlStorage | null): void {
  if (!storage) {
    releaseDBCache();
    storageSingleton = null;
    return;
  }
  storageSingleton = wrapWithStorageEvents(storage);
}
