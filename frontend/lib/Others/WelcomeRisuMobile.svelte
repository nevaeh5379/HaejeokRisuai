<script lang="ts">
  import WelcomeBackground from "./WelcomeBackground.svelte";

  import { onMount } from "svelte";
  import * as m from "src/paraglide/messages";
  import { applyPresetToCurrentState } from "../../ts/storage/presets/presetService";
  import { installStartupData } from "src/ts/storage/database/databaseLifecycle";
  import { loadInitialData } from "src/ts/bootstrap/loadInitialData";
  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
  import { prebuiltPresets } from "src/ts/process/templates/templates";
  import { updateTextThemeAndCSS } from "src/ts/gui/colorscheme";
  import { getSqlRuntime } from "src/ts/storage/sql/sqlRuntime";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import {
    detectLocalLegacyDatabase,
    migrateLegacyDatabase,
    type LegacyDatabaseInfo,
  } from "src/ts/storage/database/migration";
  import { connectRemoteStorageProfile } from "src/ts/storage/runtime/storageProfileConnection";
  import { StorageProfileRepository } from "src/ts/storage/runtime/storageProfile";
  import { getActiveStorageRuntime } from "src/ts/storage/runtime/activeStorageRuntime";
  import { isNodeServer, isTauriMacOS } from "src/ts/core/platform";
  import { changeLanguage } from "src/lang";
  import AirisuMascot from "../UI/AirisuMascot.svelte";
  import WelcomeRisuMobileHeader from "./WelcomeRisuMobileHeader.svelte";
  import WelcomeRisuMobileGateway from "./WelcomeRisuMobileGateway.svelte";
  import WelcomeRisuMobileMigration from "./WelcomeRisuMobileMigration.svelte";
  import WelcomeRisuMobileQuickSetup from "./WelcomeRisuMobileQuickSetup.svelte";
  import WelcomeRisuStorageModal from "./WelcomeRisuStorageModal.svelte";
  import type { WelcomeStage } from "./WelcomeRisuConfig";
  import { resolveMobileIrisDialogue } from "./WelcomeRisuDialogue";
  import {
    getWelcomeErrorMessage,
    initializeWelcomeLanguage,
    loadInitialWelcomePersonaName,
    loadInitialWelcomePresetLimits,
    persistWelcomeSetup,
  } from "./WelcomeRisuPersistence";

  const storageProfiles = new StorageProfileRepository(localStorage);

  let currentStage = $state<WelcomeStage>("gateway");
  let quickStep = $state<number>(1);

  // Reactive Language Tracking
  let langCodeState = $state("ko");
  let langTick = $state(0);
  const settingsKeys = ["language", "settingsCloseButtonSize"] as const;
  const settingsDefaults = { language: "ko", settingsCloseButtonSize: 24 };
  const settingsQuery = createSqlQuery({
    query: async () => {
      trackSettingKeys(settingsKeys);
      const sql = await getSqlStorage();
      return sql.setting.getMany(settingsKeys);
    },
  });
  const settings = $derived({
    ...settingsDefaults,
    ...(settingsQuery.data ?? {}),
  });

  /**
   * Resolves a Paraglide message reactively when langTick increments.
   * langTick이 증가할 때 반응형으로 Paraglide 메시지를 조회합니다.
   */
  function t(fn: () => string): string {
    void langTick;
    return fn();
  }

  // Form State
  let username = $state("User");
  let selectedProvider = $state("claude");
  let modelName = $state("claude-sonnet-4-6");
  let customURL = $state("");
  let apiKey = $state("");
  let maxContext = $state<number>(16000);
  let maxResponse = $state<number>(1000);
  let chatLang = $state(0);

  // Migration State
  let detectedLocalDb = $state<LegacyDatabaseInfo | null>(null);
  let isMigrating = $state(false);
  let migrationProgress = $state("");
  let migrationDone = $state(false);
  let migrationError = $state<string | null>(null);

  // Storage Location State (local by default, self-hosted server optional)
  let storageMode = $state<"local" | "remote">("local");
  let showStorageForm = $state(false);
  let storageUrl = $state("");
  let storagePassword = $state("");
  let storageAllowInsecureHttp = $state(false);
  let storageConnecting = $state(false);
  let storageError = $state("");

  $effect(() => {
    if (isNodeServer) return;
    try {
      storageMode = getActiveStorageRuntime().profile.mode;
    } catch {
      storageMode = "local";
    }
  });

  // Dynamic Iris Companion Speech Bubble text
  let irisDialogue = $derived.by(() => {
    void langTick;
    return resolveMobileIrisDialogue(
      {
        migrationDone,
        isMigrating,
        migrationProgress,
        migrationError,
        currentStage,
        quickStep,
        hasDetectedLocalDb: detectedLocalDb !== null,
      },
      t,
    );
  });

  async function handleLanguageSelect(langCode: string) {
    const sql = await getSqlStorage();
    await sql.setting.set("language", langCode);
    langCodeState = langCode;
    await changeLanguage(langCode);
    langTick++;
  }

  function onSelectLanguage(langCode: string) {
    void handleLanguageSelect(langCode);
  }

  // Check for existing database.bin on mount
  onMount(() => {
    void initializeWelcomeLanguage()
      .then((targetLang) => {
        langCodeState = targetLang;
        langTick++;
      })
      .catch(() => {});

    void loadInitialWelcomePersonaName()
      .then((activeName) => {
        if (activeName && username === "User") username = activeName;
      })
      .catch(() => {});

    void loadInitialWelcomePresetLimits()
      .then((limits) => {
        if (limits.maxContext) maxContext = limits.maxContext;
        if (limits.maxResponse) maxResponse = limits.maxResponse;
      })
      .catch(() => {});

    void detectLocalLegacyDatabase()
      .then((info) => {
        if (info && info.stats.characterCount > 0) {
          detectedLocalDb = info;
        }
      })
      .catch(() => {});
  });

  async function performMigration(info: LegacyDatabaseInfo) {
    isMigrating = true;
    migrationError = null;
    migrationProgress =
      t(m.setup_migrationInProgress) || "데이터를 SQL 저장소로 변환하는 중...";

    try {
      const storage = getSqlRuntime().storage ?? (await getSqlStorage());
      const isLocal = info.source === "local_file" || info.source === "opfs";
      const success = await migrateLegacyDatabase(
        storage,
        info.db,
        (status) => {
          migrationProgress = status;
        },
        isLocal,
      );

      if (success) {
        const reloaded = await loadInitialData(storage);
        await installStartupData(reloaded, storage);
        migrationDone = true;
        isMigrating = false;
      } else {
        isMigrating = false;
        migrationError =
          t(m.setup_migrationFailedDesc) || "마이그레이션에 실패했습니다.";
      }
    } catch (error) {
      console.error("Migration error:", error);
      isMigrating = false;
      migrationError = getWelcomeErrorMessage(
        error,
        "마이그레이션 중 오류가 발생했습니다.",
      );
    }
  }

  function handleMigrate(info: LegacyDatabaseInfo) {
    void performMigration(info);
  }

  function openStorageForm() {
    showStorageForm = true;
    storageError = "";
  }

  async function connectRemoteStorage() {
    storageConnecting = true;
    storageError = "";
    try {
      const { profile } = await connectRemoteStorageProfile({
        baseUrl: storageUrl,
        allowInsecureHttp: storageAllowInsecureHttp,
        password: storagePassword,
        pageProtocol: location.protocol,
      });
      storageProfiles.save(profile);
      location.reload();
    } catch (cause) {
      storageError =
        cause instanceof Error
          ? cause.message
          : String(
              cause ??
                (t(m.setup_storageConnectFail) ||
                  "저장소 서버에 연결하지 못했어요."),
            );
    } finally {
      storageConnecting = false;
      storagePassword = "";
    }
  }

  async function finishAndEnterApp() {
    await applyPresetToCurrentState(prebuiltPresets.OAI2);
    const sql = await getSqlStorage();
    await sql.setting.set("textTheme", "highcontrast");
    await updateTextThemeAndCSS();
    await persistWelcomeSetup(
      sql,
      {
        username,
        selectedProvider,
        modelName,
        customURL,
        apiKey,
        maxContext,
        maxResponse,
        chatLang,
        langCodeState,
        storageMode,
      },
      storageProfiles,
    );
  }

  function handleFinish() {
    void finishAndEnterApp();
  }
