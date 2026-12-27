import { get } from "svelte/store";
import { configureSync, getConsoleSink } from "@logtape/logtape";
import { alertError, alertTOS } from "../gui/alert";
import { changeLanguage, isLocale, resolveLocale } from "../../lang";
import { installStartupData } from "../storage/database/databaseLifecycle";
import { loadInitialData, type InitialData } from "./loadInitialData";
import { forageStorage } from "../core/globalApi.svelte";
import { registerModelDynamic } from "../model/modellist";
import { isCapacitor, isNodeServer, isTauri, isTauriLinux } from "../core/platform";
import { setLinuxWindowDecorationPreference } from "../desktop/linuxWindowIntegration";
import { initNodeRealtimeSync } from "../process/realtime/nodeRealtimeSync";
import { initDurableModelJobRecovery } from "../process/realtime/modelJobRecovery";
import { syncChatResponsePush } from "../network/pushSubscriptions";
import { checkRisuUpdate } from "../core/update";
import { startObserveDom } from "../gui/observer.svelte";
import {
  LoadingStatusState,
  botMakerMode,
  appShellReady,
  selectedCharID,
  startupPhase,
} from "../core/stores.svelte";
import { prepareAndroidCharacterThumbnails } from "./androidThumbnails";
import { applyStartupAppearance } from "./appAppearance";
import { cleanChunks } from "./assetCleanup";
import { checkNewFormat, assignIds } from "./formatChecks";
import { migrateLegacyDataIfNeeded } from "./legacyMigration";
import { initPresetDomain } from "./presetStartup";
import { initRuntimeSettings } from "./runtimeSettings";
import { createShellRevealer } from "./shellReveal";
import { startServiceWorker } from "./serviceWorker";
import {
  initSqlStorageOrGate,
  reportNodeSqlConfigured,
} from "./sqlStartupGate";
import {
  persistStorageIfStandalone,
  updateErrorHandling,
  warnNightlyIfNeeded,
} from "./startupUiChecks";
import {
  createRemoteNodeApiClient,
  type NodeApiClient,
} from "../storage/runtime/nodeApiClient";
import {
  StorageProfileFactory,
  StorageProfileRepository,
  type StorageProfile,
} from "../storage/runtime/storageProfile";
import {
  ActiveStorageRuntime,
  installActiveStorageRuntime,
} from "../storage/runtime/activeStorageRuntime";
import {
  describeStorageStartupError,
  openStartupStorageFailureGate,
} from "../storage/runtime/storageProfileGate";
import { getSafeNavigatorLanguage } from "../util/locale";

import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import type { State } from "@risuai/storage-core/sqlStorage";
import type { SettingFields } from "@risuai/protocol/domain/setting.ts";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import { getCurrentStorageProfilePlatform } from "../storage/runtime/storageProfileConnection";
import { NodeStorage } from "../storage/files/nodeStorage";
import { androidDiagnosticCheckpoint } from "../android/androidCrashDiagnostics";
import { listen } from "@tauri-apps/api/event";
import { enqueueFiles } from "../character/cards/import";

type BootstrapStorageProfile = {
  profile: StorageProfile;
  initialState?: State;
};

type StartupSettings = Partial<
  Pick<
    SettingFields,
    | "linuxWindowDecoration"
    | "language"
    | "botSettingAtStart"
    | "didFirstSetup"
    | "lowSpecMode"
  >
>;

/**
 * Reads a Vite environment variable as a trimmed non-empty string.
 * Vite 환경 변수를 공백이 제거된 비어 있지 않은 문자열로 읽음.
 *
 * @param key - Environment variable key. 환경 변수 키.
 * @returns The trimmed value, or `undefined` when absent/blank.
 *   공백 제거된 값, 없거나 비어 있으면 `undefined`.
 */
