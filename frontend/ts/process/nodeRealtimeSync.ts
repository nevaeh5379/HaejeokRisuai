import { alertError } from "../alert";
import { chatTabsStore } from "../chatTabs.svelte";
import { changeLanguage } from "../../lang";
import { notifyChatResponse } from "../chatNotifications";
import { applyStartupAppearance } from "../bootstrap/appAppearance";
import { loadInitialData } from "../bootstrap/loadInitialData";
import { initPresetDomain } from "../bootstrap/presetStartup";
import { initRuntimeSettings } from "../bootstrap/runtimeSettings";
import { isCapacitor, isNodeServer, isTauri } from "../platform";
import { installStartupData } from "../storage/database/databaseLifecycle";
import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { getNodeServerProxyAuth } from "../storage/files/nodeStorage";
import {
  activeCharacterState,
  characterListState,
  clearActiveCharacter,
  flushPendingCharacterWrites,
  hasPendingCharacterWrites,
  refreshActiveChat,
  refreshActiveCharacter,
  refreshCharacterList,
  selectCharacterById,
} from "src/ts/storage/sql/activeCharacter.svelte";
import {
  appSettings,
  applyRemotePluginCustomStorageClear,
  applyRemotePluginCustomStorageDelete,
  applyRemotePluginCustomStorageKey,
  applyRemoteSettingKey,
  ensureDeferredSettingLoaded,
  isDeferredSettingLoaded,
  refreshLoadedDeferredSettings,
} from "../storage/sql/settingsStorage.svelte";
import { refreshModulesFromStorage } from "../storage/sql/moduleStorage.svelte";
import { refreshPresetsFromStorage } from "../storage/sql/presetStorage.svelte";
import { notifyStorageChanged } from "../storage/sql/storageEvents.svelte";
import { refreshActivePersona } from "../storage/sql/activePersona.svelte";
import {
  PRESET_STORE_SETTING_KEYS,
  SETTINGS_STORE_EXCLUDED_KEYS,
  getSqlDeferredDomain,
} from "../storage/sql/sqlDeferredSettings";
import { recoverDurableModelJobs } from "./modelJobRecovery";
import { localGenerationController } from "./chat/generationCancellation";
import { getNodeClientSessionId } from "../network/nodeClientSession";
import type { NodeApiClient } from "@risuai/storage-remote/nodeApiClient";
import { getActiveStorageRuntime } from "../storage/runtime/activeStorageRuntime";
import {
  clearRemoteChatGeneration,
  isLocalChatGenerationActive,
  setRemoteChatGeneration,
} from "./chat/runtimeState";
import {
  NodeRealtimeChangeQueue,
  type DatabaseChangeEvent,
} from "./nodeRealtimeChangeQueue";
import { consumeNodeRealtimeWebSocket } from "./nodeRealtimeWebSocket";
import {
  publishNodeBackupProgress,
  setNodeRealtimeConnected,
} from "./nodeRealtimeBackupProgress";
import {
  parseRealtimeEvent,
  type GenerationLifecycleState,
  type RealtimeDatabaseChangeEvent,
  type RealtimeGenerationState,
  type RealtimeModelJobEvent,
  type RealtimeReadyEvent,
} from "@risuai/protocol/src/realtimeEvents.ts";

let started = false;
let streamController: AbortController | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let lastEventId: number | null = null;
let databaseChangeQueue: NodeRealtimeChangeQueue | null = null;

const PERSONA_ROOT_KEYS = new Set([
  "personas",
  "selectedPersona",
  "username",
  "userIcon",
  "userNote",
  "personaPrompt",
]);
const MODULE_ROOT_KEYS = new Set([
  "modules",
  "enabledModules",
  "moduleFolders",
  "moduleOrder",
  "moduleSandboxGroups",
]);
const PRESET_ROOT_KEYS = new Set<string>(PRESET_STORE_SETTING_KEYS);
PRESET_ROOT_KEYS.add("activeBotPresetId");
const EXCLUDED_SETTINGS_KEYS = new Set<string>(SETTINGS_STORE_EXCLUDED_KEYS);

/**
 * Prunes open chat tabs whose character or chat was deleted remotely.
 *
 * Only queries `sql.chat.list` for characters that actually have open tabs in
 * `chatTabsStore`, instead of enumerating every character in the database.
 * 원격에서 삭제된 캐릭터·채팅을 가리키는 열린 채팅 탭만 정리합니다. 전체
 * 캐릭터를 순회하는 대신 `chatTabsStore`에 실제로 열려 있는 탭의 캐릭터만
 * 조회합니다.
 */
