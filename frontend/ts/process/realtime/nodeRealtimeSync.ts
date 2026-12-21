import { alertError } from "../../gui/alert";
import { chatTabsStore } from "../../chat/chatTabs.svelte";
import { changeLanguage } from "../../../lang";
import { notifyChatResponse } from "../../chat/chatNotifications";
import { applyStartupAppearance } from "../../bootstrap/appAppearance";
import { loadInitialData } from "../../bootstrap/loadInitialData";
import { initPresetDomain } from "../../bootstrap/presetStartup";
import { initRuntimeSettings } from "../../bootstrap/runtimeSettings";
import { isCapacitor, isNodeServer, isTauri } from "../../core/platform";
import {
  installStartupData,
  loadCharacterSummaries,
} from "../../storage/database/databaseLifecycle";
import { getSqlStorage } from "../../storage/sql/sqlStorageFactory";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { getNodeServerProxyAuth } from "../../storage/files/nodeStorage";
import {
  activeSelection,
  clearActiveSelection,
  selectCharacter,
} from "src/ts/storage/sql/activeSelection.svelte";
import {
  notifySettingChanged,
  notifyStorageChanged,
  notifyStorageChangedAsync,
} from "../../storage/sql/storageEvents.svelte";
import {
  PRESET_STORE_SETTING_KEYS,
  SETTINGS_STORE_EXCLUDED_KEYS,
} from "../../storage/sql/sqlDeferredSettings";
import { recoverDurableModelJobs } from "./modelJobRecovery";
import { localGenerationController } from "../chat/generationCancellation";
import { getNodeClientSessionId } from "../../network/nodeClientSession";
import type { NodeApiClient } from "@risuai/storage-remote/nodeApiClient";
import { getActiveStorageRuntime } from "../../storage/runtime/activeStorageRuntime";
import {
  clearRemoteChatGeneration,
  isLocalChatGenerationActive,
  setRemoteChatGeneration,
} from "../chat/runtimeState";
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
  type RealtimeEventFrame,
  type RealtimeEventMap,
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

  const sql = await getSqlStorage();
  const characterIds = new Set<string>();
  for (const tab of openTabs) {
    if (tab.characterId) characterIds.add(tab.characterId);
  }

  const validTargets = new Set<string>();
  await Promise.all(
    [...characterIds].map(async (chaId) => {
      try {
        const chats = await sql.chat.list(chaId, { offset: 0, limit: 1000 });
        for (const chat of chats) {
          if (chat.id) validTargets.add(`${chaId}\u0000${chat.id}`);
        }
      } catch {
        // Character may have been deleted concurrently; skip its chats.
      }
    }),
  );

  chatTabsStore.pruneInvalidTargets((characterId, chatId) =>
    validTargets.has(`${characterId}\u0000${chatId}`),
  );
}

