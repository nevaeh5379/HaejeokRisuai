import { get } from "svelte/store";
import { configureSync, getConsoleSink } from "@logtape/logtape";
import { alertError, alertTOS } from "../gui/alert";
import { changeLanguage } from "../../lang";
import { installStartupData } from "../storage/database/databaseLifecycle";
import { loadInitialData } from "./loadInitialData";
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
  storageProfileGate,
} from "../storage/runtime/storageProfileGate";

import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import type { State } from "@risuai/storage-core/sqlStorage";
import { getCurrentStorageProfilePlatform } from "../storage/runtime/storageProfileConnection";
import { NodeStorage } from "../storage/files/nodeStorage";
import { androidDiagnosticCheckpoint } from "../android/androidCrashDiagnostics";
import { listen } from "@tauri-apps/api/event";
import { enqueueFiles } from "../character/cards/import";

async function resolveBootstrapStorageProfile(): Promise<{
  profile: StorageProfile;
  initialState?: State;
} | null> {
  await androidDiagnosticCheckpoint("startup:storage-profile");
  const androidE2eRemoteUrl =
    import.meta.env.VITE_ANDROID_E2E === "TRUE"
      ? import.meta.env.VITE_ANDROID_E2E_REMOTE_URL?.trim()
      : "";
  if (androidE2eRemoteUrl) {
    return {
      profile: StorageProfileFactory.remote(androidE2eRemoteUrl, {
        allowInsecureHttp: true,
        platform: getCurrentStorageProfilePlatform(),
        pageProtocol: globalThis.location?.protocol,
      }),
    };
  }

  if (isNodeServer) {
    return {
      profile: StorageProfileFactory.remote(location.origin, {
        allowInsecureHttp: location.protocol === "http:",
        platform: getCurrentStorageProfilePlatform(),
        pageProtocol: globalThis.location?.protocol,
      }),
    };
  }

  const profiles = StorageProfileRepository.default();
  const stored = profiles.load();
  if (stored) {
    if (stored.mode === "remote") {
      return {
        profile: StorageProfileFactory.remote(stored.baseUrl, {
          allowInsecureHttp: stored.allowInsecureHttp,
          platform: getCurrentStorageProfilePlatform(),
          pageProtocol: globalThis.location?.protocol,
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
  const loaded = get(appShellReady);
  if (!loaded) {
    let storageProfile: StorageProfile | null = null;
    try {
      startupPhase.set("core-loading");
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
      const resolvedStorage = await resolveBootstrapStorageProfile();
      if (!resolvedStorage) return;
      storageProfile = resolvedStorage.profile;
      let nodeApiClient: NodeApiClient | null = null;
      if (storageProfile.mode === "remote") {
        nodeApiClient = await createRemoteNodeApiClient(
          storageProfile,
          getCurrentStorageProfilePlatform(),
        );
        await nodeApiClient.getCapabilities();
      }
      // ── Step 0: Initialise forageStorage (needed for asset access
      // and Node server's NodeStorage which provides the SQL admin) ──
      await androidDiagnosticCheckpoint("startup:asset-storage");
      await forageStorage.Init({ profile: storageProfile, nodeApiClient });
      const androidE2eRemotePassword =
        import.meta.env.VITE_ANDROID_E2E === "TRUE"
          ? import.meta.env.VITE_ANDROID_E2E_REMOTE_PASSWORD
          : undefined;
      if (
        androidE2eRemotePassword &&
        forageStorage.realStorage instanceof NodeStorage
      ) {
        await forageStorage.realStorage.connectWithPassword(
          androidE2eRemotePassword,
        );
      }

      // ── Step 1: Initialise SQL storage backend ────────────────────
      await androidDiagnosticCheckpoint("startup:sql-init");
      const storage = await initSqlStorageOrGate();
      if (!storage) return;

      installActiveStorageRuntime(
        new ActiveStorageRuntime({
          profile: storageProfile,
          sql: storage,
          assets: forageStorage,
          nodeApiClient,
        }),
      );

      // ── Step 2: Load startup domains ─────────────────────────────
      LoadingStatusState.text = "Loading Database...";
      await androidDiagnosticCheckpoint("startup:sql-domains");
      let startup = await loadInitialData(
        storage,
        resolvedStorage.initialState,
      );

      if (!startup.initialized) {
        // ── Step 3: Check for legacy migration ──────────────────────
        await androidDiagnosticCheckpoint("startup:legacy-migration");
        const migrated = await migrateLegacyDataIfNeeded(storage);
        if (migrated) {
          LoadingStatusState.text = "Loading Database...";
          startup = await loadInitialData(storage);
        }
      }

      await androidDiagnosticCheckpoint("startup:install-domains");
      await installStartupData(startup, storage);
      const startupSettings = await storage.setting.getMany([
        "linuxWindowDecoration",
        "language",
        "botSettingAtStart",
        "didFirstSetup",
        "lowSpecMode",
      ]);
      if (isTauriLinux) {
        await setLinuxWindowDecorationPreference(
          startupSettings.linuxWindowDecoration ?? "ssd",
        ).catch((error) => {
          console.warn(
            "[Linux Wayland] Failed to sync the native decoration preference:",
            error,
          );
        });
      }

      await androidDiagnosticCheckpoint("startup:presets");
      const presetReady = await initPresetDomain(storage);

      // Non-English dictionaries are separate chunks. Resolve the one
      // selected by this database before mounting the application so
      // every component sees the final language on its first render.
      await changeLanguage(startupSettings.language ?? "en");
      performance.mark("core-ready");

      // ── Node server: update SQL config state ──────────────────────
      reportNodeSqlConfigured(storage);

      // ── Step 5: Drive sync check ──────────────────────────────────
      LoadingStatusState.text = "Checking Drive Sync...";
      await androidDiagnosticCheckpoint("startup:drive-sync");
      const { checkDriverInit } = await import("../drive/drive");
      const isDriverMode = await checkDriverInit();
      if (isDriverMode) return;

      await androidDiagnosticCheckpoint("startup:thumbnails");
      await prepareAndroidCharacterThumbnails();

      await applyStartupAppearance();
      if (startupSettings.botSettingAtStart) botMakerMode.set(true);

      // Reset the initial selection before the shell becomes interactive.
      // Doing this later can overwrite a character the user selected while
      // the remaining startup work is still loading.
      selectedCharID.set(-1);
      const auxiliaryChatWindow =
        isTauri &&
        (() => {
          const params = new URLSearchParams(location.search);
          return (
            params.get("risuWindow") === "chat-workspace" &&
            params.get("workspaceWindowId")?.startsWith("chat-window-")
          );
        })();
      const revealShell = createShellRevealer(
        Boolean(auxiliaryChatWindow),
        startupSettings.lowSpecMode === true,
      );

      // ── Step 6: Service worker (web only) ─────────────────────────
      const serviceWorkerReady = startServiceWorker();
      if (startupSettings.didFirstSetup) {
        const urlParams = new URLSearchParams(location.search);
        if (urlParams.has("realm") || urlParams.has("charahub")) {
          const { characterURLImport } = await import("../character/cards/import");
          void characterURLImport();
        }
      }

      // ── Step 7: Plugins, format checks, state updates ─────────────
      LoadingStatusState.text = "Loading chat runtime...";
      const runtimeSettingsReady = initRuntimeSettings(storage);
      await Promise.all([runtimeSettingsReady, serviceWorkerReady]);

      if (import.meta.env.VITE_ANDROID_E2E === "TRUE") {
        const { prepareAndroidE2eFixture } =
          await import("./androidE2eFixture");
        if ((await prepareAndroidE2eFixture()) === "reload") return;
      }

      await persistStorageIfStandalone();
      LoadingStatusState.text = "Checking For Format Update...";
      await androidDiagnosticCheckpoint("startup:format-check");
      await checkNewFormat();

      LoadingStatusState.text = "Updating States...";
      updateErrorHandling();
      await warnNightlyIfNeeded();
      assignIds();
      startObserveDom();
      registerModelDynamic();
      performance.mark("plugins-ready");
      cleanChunks();
      initDurableModelJobRecovery();
      void syncChatResponsePush();
      void initNodeRealtimeSync();
      if (isTauri) {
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
          return;
        }
        await listen<string[]>("tauri-opened-files", async (event) => {
          await enqueueFiles(event.payload);
        });
        await initializeTauriChatWorkspaceRuntime();
        if (!auxiliaryChatWindow) {
          const { initializeWindowsChatShortcutRuntime } =
            await import("../desktop/windowsShortcut");
          await initializeWindowsChatShortcutRuntime();
        }
        const { initializeTauriAppMenu } = await import("../desktop/tauriAppMenu");
        await initializeTauriAppMenu();
      }
      await androidDiagnosticCheckpoint("startup:ready");
      revealShell();
      if (presetReady) {
        startupPhase.set("chat-ready");
        performance.mark("chat-ready");
      }
      alertTOS().then((a) => {
        if (a === false) {
          location.reload();
          return;
        }
        if (
          (isTauri || isCapacitor) &&
          import.meta.env.VITE_ANDROID_E2E !== "TRUE"
        ) {
          void checkRisuUpdate();
        }
      });
    } catch (error) {
      await androidDiagnosticCheckpoint("startup:failed");
      if (storageProfile?.mode === "remote" && !isNodeServer) {
        storageProfileGate.set({
          status: "failure",
          profile: storageProfile,
          error: describeStorageStartupError(error),
        });
        return;
      }
      alertError(error);
    }
  }
}