async function pruneInvalidChatTabs(): Promise<void> {
  const openTabs = chatTabsStore.tabs;
  if (openTabs.length === 0) return;

  const existingCharIds = new Set(
    characterListState.items.map((item) => item.chaId).filter(Boolean),
  );
  const tabCharacterIds = [
    ...new Set(
      openTabs
        .map((tab) => tab.characterId)
        .filter((id): id is string => Boolean(id) && existingCharIds.has(id)),
    ),
  ];

  const validTargets = new Set<string>();
  if (tabCharacterIds.length > 0) {
    const sql = await getSqlStorage();
    await Promise.all(
      tabCharacterIds.map(async (chaId) => {
        try {
          const chats = await sql.chat.list(chaId, { offset: 0, limit: 1000 });
          for (const chat of chats) {
            if (chat.id) validTargets.add(`${chaId}\0${chat.id}`);
          }
        } catch {
          // Character may have been deleted concurrently; skip its chats.
        }
      }),
    );
  }

  chatTabsStore.pruneInvalidTargets((characterId, chatId) =>
    validTargets.has(`${characterId}\0${chatId}`),
  );
}

async function applyFullResync(storage: ISqlStorage): Promise<void> {
  const selectedCharacterId = activeCharacterState.id;
  const startup = await loadInitialData(storage);
  if (!startup.initialized) {
    throw new Error("Cannot resync from an empty remote database");
  }

  const loadedDeferredKeys = (startup.deferredSettingKeys ?? []).filter((key) =>
    isDeferredSettingLoaded(key),
  );

  await installStartupData(startup, storage);
  await pruneInvalidChatTabs();
  await initPresetDomain(storage);
  await changeLanguage(appSettings.language);
  await initRuntimeSettings(storage);
  for (const key of loadedDeferredKeys) {
    await ensureDeferredSettingLoaded(key);
  }

  applyStartupAppearance();

  const { selectedCharID } = await import("../stores.svelte");
  const selectedIndex = selectedCharacterId
    ? characterListState.items.findIndex(
        (character) => character.chaId === selectedCharacterId,
      )
    : -1;
  if (selectedIndex >= 0 && selectedCharacterId) {
    await selectCharacterById(selectedCharacterId);
  } else {
    selectedCharID.set(-1);
    clearActiveCharacter();
  }
}

function uniqueStrings(
  ...arrays: readonly (readonly (string | undefined)[])[]
): string[] {
  let totalLength = 0;
  for (let i = 0; i < arrays.length; i++) totalLength += arrays[i].length;

  if (totalLength === 0) return [];

  const set = new Set<string>();
  for (let i = 0; i < arrays.length; i++) {
    const arr = arrays[i];
    for (let j = 0; j < arr.length; j++) {
      const value = arr[j];
      if (value) set.add(value);
    }
  }
  return Array.from(set);
}

async function loadSettingValues(
  storage: ISqlStorage,
  keys: readonly string[],
): Promise<Map<string, unknown>> {
  const values = new Map<string, unknown>();
  for (let offset = 0; offset < keys.length; offset += 4) {
    const end = Math.min(keys.length, offset + 4);
    const promises: Promise<void>[] = [];
    for (let i = offset; i < end; i++) {
      const key = keys[i];
      promises.push(
        storage.setting.get(key).then((value) => {
          values.set(key, value);
        }),
      );
    }
    await Promise.all(promises);
  }
  return values;
}

