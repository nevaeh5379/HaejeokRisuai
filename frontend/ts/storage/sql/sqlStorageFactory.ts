import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import type { SqlCommit } from "./sqlCommit";
import {
  MODULE_ROOT_KEYS,
  PERSONA_ROOT_KEYS,
  PLUGIN_ROOT_KEYS,
  PRESET_ROOT_KEYS,
} from "./sqlDeferredSettings";
import { z } from "zod";
import { beginSave } from "./saveActivity.svelte";
import {
  notifyAllStorageChanged,
  notifyDomainKeyChanged,
  notifySettingChanged,
  notifyStorageChanged,
  onStorageChanged,
  type StorageDomain,
} from "./storageEvents.svelte";
import { isCapacitor, isTauri, isNodeServer } from "../../core/platform";
import { androidDiagnosticCheckpoint } from "../../android/androidCrashDiagnostics";
import {
  STORAGE_READ_CACHED_DOMAINS,
  releaseStorageReadCaches,
  wrapWithStorageReadCaches,
} from "./storageReadCaches";
import { StorageProfileRepository } from "../runtime/storageProfile";
import { getLogger } from "@logtape/logtape";

let storageSingleton: ISqlStorage | null = null;
let storageCreationPromise: Promise<ISqlStorage> | null = null;
let storageEventBridgeUnsubscribers: Array<() => void> = [];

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

const cacheInvalidatorSchema = z.object({
  invalidateReadCache: z.function(),
});

const externalCacheControllerSchema = z.object({
  setExternallyCachedDomains: z.function(),
});

const initErrorReaderSchema = z.object({
  getLastInitError: z.function(),
});

const androidE2ERemoteEnvSchema = z.object({
  VITE_ANDROID_E2E: z.literal("TRUE"),
  VITE_ANDROID_E2E_REMOTE_URL: z.string(),
});

/**
 * Returns whether a character or group update patch mutates only `lastInteraction`.
 * 캐릭터 또는 그룹 업데이트 패치가 `lastInteraction` 필드만 변경하는지 반환함.
 *
 * @param patch - Record update patch object. 레코드 업데이트 패치 객체.
 * @returns True when only `lastInteraction` is present. `lastInteraction`만 포함하면 true.
 */
function isLastInteractionOnlyPatch(patch: object): boolean {
  const keys = Object.keys(patch);
  return keys.length === 1 && keys[0] === "lastInteraction";
}

/**
 * Runs a storage mutation while tracking save activity and broadcasting domain invalidation.
 * 저장 활동을 추적하고 도메인 무효화를 알리면서 저장소 변경 작업을 실행함.
 */