function readEnvTrimmed(key: string): string | undefined {
  const value: unknown = import.meta.env[key];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

/**
 * Checks whether the Android E2E build flag is enabled.
 * Android E2E 빌드 플래그가 활성화되었는지 확인함.
 */
function isAndroidE2e(): boolean {
  const value: unknown = import.meta.env.VITE_ANDROID_E2E;
  return value === "TRUE";
}

/**
 * Resolves the storage profile for an Android E2E remote run.
 * Android E2E 원격 실행에 대한 저장소 프로필을 해석함.
 */
function resolveE2eStorageProfile(): BootstrapStorageProfile | null {
  if (!isAndroidE2e()) return null;
  const androidE2eRemoteUrl = readEnvTrimmed("VITE_ANDROID_E2E_REMOTE_URL") ?? "";
  if (!androidE2eRemoteUrl) return null;
  return {
    profile: StorageProfileFactory.remote(androidE2eRemoteUrl, {
      allowInsecureHttp: true,
      platform: getCurrentStorageProfilePlatform(),
      pageProtocol: globalThis.location.protocol,
    }),
  };
}

/**
 * Resolves the default (non-E2E, non-Node) storage profile, probing local
 * SQL state to decide whether existing data should be adopted.
 * 기본(비-E2E, 비-노드) 저장소 프로필을 해석하며, 기존 데이터를 채택할
 *지 판정하기 위해 로컬 SQL 상태를 조사함.
 */
async function resolveDefaultStorageProfile(
  onProfileDetected?: (profile: StorageProfile) => void,
): Promise<BootstrapStorageProfile> {
  const profiles = StorageProfileRepository.default();
  const stored = profiles.load();
  if (stored) {
    // Record the saved profile before any validation or network probe so
    // failures always route remote clients to the recovery screen.
    // 검증 또는 네트워크 프로브 전에 저장된 프로필을 기록해 실패 시 항상
    // 원격 클라이언트가 복구 화면으로 이동하도록 함.
    onProfileDetected?.(stored);
    if (stored.mode === "remote") {
      return {
        profile: StorageProfileFactory.remote(stored.baseUrl, {
          allowInsecureHttp: stored.allowInsecureHttp,
          platform: getCurrentStorageProfilePlatform(),
          pageProtocol: globalThis.location.protocol,
        }),
      };
    }

    return { profile: stored };
  }
  const local = StorageProfileFactory.local();
  await forageStorage.Init({ profile: local });
  const localSql = await getSqlStorage();
  const initialized = await localSql.init();
  if (!initialized) {
    profiles.save(local);
    return { profile: local };
  }
  const state = await localSql.getState();
  const hasExistingData =
    state.initialized || (await forageStorage.hasStoredData());
  if (hasExistingData) {
    profiles.save(local);
    return { profile: local, initialState: state };
  }
  // Fresh install: default to local storage and let the welcome UI offer
  // connecting a self-hosted server instead of a blocking pre-welcome gate.
  // The profile is not persisted until onboarding finishes so a refresh
  // retries the same decision path.
  return { profile: local, initialState: state };
}

async function resolveBootstrapStorageProfile(
  onProfileDetected?: (profile: StorageProfile) => void,
): Promise<BootstrapStorageProfile | null> {
  await androidDiagnosticCheckpoint("startup:storage-profile");
  const e2eProfile = resolveE2eStorageProfile();
  if (e2eProfile) {
    onProfileDetected?.(e2eProfile.profile);
    return e2eProfile;
  }

  if (isNodeServer) {
    const nodeProfile = StorageProfileFactory.remote(location.origin, {
      allowInsecureHttp: location.protocol === "http:",
      platform: getCurrentStorageProfilePlatform(),
      pageProtocol: globalThis.location.protocol,
    });
    onProfileDetected?.(nodeProfile);
    return { profile: nodeProfile };
  }

  return resolveDefaultStorageProfile(onProfileDetected);
}

/**
 * Configures the LogTape console sink used across the whole app.
 * 앱 전체에서 사용하는 LogTape 콘솔 싱크를 구성함.
 */
function configureStartupLogging(): void {
  // LogTape: console sink only. WebView console output is forwarded to
  // logcat, so `adb logcat | grep haejeok` shows every record.
  configureSync({
    sinks: { console: getConsoleSink() },
    loggers: [
      {
        category: ["haejeok"],
        sinks: ["console"],
        lowestLevel: import.meta.env.DEV ? "debug" : "info",
      },
    ],
  });
}

/**
 * Creates the remote node API client when the resolved profile is remote.
 * 해석된 프로필이 원격일 때 원격 노드 API 클라이언트를 생성함.
 */
async function createNodeApiClientIfNeeded(
  storageProfile: StorageProfile,
): Promise<NodeApiClient | null> {
  if (storageProfile.mode !== "remote") return null;
  const nodeApiClient = await createRemoteNodeApiClient(
    storageProfile,
    getCurrentStorageProfilePlatform(),
  );
  await nodeApiClient.getCapabilities();
  return nodeApiClient;
}

/**
 * Connects the node asset storage with the E2E remote password when the
 * Android E2E flag supplies one.
 * Android E2E 플래그가 원격 비밀번호를 제공하면 노드 에셋 저장소에
 * 비밀번호로 연결함.
 */
async function connectE2eNodePassword(): Promise<void> {
  if (!isAndroidE2e()) return;
  const password: unknown = import.meta.env.VITE_ANDROID_E2E_REMOTE_PASSWORD;
  if (typeof password !== "string" || password === "") return;
  if (!(forageStorage.realStorage instanceof NodeStorage)) return;
  await forageStorage.realStorage.connectWithPassword(password);
}

/**
 * Loads the initial startup domains, migrating legacy data first when the
 * database starts uninitialized.
 * 데이터베이스가 미초기화 상태로 시작하면 레거시 데이터를 먼저 마이그레이션한
 * 뒤 초기 시작 도메인을 로드함.
 */
async function loadStartupDomains(
  storage: ISqlStorage,
  initialState?: State,
): Promise<InitialData> {
  await androidDiagnosticCheckpoint("startup:sql-domains");
  let startup = await loadInitialData(storage, initialState);

  if (!startup.initialized) {
    await androidDiagnosticCheckpoint("startup:legacy-migration");
    const migrated = await migrateLegacyDataIfNeeded(storage);
    if (migrated) {
      LoadingStatusState.text = "Loading Database...";
      startup = await loadInitialData(storage);
    }
  }
  return startup;
}

/**
 * Syncs the native window decoration preference on Wayland Linux.
 * Wayland Linux에서 네이티브 창 데코레이션 설정을 동기화함.
 */
async function applyLinuxWindowDecoration(
  startupSettings: StartupSettings,
): Promise<void> {
  if (!isTauriLinux) return;
  await setLinuxWindowDecorationPreference(
    startupSettings.linuxWindowDecoration ?? "ssd",
  ).catch((error: unknown) => {
    console.warn(
      "[Linux Wayland] Failed to sync the native decoration preference:",
      error,
    );
  });
}

/**
 * Detects an auxiliary chat workspace window from the URL parameters.
 * URL 매개변수에서 보조 채팅 워크스페이스 창을 감지함.
 */
function isAuxiliaryChatWindow(): boolean {
  if (!isTauri) return false;
  const params = new URLSearchParams(location.search);
  return (
    params.get("risuWindow") === "chat-workspace" &&
    params.get("workspaceWindowId")?.startsWith("chat-window-") === true
  );
}

/**
 * Imports a character URL passed through `realm`/`charahub` params after
 * the first setup completed.
 * 최초 설정이 완료된 후 `realm`/`charahub` 매개변수로 전달된 캐릭터 URL을
 * 가져옵니다.
 */
async function importLinkedCharacterIfRequested(
  didFirstSetup: boolean,
): Promise<void> {
  if (!didFirstSetup) return;
  const urlParams = new URLSearchParams(location.search);
  if (!urlParams.has("realm") && !urlParams.has("charahub")) return;
  const { characterURLImport } = await import("../character/cards/import");
  void characterURLImport();
}

/**
 * Runs the Tauri-only desktop steps: workspace window restore, opened-file
 * listening, workspace runtime, window shortcuts and the app menu.
 * Tauri 전용 데스크톱 단계: 워크스페이스 창 복원, 연 파일 수신, 워크스페이스
 * 런타임, 창 단축키 및 앱 메뉴를 실행함.
 *
 * @param auxiliaryChatWindow - Whether this is an auxiliary chat window.
 *   보조 채팅 창 여부.
 * @returns `false` when the auxiliary window had to close itself. 보조 창이
 *   스스로 닫혀야 하는 경우 `false`.
 */
async function runTauriDesktopSteps(
  auxiliaryChatWindow: boolean,
): Promise<boolean> {
  const {
    initializeTauriChatWorkspaceRuntime,
    restoreTauriChatWorkspaceWindowState,
  } = await import("../desktop/tauriChatWindows");
  const restored = await restoreTauriChatWorkspaceWindowState();
  if (auxiliaryChatWindow && !restored) {
    console.error(
      "[TauriChatWorkspace] Auxiliary window failed to restore its chat target",
    );
    const { getCurrentWebviewWindow } =
      await import("@tauri-apps/api/webviewWindow");
    await getCurrentWebviewWindow().close();
    return false;
  }
  await listen<string[]>("tauri-opened-files", (event) => {
    void enqueueFiles(event.payload);
  });
  await initializeTauriChatWorkspaceRuntime();
  if (!auxiliaryChatWindow) {
    const { initializeWindowsChatShortcutRuntime } =
      await import("../desktop/windowsShortcut");
    await initializeWindowsChatShortcutRuntime();
  }
  const { initializeTauriAppMenu } = await import("../desktop/tauriAppMenu");
  await initializeTauriAppMenu();
  return true;
}

/**
 * Asks the TOS question once the shell is ready and offers the update check
 * on native platforms afterwards.
 * 셸이 준비되면 TOS 질문을 한 번 하고, 이후 네이티브 플랫폼에서 업데이트
 * 확인을 제안함.
 */
function handleTosAfterReady(): void {
  void alertTOS().then((a) => {
    if (a === false) {
      location.reload();
      return;
    }
    if ((isTauri || isCapacitor) && !isAndroidE2e()) {
      void checkRisuUpdate();
    }
  });
}

interface BootstrapContext {
  storageProfile: StorageProfile;
  storage: ISqlStorage;
  nodeApiClient: NodeApiClient | null;
  initialState?: State;
}

interface DomainsContext {
  startupSettings: StartupSettings;
  presetReady: boolean;
}

interface ChatRuntimeContext {
  status: "continue" | "reload";
  revealShell: () => void;
  auxiliaryChatWindow: boolean;
}

/**
 * Phase 0-1: resolve the storage profile, initialise forage/SQL storage and
 * install the active storage runtime. Returns `null` when startup must stop.
 * 단계 0-1: 저장소 프로필을 해석하고 forage/SQL 저장소를 초기화한 뒤 활성
 * 저장소 런타임을 설치함. 시작을 멈춰야 하면 `null`을 반환함.
 */
async function bootstrapStorage(
  onProfileResolved: (profile: StorageProfile) => void,
): Promise<BootstrapContext | null> {
  startupPhase.set("core-loading");
  configureStartupLogging();
  const resolvedStorage = await resolveBootstrapStorageProfile(
    onProfileResolved,
  );
  if (!resolvedStorage) return null;
  const storageProfile = resolvedStorage.profile;
  onProfileResolved(storageProfile);

  const nodeApiClient = await createNodeApiClientIfNeeded(storageProfile);
  // ── Step 0: Initialise forageStorage (needed for asset access
  // and Node server's NodeStorage which provides the SQL admin) ──
  await androidDiagnosticCheckpoint("startup:asset-storage");
  await forageStorage.Init({ profile: storageProfile, nodeApiClient });
  await connectE2eNodePassword();

  // ── Step 1: Initialise SQL storage backend ────────────────────
  await androidDiagnosticCheckpoint("startup:sql-init");
  const storage = await initSqlStorageOrGate();
  if (!storage) return null;

  installActiveStorageRuntime(
    new ActiveStorageRuntime({
      profile: storageProfile,
      sql: storage,
      assets: forageStorage,
      nodeApiClient,
    }),
  );

  return {
    storageProfile,
    storage,
    nodeApiClient,
    initialState: resolvedStorage.initialState,
  };
}

/**
 * Phase 2-4: load startup domains, install them, apply language settings
 * and initialise the preset domain.
 * 단계 2-4: 시작 도메인을 로드하고 설치하며 언어 설정을 적용하고 프리셋
 * 도메인을 초기화함.
 */
async function bootstrapDomains(
  context: BootstrapContext,
): Promise<DomainsContext> {
  // ── Step 2: Load startup domains ─────────────────────────────
  LoadingStatusState.text = "Loading Database...";
  const startup = await loadStartupDomains(
    context.storage,
    context.initialState,
  );

  await androidDiagnosticCheckpoint("startup:install-domains");
  await installStartupData(startup, context.storage);
  const startupSettings = await context.storage.setting.getMany([
    "linuxWindowDecoration",
    "language",
    "botSettingAtStart",
    "didFirstSetup",
    "lowSpecMode",
  ]);
  await applyLinuxWindowDecoration(startupSettings);

  await androidDiagnosticCheckpoint("startup:presets");
  const presetReady = await initPresetDomain(context.storage);

  // Non-English dictionaries are separate chunks. Resolve the one
  // selected by this database before mounting the application so
  // every component sees the final language on its first render.
  await changeLanguage(startupSettings.language ?? "en");
  performance.mark("core-ready");

  // ── Node server: update SQL config state ──────────────────────
  reportNodeSqlConfigured(context.storage);

  return { startupSettings, presetReady };
}

/**
 * Phase 5-6: thumbnails, appearance, shell reveal setup, service worker and
 * the chat runtime domains. Returns `reload` when the E2E fixture forces a
 * page reload.
 * 단계 5-6: 썸네일, 외관, 셸 표시 준비, 서비스 워커 및 채팅 런타임 도메인.
 * E2E 픽스처가 페이지 새로 고침을 강제하면 `reload`를 반환함.
 */
async function bootstrapChatRuntime(
  context: BootstrapContext,
  startupSettings: StartupSettings,
): Promise<ChatRuntimeContext> {
  await androidDiagnosticCheckpoint("startup:thumbnails");
  await prepareAndroidCharacterThumbnails();

  await applyStartupAppearance();
  const botSettingAtStart: boolean = Boolean(startupSettings.botSettingAtStart);
  if (botSettingAtStart) botMakerMode.set(true);

  // Reset the initial selection before the shell becomes interactive.
  // Doing this later can overwrite a character the user selected while
  // the remaining startup work is still loading.
  selectedCharID.set(-1);
  // Install global error/rejection handlers and fetch stack capture before the
  // shell is revealed so early plugin or UI interactions never lose rejections.
  // 셸이 표시되기 전에 전역 오류·거부 핸들러와 fetch 스택 캡처를 설치해
  // 초기 플러그인이나 UI 상호작용에서 거부가 유실되지 않도록 함.
  updateErrorHandling();
  const auxiliaryChatWindow = isAuxiliaryChatWindow();
  const revealShell = createShellRevealer(
    auxiliaryChatWindow,
    startupSettings.lowSpecMode === true,
  );

  // ── Step 6: Service worker (web only) ─────────────────────────
  const serviceWorkerReady = startServiceWorker();
  await importLinkedCharacterIfRequested(
    Boolean(startupSettings.didFirstSetup),
  );

  // ── Step 7: Plugins, format checks, state updates ─────────────
  LoadingStatusState.text = "Loading chat runtime...";
  const runtimeSettingsReady = initRuntimeSettings(context.storage);
  await Promise.all([runtimeSettingsReady, serviceWorkerReady]);

  if (isAndroidE2e()) {
    const { prepareAndroidE2eFixture } =
      await import("./androidE2eFixture");
    if ((await prepareAndroidE2eFixture()) === "reload") {
      return { status: "reload", revealShell, auxiliaryChatWindow };
    }
  }

  return { status: "continue", revealShell, auxiliaryChatWindow };
}

/**
 * Applies the browser or WebView locale before displaying a pre-DB recovery UI.
 * DB 로드 전 복구 UI를 표시하기 전에 브라우저 또는 WebView 로케일을 적용함.
 */
async function applyStartupFallbackLocale(): Promise<void> {
  try {
    const rawTag = getSafeNavigatorLanguage();
    const primary = rawTag.split("-")[0] ?? rawTag;
    const target = isLocale(rawTag) ? rawTag : resolveLocale(primary);
    await changeLanguage(target);
  } catch {
    // Keep the default locale when fallback locale loading fails.
    // 폴백 로케일 로드 실패 시 기본 로케일을 유지함.
  }
}

/**
 * Handles a startup failure: reports it through the storage-profile gate
 * for remote profiles and alerts the user otherwise.
 * 시작 실패를 처리함. 원격 프로필에서는 저장소 프로필 게이트로 보고하고
 * 그 외에는 사용자에게 경고함.
 */
async function handleStartupFailure(
  error: unknown,
  storageProfile: StorageProfile | null,
): Promise<void> {
  await androidDiagnosticCheckpoint("startup:failed");
  if (storageProfile?.mode === "remote" && !isNodeServer) {
    await applyStartupFallbackLocale();
    openStartupStorageFailureGate(
      storageProfile,
      describeStorageStartupError(error),
    );
    return;
  }
  void alertError(error);
}

/**
 * Loads the application data.
 *
 * SQL-only flow:
 *   1. Get the environment-appropriate SQL storage backend (gates startup
 *      when unconfigured on Node or unsupported in the browser).
 *   2. If SQL DB is empty but a legacy database exists, offer migration.
 *   3. Load the database (shallow — characters/chats lazy-loaded on demand).
 *   4. Apply appearance settings, reveal the shell, then continue with the
 *      chat runtime (presets, plugins, format checks, asset cleanup...).
 *
 * Per-step logic lives in the sibling modules of this directory; this
 * function only orchestrates the startup pipeline and owns the exact
 * ordering (and early returns) of its steps.
 */
export async function loadData() {
  if (get(appShellReady)) return;

  let storageProfile: StorageProfile | null = null;
  try {
    const context = await bootstrapStorage((profile) => {
      storageProfile = profile;
    });
    if (!context) return;
    storageProfile = context.storageProfile;
    const { startupSettings, presetReady } =
      await bootstrapDomains(context);

    // ── Step 5: Drive sync check ──────────────────────────────────
    LoadingStatusState.text = "Checking Drive Sync...";
    await androidDiagnosticCheckpoint("startup:drive-sync");
    const { checkDriverInit } = await import("../drive/drive");
    const isDriverMode = await checkDriverInit();
    if (isDriverMode) return;

    const runtime = await bootstrapChatRuntime(context, startupSettings);
    if (runtime.status === "reload") return;

    await persistStorageIfStandalone();
    LoadingStatusState.text = "Checking For Format Update...";
    await androidDiagnosticCheckpoint("startup:format-check");
    checkNewFormat();

    LoadingStatusState.text = "Updating States...";
    updateErrorHandling();
    await warnNightlyIfNeeded();
    assignIds();
    startObserveDom();
    void registerModelDynamic();
    performance.mark("plugins-ready");
    void cleanChunks();
    initDurableModelJobRecovery();
    void syncChatResponsePush();
    void initNodeRealtimeSync();
    if (
      isTauri &&
      !(await runTauriDesktopSteps(runtime.auxiliaryChatWindow))
    ) {
      return;
    }

    await androidDiagnosticCheckpoint("startup:ready");
    runtime.revealShell();
    if (presetReady) {
      startupPhase.set("chat-ready");
      performance.mark("chat-ready");
    }
    handleTosAfterReady();
  } catch (error) {
    await handleStartupFailure(error, storageProfile);
  }
}