async function applyDatabaseChange(
  storage: ISqlStorage,
  change: DatabaseChangeEvent,
): Promise<void> {
  if (change.replaceAll) {
    await applyFullResync(storage);
    return;
  }

  const characterIds = uniqueStrings(change.characterIds ?? []);
  const chatIds = uniqueStrings(change.chatIds ?? []);
  const rootUpsertKeys = uniqueStrings(change.rootUpsertKeys ?? []);
  const rootDeleteKeys = uniqueStrings(change.rootDeleteKeys ?? []);
  const rootKeys = uniqueStrings(rootUpsertKeys, rootDeleteKeys);
  const pluginStorageUpsertKeys = uniqueStrings(
    change.pluginStorageUpsertKeys ?? [],
  );
  const pluginStorageDeleteKeys = uniqueStrings(
    change.pluginStorageDeleteKeys ?? [],
  );

  const personaChanged = rootKeys.some((key) => PERSONA_ROOT_KEYS.has(key));
  const modulesChanged =
    change.modulesChanged || rootKeys.some((key) => MODULE_ROOT_KEYS.has(key));
  const presetsChanged =
    change.presetsChanged || rootKeys.some((key) => PRESET_ROOT_KEYS.has(key));
  const deferredKeys = rootKeys.filter(
    (key) => getSqlDeferredDomain(key) !== null && !PRESET_ROOT_KEYS.has(key),
  );
  const regularUpsertKeys = rootUpsertKeys.filter(
    (key) =>
      !EXCLUDED_SETTINGS_KEYS.has(key) &&
      !PRESET_ROOT_KEYS.has(key) &&
      getSqlDeferredDomain(key) === null &&
      isDeferredSettingLoaded(key),
  );
  const regularDeleteKeys = rootDeleteKeys.filter(
    (key) =>
      !EXCLUDED_SETTINGS_KEYS.has(key) &&
      !PRESET_ROOT_KEYS.has(key) &&
      getSqlDeferredDomain(key) === null &&
      isDeferredSettingLoaded(key),
  );

  if (
    change.rootChanged &&
    rootKeys.length === 0 &&
    !personaChanged &&
    !modulesChanged &&
    !presetsChanged
  ) {
    await applyFullResync(storage);
    return;
  }

  const rootValues = await loadSettingValues(storage, regularUpsertKeys);
  for (const [key, value] of rootValues) {
    applyRemoteSettingKey(key, value, value !== undefined);
  }

  for (const key of regularDeleteKeys) {
    applyRemoteSettingKey(key, undefined, false);
  }

  await refreshLoadedDeferredSettings(deferredKeys);

  if (change.pluginStorageCleared) {
    applyRemotePluginCustomStorageClear();
  }

  for (const key of pluginStorageDeleteKeys) {
    applyRemotePluginCustomStorageDelete(key);
  }

  for (let offset = 0; offset < pluginStorageUpsertKeys.length; offset += 4) {
    const end = Math.min(pluginStorageUpsertKeys.length, offset + 4);
    const promises: Promise<void>[] = [];
    for (let i = offset; i < end; i++) {
      const key = pluginStorageUpsertKeys[i];
      promises.push(
        storage.pluginCustomStorage.get(key).then((value) => {
          if (value === undefined) {
            applyRemotePluginCustomStorageDelete(key);
          } else applyRemotePluginCustomStorageKey(key, value);
        }),
      );
    }
    await Promise.all(promises);
  }

  // Domain refreshes stay sequential so large persona/module/preset documents
  // are never decoded at the same time on low-memory Android devices.
  if (personaChanged) {
    notifyStorageChanged("persona");
    await refreshActivePersona();
  }
  if (modulesChanged) {
    notifyStorageChanged("module");
    await refreshModulesFromStorage();
  }
  if (presetsChanged) {
    notifyStorageChanged("preset");
    await refreshPresetsFromStorage();
  }

  if (
    change.pluginsChanged ||
    change.action === "plugin-toggle" ||
    rootKeys.includes("plugins")
  ) {
    notifyStorageChanged("plugin");
    const { loadPlugins } = await import("../plugins/plugins.svelte");
    await loadPlugins();
  }

  const characterIndexChanged =
    change.charactersChanged ?? characterIds.length > 0;
  if (characterIndexChanged) {
    await refreshCharacterList();
    if (
      activeCharacterState.id &&
      (characterIds.length === 0 ||
        characterIds.includes(activeCharacterState.id))
    ) {
      await refreshActiveCharacter(activeCharacterState.id);
    }
    // Remote deletions can remove characters/chats that local chat tabs are
    // still referencing; prune those tabs so activating one can never
    // deadlock the chat screen on its loading gate.
    await pruneInvalidChatTabs();
  }

  await flushPendingCharacterWrites();
  if (hasPendingCharacterWrites()) {
    throw new Error("Cannot refresh chats while local changes are pending");
  }

  const refreshableChatIds = chatIds.filter(
    (chatId) => !isLocalChatGenerationActive(chatId),
  );
  for (let offset = 0; offset < refreshableChatIds.length; offset += 2) {
    await Promise.all(
      refreshableChatIds
        .slice(offset, offset + 2)
        .map((chatId) =>
          chatId === activeCharacterState.activeChatId
            ? refreshActiveChat(chatId)
            : Promise.resolve(null),
        ),
    );
  }
}