async function applyFullResync(storage: ISqlStorage): Promise<void> {
  const selectedCharacterId = activeSelection.chaId;
  const selectedChatId = activeSelection.chatId;
  const startup = await loadInitialData(storage);
  if (!startup.initialized) {
    throw new Error("Cannot resync from an empty remote database");
  }

  await installStartupData(startup, storage);
  await pruneInvalidChatTabs();
  await initPresetDomain(storage);
  if (startup.settings.language) {
    await changeLanguage(startup.settings.language);
  }
  await initRuntimeSettings(storage);

  void applyStartupAppearance();

  const { selectedCharID } = await import("../../core/stores.svelte");
  let selectedIndex = -1;
  if (selectedCharacterId) {
    const summaries = await loadCharacterSummaries(storage);
    selectedIndex = summaries.findIndex(
      (character) => character.chaId === selectedCharacterId,
    );
  }
  if (selectedIndex >= 0 && selectedCharacterId) {
    let chatIdToSelect: string | null = null;
    if (selectedChatId) {
      try {
        await storage.chat.read(selectedChatId, "id");
        chatIdToSelect = selectedChatId;
      } catch {
        chatIdToSelect = null;
      }
    }
    selectCharacter(selectedCharacterId, chatIdToSelect);
    selectedCharID.set(selectedIndex);
  } else {
    selectedCharID.set(-1);
    clearActiveSelection();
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

type ChangeAnalysis = {
  characterIds: string[];
  chatIds: string[];
  rootKeys: string[];
  pluginStorageUpsertKeys: string[];
  pluginStorageDeleteKeys: string[];
  personaChanged: boolean;
  modulesChanged: boolean;
  presetsChanged: boolean;
  settingKeysToNotify: string[];
};

/**
 * Extracts normalized identifiers and domain flags from a database change.
 * 데이터베이스 변경에서 정규화된 식별자와 도메인 플래그를 추출합니다.
 *
 * @param change - Incoming database change event. 수신된 데이터베이스 변경 이벤트입니다.
 * @returns Analyzed change fields. 분석된 변경 필드입니다.
 */
function analyzeDatabaseChange(change: DatabaseChangeEvent): ChangeAnalysis {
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
    Boolean(change.modulesChanged) ||
    rootKeys.some((key) => MODULE_ROOT_KEYS.has(key));
  const presetsChanged =
    Boolean(change.presetsChanged) ||
    rootKeys.some((key) => PRESET_ROOT_KEYS.has(key));
  const settingKeysToNotify = rootKeys.filter(
    (key) => !EXCLUDED_SETTINGS_KEYS.has(key) && !PRESET_ROOT_KEYS.has(key),
  );
  return {
    characterIds,
    chatIds,
    rootKeys,
    pluginStorageUpsertKeys,
    pluginStorageDeleteKeys,
    personaChanged,
    modulesChanged,
    presetsChanged,
    settingKeysToNotify,
  };
}

/**
 * Determines whether a root-only database change requires a full resync.
 * 루트 전용 데이터베이스 변경에 전체 재동기화가 필요한지 판단합니다.
 *
 * @param change - Incoming database change event. 수신된 데이터베이스 변경 이벤트입니다.
 * @param analysis - Analyzed change fields. 분석된 변경 필드입니다.
 * @returns True when a full resync is required. 전체 재동기화가 필요하면 true입니다.
 */
function needsFullResync(
  change: DatabaseChangeEvent,
  analysis: ChangeAnalysis,
): boolean {
  return (
    Boolean(change.rootChanged) &&
    analysis.rootKeys.length === 0 &&
    !analysis.personaChanged &&
    !analysis.modulesChanged &&
    !analysis.presetsChanged
  );
}

/**
 * Emits setting and plugin-storage invalidation notifications.
 * 설정 및 플러그인 저장소 무효화 알림을 발생시킵니다.
 *
 * @param change - Incoming database change event. 수신된 데이터베이스 변경 이벤트입니다.
 * @param analysis - Analyzed change fields. 분석된 변경 필드입니다.
 */
function notifySettingsAndStorage(
  change: DatabaseChangeEvent,
  analysis: ChangeAnalysis,
): void {
  if (analysis.settingKeysToNotify.length > 0) {
    notifySettingChanged(...analysis.settingKeysToNotify);
  }
  if (
    change.pluginStorageCleared ||
    analysis.pluginStorageDeleteKeys.length > 0 ||
    analysis.pluginStorageUpsertKeys.length > 0
  ) {
    notifyStorageChanged("pluginCustomStorage");
  }
}

/**
 * Refreshes persona, module, and preset domains sequentially.
 * 페르소나, 모듈, 프리셋 도메인을 순차적으로 새로고침합니다.
 *
 * @param analysis - Analyzed change fields. 분석된 변경 필드입니다.
 */
async function refreshDomains(analysis: ChangeAnalysis): Promise<void> {
  // Domain refreshes stay sequential so large persona/module/preset documents
  // are never decoded at the same time on low-memory Android devices.
  if (analysis.personaChanged) {
    await notifyStorageChangedAsync("persona");
  }
  if (analysis.modulesChanged) {
    await notifyStorageChangedAsync("module");
  }
  if (analysis.presetsChanged) {
    await notifyStorageChangedAsync("preset");
  }
}

/**
 * Reloads plugins when a plugin-related change arrives.
 * 플러그인 관련 변경이 도착하면 플러그인을 다시 불러옵니다.
 *
 * @param change - Incoming database change event. 수신된 데이터베이스 변경 이벤트입니다.
 * @param analysis - Analyzed change fields. 분석된 변경 필드입니다.
 */
async function refreshPlugins(
  change: DatabaseChangeEvent,
  analysis: ChangeAnalysis,
): Promise<void> {
  if (
    !change.pluginsChanged &&
    change.action !== "plugin-toggle" &&
    !analysis.rootKeys.includes("plugins")
  ) {
    return;
  }
  notifyStorageChanged("plugin");
  const { loadPlugins } = await import("../../plugins/plugins.svelte");
  await loadPlugins();
}

/**
 * Refreshes character summaries when the character index changed.
 * 캐릭터 인덱스가 변경되면 캐릭터 요약을 새로고침합니다.
 *
 * @param change - Incoming database change event. 수신된 데이터베이스 변경 이벤트입니다.
 * @param analysis - Analyzed change fields. 분석된 변경 필드입니다.
 */
async function refreshCharacters(
  change: DatabaseChangeEvent,
  analysis: ChangeAnalysis,
): Promise<void> {
  const characterIndexChanged =
    change.charactersChanged ?? analysis.characterIds.length > 0;
  if (!characterIndexChanged) return;
  await notifyStorageChangedAsync("character");
  // Remote deletions can remove characters/chats that local chat tabs are
  // still referencing; prune those tabs so activating one can never
  // deadlock the chat screen on its loading gate.
  await pruneInvalidChatTabs();
}

/**
 * Refreshes chat views for affected chats that are not generating locally.
 * 로컬에서 생성 중이 아닌 영향을 받은 채팅 뷰를 새로고침합니다.
 *
 * @param analysis - Analyzed change fields. 분석된 변경 필드입니다.
 */
async function refreshChats(analysis: ChangeAnalysis): Promise<void> {
  const refreshableChatIds = analysis.chatIds.filter(
    (chatId) => !isLocalChatGenerationActive(chatId),
  );
  if (refreshableChatIds.length === 0) return;
  await notifyStorageChangedAsync("chat");
  const activeChatId = activeSelection.chatId;
  if (activeChatId && refreshableChatIds.includes(activeChatId)) {
    await notifyStorageChangedAsync("message");
  }
}

async function applyDatabaseChange(
  storage: ISqlStorage,
  change: DatabaseChangeEvent,
): Promise<void> {
  if (change.replaceAll) {
    await applyFullResync(storage);
    return;
  }
  const analysis = analyzeDatabaseChange(change);
  if (needsFullResync(change, analysis)) {
    await applyFullResync(storage);
    return;
  }
  notifySettingsAndStorage(change, analysis);
  await refreshDomains(analysis);
  await refreshPlugins(change, analysis);
  await refreshCharacters(change, analysis);
  await refreshChats(analysis);
}

/**
 * Alerts the user when their own remote job finishes while the page is hidden.
 * 페이지가 숨겨진 동안 자신의 원격 작업이 완료되면 사용자에게 알립니다.
 *
 * @param event - Realtime model job event. 실시간 모델 작업 이벤트입니다.
 * @param job - Job summary from the event. 이벤트의 작업 요약입니다.
 * @param chatId - Target chat identifier. 대상 채팅 식별자입니다.
 */
function notifyOwnModelJobTerminal(
  event: RealtimeModelJobEvent,
  job: NonNullable<RealtimeModelJobEvent["job"]>,
  chatId: string,
): void {
  if (
    event.phase !== "terminal" ||
    job.status !== "done" ||
    document.visibilityState === "visible"
  ) {
    return;
  }
  void notifyChatResponse({
    chatId,
    // The SW records the server push under the job's generationId, so
    // the dedupe key must use that id — not the job id.
    dedupeKey: `model-job:${job.generationId || job.id || chatId}`,
  });
}

function applyModelJob(event: RealtimeModelJobEvent): void {
  const job = event.job;
  if (!job?.chatId || job.recoverable === false) return;
  const chatId = job.chatId;
  if (event.sourceClientId === getNodeClientSessionId()) {
    // The local stream pipeline usually delivers the result itself, but on
    // mobile the page can be suspended before that happens. The server-side
    // job finishing while we are hidden is the only reliable "response is
    // ready" signal in that case, so fire the completion alarm here.
    notifyOwnModelJobTerminal(event, job, chatId);
    return;
  }
  const source = `model-job:${job.id ?? chatId}`;
  setRemoteChatGeneration(chatId, event.phase === "created", source);
  void recoverDurableModelJobs();
}

function applyGenerationState(
  event: RealtimeGenerationState,
  inlayErrorResponse: boolean,
): void {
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
    !inlayErrorResponse &&
    activeSelection.chatId === event.chatId
  ) {
    void alertError(event.error);
  }
}

function applyReadyEvent(
  event: RealtimeReadyEvent,
  inlayErrorResponse: boolean,
): void {
  for (const generation of event.activeGenerations) {
    const started: RealtimeGenerationState = {
      ...generation,
      state: "started" satisfies GenerationLifecycleState,
    };
    applyGenerationState(started, inlayErrorResponse);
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

type JsonParseResult =
  | { ok: true; value: unknown }
  | { ok: false };

/**
 * Parses raw SSE data text into an unknown JSON value.
 * 원본 SSE 데이터 텍스트를 unknown JSON 값으로 해석합니다.
 *
 * @param rawData - Raw JSON text. 원본 JSON 텍스트입니다.
 * @returns Parse result with success flag. 성공 플래그가 포함된 파싱 결과입니다.
 */
function parseRawJson(rawData: string): JsonParseResult {
  try {
    const value: unknown = JSON.parse(rawData);
    return { ok: true, value };
  } catch {
    return { ok: false };
  }
}

/**
 * Enqueues a full resync request for a malformed database delta.
 * 잘못된 데이터베이스 델타에 대해 전체 재동기화 요청을 큐에 넣습니다.
 */
function enqueueInvalidDatabaseChange(): void {
  databaseChangeQueue?.enqueue({
    action: "realtime-invalid-database-change",
    replaceAll: true,
    sourceClientId: null,
  });
}

/**
 * Handles a validated database-change event.
 * 검증된 database-change 이벤트를 처리합니다.
 *
 * @param change - Validated database change payload. 검증된 데이터베이스 변경 페이로드입니다.
 */
function handleDatabaseChangeEvent(change: DatabaseChangeEvent): void {
  if (change.sourceClientId === getNodeClientSessionId()) return;
  databaseChangeQueue?.enqueue(change);
}

/**
 * Handles an illustration progress event by lazily refreshing the illustration.
 * 삽화 진행 이벤트를 처리하여 삽화를 지연 새로고침합니다.
 *
 * @param data - Validated illustration progress payload. 검증된 삽화 진행 페이로드입니다.
 */
function handleIllustrationProgress(
  data: RealtimeEventMap["illustration-progress"],
): void {
  // A saved image must not wait behind full chat hydration or the polling timer.
  void import("../illustration/illustrationApp")
    .then(({ refreshServerIllustration }) => refreshServerIllustration(data))
    .catch((error) =>
      console.warn("Illustration progress refresh failed", error),
    );
}

/**
 * Handles a generation-state event using the current setting.
 * 현재 설정을 사용하여 generation-state 이벤트를 처리합니다.
 *
 * @param storage - SQL storage for reading settings. 설정을 읽을 SQL 저장소입니다.
 * @param data - Validated generation state payload. 검증된 생성 상태 페이로드입니다.
 */
async function handleGenerationStateEvent(
  storage: ISqlStorage,
  data: RealtimeGenerationState,
): Promise<void> {
  const inlayErrorResponse =
    (await storage.setting.get("inlayErrorResponse")) ?? false;
  applyGenerationState(data, inlayErrorResponse);
}

/**
 * Handles a ready event by updating connection status and active generations.
 * ready 이벤트를 처리하여 연결 상태와 활성 생성을 갱신합니다.
 *
 * @param storage - SQL storage for reading settings. 설정을 읽을 SQL 저장소입니다.
 * @param data - Validated ready payload. 검증된 ready 페이로드입니다.
 */
async function handleReadyEvent(
  storage: ISqlStorage,
  data: RealtimeReadyEvent,
): Promise<void> {
  setNodeRealtimeConnected(true);
  const inlayErrorResponse =
    (await storage.setting.get("inlayErrorResponse")) ?? false;
  applyReadyEvent(data, inlayErrorResponse);
}

/**
 * Handles a resync-required event by updating the cursor and queueing a resync.
 * resync-required 이벤트를 처리하여 커서를 갱신하고 재동기화를 큐에 넣습니다.
 *
 * @param data - Validated resync payload. 검증된 재동기화 페이로드입니다.
 */
function handleResyncRequiredEvent(
  data: RealtimeEventMap["resync-required"],
): void {
  lastEventId = data.latestEventId;
  databaseChangeQueue?.enqueue({
    action: "realtime-resync",
    replaceAll: true,
  });
}

/**
 * Dispatches a validated realtime event frame to its handler.
 * 검증된 실시간 이벤트 프레임을 해당 핸들러로 전달합니다.
 *
 * @param storage - SQL storage context. SQL 저장소 컨텍스트입니다.
 * @param frame - Validated event frame. 검증된 이벤트 프레임입니다.
 * @param allowNodeFeatures - Whether node-only events are enabled. 노드 전용 이벤트 활성화 여부입니다.
 */
async function dispatchParsedFrame(
  storage: ISqlStorage,
  frame: RealtimeEventFrame,
  allowNodeFeatures: boolean,
): Promise<void> {
  switch (frame.event) {
    case "database-change":
      handleDatabaseChangeEvent(frame.data);
      return;
    case "illustration-progress":
      handleIllustrationProgress(frame.data);
      return;
    case "local-backup-import-progress":
      publishNodeBackupProgress(frame.data);
      return;
    case "model-job":
      if (allowNodeFeatures) applyModelJob(frame.data);
      return;
    case "generation-state":
      await handleGenerationStateEvent(storage, frame.data);
      return;
    case "ready":
      await handleReadyEvent(storage, frame.data);
      return;
    case "resync-required":
      handleResyncRequiredEvent(frame.data);
      return;
  }
}

async function dispatchEvent(
  storage: ISqlStorage,
  eventName: string,
  rawData: string,
  allowNodeFeatures: boolean,
): Promise<void> {
  const parsed = parseRawJson(rawData);
  if (!parsed.ok) return;
  // The SSE/WebSocket boundary is untrusted: JSON.parse results are narrowed
  // against the shared event map instead of being cast blindly.
  // SSE/WebSocket 경계는 신뢰할 수 없으므로, JSON.parse 결과를 무분별하게
  // 캐스팅하지 않고 공유 이벤트 맵으로 좁힙니다.
  const frame = parseRealtimeEvent(eventName, parsed.value);
  if (frame === null) {
    // A malformed database delta has no deletion authority. Request a full
    // refresh instead of silently leaving the local client stale.
    // 잘못된 DB 델타는 삭제 권한이 없으므로, 무시해 로컬 상태를
    // 낡은 채로 두지 않고 전체 동기화를 요청합니다.
    if (eventName === "database-change") enqueueInvalidDatabaseChange();
    return;
  }
  await dispatchParsedFrame(storage, frame, allowNodeFeatures);
}

type SseFrame = {
  eventName: string;
  eventId: number | null;
  data: string | null;
};

/**
 * Parses one SSE frame block into its event name, id, and data.
 * SSE 프레임 블록 하나를 이벤트 이름, ID, 데이터로 해석합니다.
 *
 * @param frameText - Raw SSE frame text. 원본 SSE 프레임 텍스트입니다.
 * @returns Parsed SSE frame fields. 해석된 SSE 프레임 필드입니다.
 */
function parseSseFrame(frameText: string): SseFrame {
  let eventName = "message";
  let eventId: number | null = null;
  const dataLines: string[] = [];
  for (const line of frameText.split("\n")) {
    if (line.startsWith("id:")) {
      const parsed = Number(line.slice(3).trim());
      if (Number.isSafeInteger(parsed) && parsed >= 0) eventId = parsed;
    } else if (line.startsWith("event:")) {
      eventName = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trimStart());
    }
  }
  return {
    eventName,
    eventId,
    data: dataLines.length > 0 ? dataLines.join("\n") : null,
  };
}

/**
 * Dispatches one parsed SSE frame and returns its replay cursor update.
 * 해석된 SSE 프레임 하나를 전달하고 재생 커서 갱신 값을 반환합니다.
 *
 * @param storage - SQL storage context. SQL 저장소 컨텍스트입니다.
 * @param frame - Parsed SSE frame. 해석된 SSE 프레임입니다.
 * @param allowNodeFeatures - Whether node-only events are enabled. 노드 전용 이벤트 활성화 여부입니다.
 * @returns Event id to store, or null when unchanged. 저장할 이벤트 ID 또는 변경 없으면 null입니다.
 */
async function processSseFrame(
  storage: ISqlStorage,
  frame: SseFrame,
  allowNodeFeatures: boolean,
): Promise<number | null> {
  if (frame.data === null) return null;
  await dispatchEvent(
    storage,
    frame.eventName,
    frame.data,
    allowNodeFeatures,
  );
  return frame.eventId;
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

  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true }).replaceAll("\r\n", "\n");
    let boundary = buffer.indexOf("\n\n");
    while (boundary >= 0) {
      const frame = parseSseFrame(buffer.slice(0, boundary));
      buffer = buffer.slice(boundary + 2);
      const eventId = await processSseFrame(
        storage,
        frame,
        allowNodeFeatures,
      );
      if (eventId !== null) lastEventId = eventId;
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

/**
 * Connects the realtime event stream over the native WebSocket transport.
 * 네이티브 WebSocket 전송을 통해 실시간 이벤트 스트림에 연결합니다.
 *
 * @param storage - SQL storage context. SQL 저장소 컨텍스트입니다.
 * @param apiClient - Node API client. 노드 API 클라이언트입니다.
 * @param allowNodeFeatures - Whether node-only events are enabled. 노드 전용 이벤트 활성화 여부입니다.
 * @param signal - Abort signal for the connection. 연결용 중단 신호입니다.
 */
async function connectViaWebSocket(
  storage: ISqlStorage,
  apiClient: NodeApiClient,
  allowNodeFeatures: boolean,
  signal: AbortSignal,
): Promise<void> {
  await consumeNodeRealtimeWebSocket({
    apiClient,
    auth: await getNodeServerProxyAuth(),
    clientId: getNodeClientSessionId(),
    lastEventId,
    signal,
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
}

/**
 * Connects the realtime event stream over the SSE fetch transport.
 * SSE fetch 전송을 통해 실시간 이벤트 스트림에 연결합니다.
 *
 * @param storage - SQL storage context. SQL 저장소 컨텍스트입니다.
 * @param apiClient - Node API client. 노드 API 클라이언트입니다.
 * @param allowNodeFeatures - Whether node-only events are enabled. 노드 전용 이벤트 활성화 여부입니다.
 * @param signal - Abort signal for the connection. 연결용 중단 신호입니다.
 */
async function connectViaSse(
  storage: ISqlStorage,
  apiClient: NodeApiClient,
  allowNodeFeatures: boolean,
  signal: AbortSignal,
): Promise<void> {
  const auth = await getNodeServerProxyAuth();
  const headers: Record<string, string> = {
    "risu-auth": auth,
    "x-risu-client-id": getNodeClientSessionId(),
  };
  if (lastEventId != null) headers["last-event-id"] = String(lastEventId);
  const response = await apiClient.request("/api/realtime/events", {
    headers,
    cache: "no-store",
    signal,
  });
  if (!response.ok) {
    throw new Error(`Realtime event stream unavailable (${response.status})`);
  }
  await consumeEventStream(response, storage, allowNodeFeatures);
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
    if (isTauri || isCapacitor) {
      await connectViaWebSocket(
        storage,
        apiClient,
        allowNodeFeatures,
        controller.signal,
      );
      return;
    }
    await connectViaSse(
      storage,
      apiClient,
      allowNodeFeatures,
      controller.signal,
    );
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