</script>

<div
  class="isolate relative w-full h-full min-h-[100dvh] bg-bgcolor text-textcolor flex flex-col justify-between p-3.5 selection:bg-blue-600 selection:text-white overflow-x-hidden overflow-y-auto"
>
  <div
    class="absolute inset-0 -z-10 pointer-events-none opacity-40"
    aria-hidden="true"
  >
    <WelcomeBackground />
  </div>

  {#if isTauriMacOS}
    <div
      class="absolute top-0 left-0 right-1 h-10 z-[1]"
      data-tauri-drag-region="true"
      aria-hidden="true"
    ></div>
  {/if}
<WelcomeRisuMobileHeader
    {langCodeState}
    {t}
    onSelectLanguage={onSelectLanguage}
  />

  <!-- Main Mobile Content Area -->
  <main class="w-full flex-1 flex flex-col z-10">
    <!-- Compact Mascot Hero Banner (Row Layout) - Only for Migration & Quick Setup Steps 2+ -->
    {#if currentStage === "migration" || (currentStage === "quick-setup" && quickStep > 1)}
      <div
        class="w-full bg-darkbg border border-borderc/40 rounded-2xl p-3 shadow-md flex items-center gap-3 mb-3 shrink-0"
      >
        <!-- Mini Airisu Avatar -->
        <div
          class="relative w-14 h-14 shrink-0 rounded-xl overflow-hidden border border-borderc/30 bg-textcolor/5 flex items-end justify-center p-0.5"
        >
          <AirisuMascot
            variant="welcome"
            alt="Airisu"
            className="w-full h-full object-contain"
            eager
          />
          <span
            class="absolute bottom-0.5 right-0.5 px-1 py-0.2 rounded bg-black/70 text-[9px] text-textcolor font-semibold border border-borderc/30 flex items-center gap-0.5"
          >
            Airisu
          </span>
        </div>

        <!-- Dialogue Bubble -->
        <div class="flex-1 min-w-0 flex flex-col gap-0.5">
          <div class="flex items-center gap-1 font-bold text-xs text-textcolor">
            <span>{t(m.setup_irisName) || "아이리스 (Iris)"}</span>
          </div>
          <p class="text-xs text-textcolor/90 leading-snug line-clamp-3">
            {irisDialogue}
          </p>
        </div>
      </div>
    {/if}

    <WelcomeRisuMobileGateway
      bind:currentStage
      bind:quickStep
      {detectedLocalDb}
      {storageMode}
      {irisDialogue}
      {t}
      onMigrate={handleMigrate}
      onOpenStorage={openStorageForm}
      onFinish={handleFinish}
    />

    <WelcomeRisuMobileMigration
      bind:currentStage
      bind:migrationError
      {detectedLocalDb}
      {isMigrating}
      {migrationProgress}
      {migrationDone}
      {t}
      onMigrate={handleMigrate}
      onFinish={handleFinish}
    />

    <WelcomeRisuMobileQuickSetup
      bind:currentStage
      bind:quickStep
      bind:username
      bind:selectedProvider
      bind:modelName
      bind:customURL
      bind:apiKey
      bind:maxContext
      bind:maxResponse
      bind:chatLang
      {irisDialogue}
      closeButtonSize={settings.settingsCloseButtonSize}
      {t}
      onFinish={handleFinish}
    />
  </main>

  <!-- Floating Self-Hosted Server Connection Modal -->
  {#if showStorageForm}
    <WelcomeRisuStorageModal
      compact
      bind:url={storageUrl}
      bind:password={storagePassword}
      bind:allowInsecureHttp={storageAllowInsecureHttp}
      connecting={storageConnecting}
      error={storageError}
      closeButtonSize={settings.settingsCloseButtonSize}
      {t}
      onClose={() => {
        showStorageForm = false;
        storageError = "";
      }}
      onConnect={() => void connectRemoteStorage()}
    />
  {/if}
</div>