async function applyModelJob(event: RealtimeModelJobEvent): Promise<void> {
  const job = event.job;
  if (!job?.chatId || job.recoverable === false) return;
  const ownClient = event.sourceClientId === getNodeClientSessionId();
  if (ownClient) {
    // The local stream pipeline usually delivers the result itself, but on
    // mobile the page can be suspended before that happens. The server-side
    // job finishing while we are hidden is the only reliable "response is
    // ready" signal in that case, so fire the completion alarm here.
    if (
      event.phase === "terminal" &&
      job.status === "done" &&
      document.visibilityState !== "visible"
    ) {
      void notifyChatResponse({
        chatId: job.chatId,
        // The SW records the server push under the job's generationId, so
        // the dedupe key must use that id — not the job id.
        dedupeKey: `model-job:${job.generationId || job.id || job.chatId}`,
      });
    }

    return;
  }
  const source = `model-job:${job.id ?? job.chatId}`;
  setRemoteChatGeneration(job.chatId, event.phase === "created", source);
  void recoverDurableModelJobs();
}

function applyGenerationState(event: RealtimeGenerationState): void {
  if (!event.chatId || !event.lifecycleId) return;
  if (event.sourceClientId === getNodeClientSessionId()) return;
  if (event.state === "aborted") {
    localGenerationController.cancel(event.chatId, event.lifecycleId);
  }

  setRemoteChatGeneration(
    event.chatId,
    event.state === "started",
    `lifecycle:${event.lifecycleId}`,
  );
  if (event.state === "finished") {
    void notifyChatResponse({
      chatId: event.chatId,
      dedupeKey: `remote:${event.lifecycleId}`,
    });
  }

  if (
    event.state === "failed" &&
    event.error &&
    !appSettings.inlayErrorResponse &&
    activeCharacterState.activeChatId === event.chatId
  ) {
    alertError(event.error);
  }
}

function applyReadyEvent(event: RealtimeReadyEvent): void {
  for (const generation of event.activeGenerations) {
    const started: RealtimeGenerationState = {
      ...generation,
      state: "started" satisfies GenerationLifecycleState,
    };
    applyGenerationState(started);
  }
}

export async function cancelNodeChatGeneration(
  chatId: string,
): Promise<boolean> {
  if (!isNodeServer || !chatId) return false;
  const response = await fetch("/api/realtime/generation-cancel", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "risu-auth": await getNodeServerProxyAuth(),
      "x-risu-client-id": getNodeClientSessionId(),
    },
    body: JSON.stringify({ chatId }),
  });
  if (!response.ok) return false;
  clearRemoteChatGeneration(chatId);
  return true;
}

async function dispatchEvent(
  storage: ISqlStorage,
  eventName: string,
  rawData: string,
  allowNodeFeatures: boolean,
): Promise<void> {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawData);
  } catch {
    return;
  }
  // The SSE/WebSocket boundary is untrusted: JSON.parse results are narrowed
  // against the shared event map instead of being cast blindly.
  // SSE/WebSocket 경계는 신뢰할 수 없으므로, JSON.parse 결과를 무분별하게
  // 캐스팅하지 않고 공유 이벤트 맵으로 좁힙니다.
  const frame = parseRealtimeEvent(eventName, parsedJson);
  if (frame === null) {
    // A malformed database delta has no deletion authority. Request a full
    // refresh instead of silently leaving the local client stale.
    // 잘못된 DB 델타는 삭제 권한이 없으므로, 무시해 로컬 상태를
    // 낡은 채로 두지 않고 전체 동기화를 요청합니다.
    if (eventName === "database-change") {
      databaseChangeQueue?.enqueue({
        action: "realtime-invalid-database-change",
        replaceAll: true,
        sourceClientId: null,
      });
    }

    return;
  }
  if (frame.event === "database-change") {
    const change: RealtimeDatabaseChangeEvent = frame.data;
    if (change.sourceClientId !== getNodeClientSessionId()) {
      databaseChangeQueue?.enqueue(change);
    }

    return;
  }
  if (frame.event === "illustration-progress") {
    // A saved image must not wait behind full chat hydration or the polling timer.
    void import("./illustration/illustrationApp")
      .then(({ refreshServerIllustration }) =>
        refreshServerIllustration(frame.data),
      )
      .catch((error) =>
        console.warn("Illustration progress refresh failed", error),
      );
    return;
  }
  if (frame.event === "local-backup-import-progress") {
    publishNodeBackupProgress(frame.data);
    return;
  }
  if (frame.event === "model-job") {
    if (allowNodeFeatures) await applyModelJob(frame.data);
  } else if (frame.event === "generation-state") {
    applyGenerationState(frame.data);
  } else if (frame.event === "ready") {
    setNodeRealtimeConnected(true);
    applyReadyEvent(frame.data);
  } else if (frame.event === "resync-required") {
    lastEventId = frame.data.latestEventId;
    databaseChangeQueue?.enqueue({
      action: "realtime-resync",
      replaceAll: true,
    });
  }
}