async function runTrackedMutation<T>(
  domain: StorageDomain | readonly StorageDomain[],
  method: string,
  run: () => Promise<T>,
  changedKey?: string,
): Promise<T> {
  const finish = beginSave();
  try {
    const result = await run();
    const domains = typeof domain === "string" ? [domain] : domain;
    logger.debug("SQL mutation: {domain}.{method}", {
      domain: domains.join(","),
      method,
    });
    if (domains.length === 1 && changedKey !== undefined) {
      if (domains[0] === "setting") {
        notifySettingChanged(changedKey);
      } else {
        notifyDomainKeyChanged(domains[0], changedKey);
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
 * Checks whether an optional collection has at least one entry.
 * 선택적 컬렉션에 항목이 하나 이상 있는지 확인함.
 *
 * @param items - Optional sized collection to inspect. 확인할 선택적 컬렉션.
 * @returns True when non-empty. 비어 있지 않으면 true.
 */
function hasItems(items: { readonly length: number } | undefined): boolean {
  return (items?.length ?? 0) > 0;
}

/**
 * Checks whether an ordered collection section in a `SqlCommit` carries any mutations.
 * `SqlCommit`의 정렬 가능한 컬렉션 섹션에 변경 사항이 있는지 확인함.
 *
 * @param section - Optional commit section. 선택적 커밋 섹션.
 * @returns True when the section mutates storage. 저장소를 변경하면 true.
 */
function hasSectionMutation(
  section:
    | {
        readonly upserts: { readonly length: number };
        readonly deletes: { readonly length: number };
        readonly order?: { readonly length: number };
        readonly activeId?: string;
        readonly scripts?: { readonly length: number };
        readonly enabled?: { readonly length: number };
      }
    | undefined,
): boolean {
  if (!section) return false;
  return (
    hasItems(section.upserts) ||
    hasItems(section.deletes) ||
    section.order !== undefined ||
    section.activeId !== undefined ||
    hasItems(section.scripts) ||
    hasItems(section.enabled)
  );
}

/**
 * Checks whether a `SqlCommit` mutates character records or ordering.
 * `SqlCommit`이 캐릭터 레코드나 순서를 변경하는지 확인함.
 *
 * @param commit - Committed SQL batch payload. 커밋된 SQL 배치 페이로드.
 * @returns True when the character domain changed. 캐릭터 도메인이 변경되었으면 true.
 */
function hasCharacterCommitMutation(commit: SqlCommit): boolean {
  return (
    hasItems(commit.characters) ||
    hasItems(commit.characterTouches) ||
    commit.characterIds !== undefined ||
    hasItems(commit.characterDeletes)
  );
}

/**
 * Checks whether a `SqlCommit` mutates chats or chat manifests.
 * `SqlCommit`이 채팅이나 채팅 매니페스트를 변경하는지 확인함.
 *
 * @param commit - Committed SQL batch payload. 커밋된 SQL 배치 페이로드.
 * @returns True when the chat domain changed. 채팅 도메인이 변경되었으면 true.
 */
function hasChatCommitMutation(commit: SqlCommit): boolean {
  return (
    hasItems(commit.chats) ||
    hasItems(commit.chatManifests) ||
    hasItems(commit.chatDeletes)
  );
}

/**
 * Checks whether a `SqlCommit` mutates messages or message manifests.
 * `SqlCommit`이 메시지나 메시지 매니페스트를 변경하는지 확인함.
 *
 * @param commit - Committed SQL batch payload. 커밋된 SQL 배치 페이로드.
 * @returns True when the message domain changed. 메시지 도메인이 변경되었으면 true.
 */
function hasMessageCommitMutation(commit: SqlCommit): boolean {
  return (
    hasItems(commit.messages) ||
    hasItems(commit.messageManifests) ||
    hasItems(commit.messageDeletes)
  );
}

/**
 * Checks whether a `SqlCommit` mutates plugin custom storage entries.
 * `SqlCommit`이 플러그인 커스텀 저장소 항목을 변경하는지 확인함.
 *
 * @param commit - Committed SQL batch payload. 커밋된 SQL 배치 페이로드.
 * @returns True when plugin custom storage changed. 플러그인 커스텀 저장소가 변경되었으면 true.
 */
function hasPluginStorageCommitMutation(commit: SqlCommit): boolean {
  const storage = commit.pluginStorage;
  if (!storage) return false;
  return Boolean(
    storage.clear || hasItems(storage.upserts) || hasItems(storage.deletes),
  );
}

/**
 * Collects all non-setting storage domains affected by a `SqlCommit`.
 * `SqlCommit`의 영향을 받는 비설정 저장소 도메인을 모두 수집함.
 *
 * @param commit - Committed SQL batch payload. 커밋된 SQL 배치 페이로드.
 * @returns Affected storage domains. 영향받은 저장소 도메인 목록.
 */
function collectCommitDomains(commit: SqlCommit): StorageDomain[] {
  const domains: StorageDomain[] = [];
  if (hasItems(commit.authorNotes)) domains.push("authorNote");
  if (hasCharacterCommitMutation(commit)) domains.push("character");
  if (hasChatCommitMutation(commit)) domains.push("chat");
  if (hasMessageCommitMutation(commit)) domains.push("message");
  if (hasPluginStorageCommitMutation(commit)) {
    domains.push("pluginCustomStorage");
  }
  if (hasSectionMutation(commit.presets)) domains.push("preset");
  if (hasSectionMutation(commit.modules)) domains.push("module");
  if (hasSectionMutation(commit.plugins)) domains.push("plugin");
  return domains;
}

/**
 * Collects storage domains invalidated by root setting keys in a commit.
 * 커밋의 루트 설정 키로 무효화할 저장소 도메인을 수집함.
 *
 * @param rootKeys - Changed root setting keys. 변경된 루트 설정 키.
 * @returns Affected storage domains. 영향받은 저장소 도메인 목록.
 */
function collectRootCommitDomains(rootKeys: readonly string[]): StorageDomain[] {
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
  return domains;
}

/**
 * Broadcasts storage invalidations for all domains touched by a `SqlCommit`.
 * `SqlCommit`이 변경한 모든 도메인에 대해 저장소 무효화 알림을 전파함.
 *
 * @param commit - Committed SQL batch payload. 커밋된 SQL 배치 페이로드.
 */
function notifyCommitChanged(commit: SqlCommit): void {
  if (commit.replaceAll) {
    notifyAllStorageChanged();
    return;
  }

  const rootKeys = [
    ...commit.root.upserts.map((item) => item.key),
    ...commit.root.deletes,
  ];
  if (rootKeys.length > 0) {
    notifySettingChanged(...rootKeys);
  }
  const domains = new Set<StorageDomain>(collectCommitDomains(commit));
  for (const domain of collectRootCommitDomains(rootKeys)) {
    domains.add(domain);
  }
  if (domains.size > 0) {
    notifyStorageChanged(...domains);
  }
}

/**
 * Wraps `inner.commit` with save activity tracking and domain invalidation.
 * `inner.commit`을 저장 활동 추적 및 도메인 무효화 알림으로 감쌈.
 *
 * @param inner - Underlying SQL storage backend. 하위 SQL 저장소 백엔드.
 * @returns Tracked commit handler. 추적 기능이 적용된 커밋 핸들러.
 */
function wrapRootCommit(inner: ISqlStorage): ISqlStorage["commit"] {
  return async (commit) => {
    const finish = beginSave();
    try {
      const result = await inner.commit(commit);
      logger.debug("SQL mutation: root.commit ({action})", {
        action: commit.action ?? "sync",
      });
      notifyCommitChanged(commit);
      return result;
    } finally {
      finish();
    }
  };
}

/**
 * Detaches storage-event bridge listeners bound to the previous storage backend.
 * 이전 저장소 백엔드에 연결된 저장소 이벤트 브리지 리스너를 해제함.
 */
function releaseStorageEventBridge(): void {
  for (const unsubscribe of storageEventBridgeUnsubscribers) {
    unsubscribe();
  }
  storageEventBridgeUnsubscribers = [];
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
    create: (characterId, name, position) =>
      runTrackedMutation("chat", "create", () =>
        chat.create(characterId, name, position),
      ),
    update: (id, patch) =>
      runTrackedMutation("chat", "update", () => chat.update(id, patch)),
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
      create: (name) =>
        runTrackedMutation("persona", "create", () => persona.create(name)),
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
      create: (name) =>
        runTrackedMutation("preset", "create", () => preset.create(name)),
      update: (id, patch) =>
        runTrackedMutation("preset", "update", () => preset.update(id, patch)),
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
      create: (name) =>
        runTrackedMutation("module", "create", () => module.create(name)),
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

/**
 * Wraps the `branch`, `character`, and `message` domains with mutation tracking.
 * `branch`, `character`, `message` 도메인에 변경 추적을 적용함.
 */
function wrapRecordDomains(
  inner: ISqlStorage,
): Pick<ISqlStorage, "branch" | "character" | "group" | "message"> {
  const { branch, character, group, message } = inner;
  return {
    branch: {
      ...branch,
      create: (input) =>
        runTrackedMutation("branch", "create", () => branch.create(input)),
      activate: (chatId, branchId) =>
        runTrackedMutation(["branch", "chat"], "activate", () =>
          branch.activate(chatId, branchId),
        ),
    },
    character: {
      ...character,
      create: (name, chaId) =>
        runTrackedMutation("character", "create", () =>
          character.create(name, chaId),
        ),
      update: (id, patch) =>
        runTrackedMutation(
          "character",
          "update",
          () => character.update(id, patch),
          isLastInteractionOnlyPatch(patch) ? "lastInteraction" : undefined,
        ),
      delete: (id) =>
        runTrackedMutation("character", "delete", () => character.delete(id)),
    },
    group: {
      ...group,
      create: (name, chaId) =>
        runTrackedMutation("character", "group.create", () =>
          group.create(name, chaId),
        ),
      update: (id, patch) =>
        runTrackedMutation(
          "character",
          "group.update",
          () => group.update(id, patch),
          isLastInteractionOnlyPatch(patch) ? "lastInteraction" : undefined,
        ),
      delete: (id) =>
        runTrackedMutation("character", "group.delete", () => group.delete(id)),
    },
    message: {
      ...message,
      save: (chatId, msg) =>
        runTrackedMutation("message", "save", () => message.save(chatId, msg)),
      delete: (chatId, messageId) =>
        runTrackedMutation("message", "delete", () =>
          message.delete(chatId, messageId),
        ),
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
          key,
        ),
      delete: (key) =>
        runTrackedMutation("setting", "delete", () => setting.delete(key), key),
    },
  };
}

/**
 * Attaches optional `getLastInitError` forwarding when exposed by the underlying backend.
 * 하위 백엔드가 `getLastInitError`를 노출하는 경우 선택적으로 전달 메서드를 연결함.
 */
function withOptionalInitErrorReader(
  inner: ISqlStorage,
  wrapped: ISqlStorage,
): ISqlStorage {
  const parsedErrorReader = initErrorReaderSchema.safeParse(inner);
  if (!parsedErrorReader.success) return wrapped;
  const readLastInitError = parsedErrorReader.data.getLastInitError;
  const result: ISqlStorage & { getLastInitError: () => unknown } = {
    ...wrapped,
    getLastInitError: (): unknown => Reflect.apply(readLastInitError, inner, []),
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
  releaseStorageEventBridge();
  const parsedCacheController = externalCacheControllerSchema.safeParse(inner);
  if (parsedCacheController.success) {
    Reflect.apply(
      parsedCacheController.data.setExternallyCachedDomains,
      inner,
      [STORAGE_READ_CACHED_DOMAINS],
    );
  }
  const parsedInvalidator = cacheInvalidatorSchema.safeParse(inner);
  if (parsedInvalidator.success) {
    const invalidate = parsedInvalidator.data.invalidateReadCache;
    for (const domain of STORAGE_DOMAINS) {
      storageEventBridgeUnsubscribers.push(
        onStorageChanged(domain, (changedKey) => {
          Reflect.apply(invalidate, inner, [domain, changedKey]);
        }),
      );
    }
  }

  const wrapped: ISqlStorage = {
    table: inner.table,
    stats: inner.stats,
    revision: inner.revision,
    coldStorage: inner.coldStorage,
    restore: inner.restore,
    assetCatalog: inner.assetCatalog,
    backendKind: inner.backendKind,
    isEnabled: () => inner.isEnabled(),
    getRevision: () => inner.getRevision(),
    getState: () => inner.getState(),
    init: () => inner.init(),
    close: () => inner.close(),
    getStorageSyncSummary: () => inner.getStorageSyncSummary(),
    exportSnapshot: () => inner.exportSnapshot(),
    commit: wrapRootCommit(inner),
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

  return wrapWithStorageReadCaches(withOptionalInitErrorReader(inner, wrapped));
}

/**
 * Returns whether the Android E2E remote storage URL is configured.
 * Android E2E 원격 저장소 URL이 설정되어 있는지 반환함.
 */
function hasAndroidE2ERemoteUrl(): boolean {
  const parsed = androidE2ERemoteEnvSchema.safeParse(import.meta.env);
  return (
    parsed.success &&
    parsed.data.VITE_ANDROID_E2E_REMOTE_URL.trim().length > 0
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
  releaseStorageEventBridge();
  releaseStorageReadCaches();
  storageSingleton = null;
}

export function setSqlStorageForTesting(storage: ISqlStorage | null): void {
  if (!storage) {
    releaseStorageEventBridge();
    releaseStorageReadCaches();
    storageSingleton = null;
    return;
  }
  storageSingleton = wrapWithStorageEvents(storage);
}