async function consumeEventStream(
  response: Response,
  storage: ISqlStorage,
  allowNodeFeatures: boolean,
): Promise<void> {
  if (!response.body) throw new Error("Realtime event stream has no body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true }).replaceAll("\r\n", "\n");
    let boundary = buffer.indexOf("\n\n");
    while (boundary >= 0) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      let eventName = "message";
      let frameEventId: number | null = null;
      const dataLines: string[] = [];
      for (const line of frame.split("\n")) {
        if (line.startsWith("id:")) {
          const parsed = Number(line.slice(3).trim());
          if (Number.isSafeInteger(parsed) && parsed >= 0) {
            frameEventId = parsed;
          }
        } else if (line.startsWith("event:")) eventName = line.slice(6).trim();
        else if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).trimStart());
        }
      }

      if (dataLines.length > 0) {
        await dispatchEvent(
          storage,
          eventName,
          dataLines.join("\n"),
          allowNodeFeatures,
        );
        if (frameEventId != null) lastEventId = frameEventId;
      }
      boundary = buffer.indexOf("\n\n");
    }
  }
}

function scheduleReconnect(
  storage: ISqlStorage,
  apiClient: NodeApiClient,
  allowNodeFeatures: boolean,
): void {
  if (!started || reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connect(storage, apiClient, allowNodeFeatures);
  }, 1000);
}

async function connect(
  storage: ISqlStorage,
  apiClient: NodeApiClient,
  allowNodeFeatures: boolean,
): Promise<void> {
  if (!started) return;
  streamController?.abort();
  const controller = new AbortController();
  streamController = controller;
  try {
    const auth = await getNodeServerProxyAuth();
    if (isTauri || isCapacitor) {
      await consumeNodeRealtimeWebSocket({
        apiClient,
        auth,
        clientId: getNodeClientSessionId(),
        lastEventId,
        signal: controller.signal,
        onFrame: async (frame) => {
          await dispatchEvent(
            storage,
            frame.event,
            JSON.stringify(frame.data ?? null),
            allowNodeFeatures,
          );
          if (Number.isSafeInteger(frame.id) && Number(frame.id) >= 0) {
            lastEventId = Number(frame.id);
          }
        },
      });
      return;
    }
    const headers: Record<string, string> = {
      "risu-auth": auth,
      "x-risu-client-id": getNodeClientSessionId(),
    };
    if (lastEventId != null) headers["last-event-id"] = String(lastEventId);
    const response = await apiClient.request("/api/realtime/events", {
      headers,
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Realtime event stream unavailable (${response.status})`);
    }

    await consumeEventStream(response, storage, allowNodeFeatures);
  } catch (error) {
    if (!controller.signal.aborted) {
      console.warn("[NodeRealtimeSync] connection lost", error);
    }
  } finally {
    setNodeRealtimeConnected(false);
    if (streamController === controller) streamController = null;
    if (!controller.signal.aborted) {
      scheduleReconnect(storage, apiClient, allowNodeFeatures);
    }
  }
}

export async function initNodeRealtimeSync(): Promise<void> {
  if (started) return;
  const storage = await getSqlStorage();
  if (storage.backendKind !== "node") return;
  const runtime = getActiveStorageRuntime();
  if (!runtime.nodeApiClient) return;
  const apiClient = runtime.nodeApiClient;
  const allowNodeFeatures = isNodeServer;
  databaseChangeQueue = new NodeRealtimeChangeQueue(
    (change) => applyDatabaseChange(storage, change),
    (error) =>
      console.error("[NodeRealtimeSync] database refresh failed", error),
  );
  started = true;
  window.addEventListener("online", () => {
    if (!streamController) void connect(storage, apiClient, allowNodeFeatures);
  });
  void connect(storage, apiClient, allowNodeFeatures);
}
