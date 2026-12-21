<script lang="ts">
  import WelcomeBackground from "./WelcomeBackground.svelte";
  import { onMount } from "svelte";
  import { fade, fly, scale } from "svelte/transition";
  import {
    ArrowRight,
    ArrowLeft,
    CheckCircle2,
    Globe,
    User,
    Key,
    Bot,
    ExternalLink,
    Server,
    Cpu,
    Hash,
  } from "@lucide/svelte";

  import * as m from "src/paraglide/messages";
  import { changeLanguage } from "src/lang";
  import { applyPresetToCurrentState } from "../../ts/storage/presets/presetService";
  import { installStartupData } from "src/ts/storage/database/databaseLifecycle";
  import { loadInitialData } from "src/ts/bootstrap/loadInitialData";
  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import {
    batchStorageNotifications,
    trackSettingKeys,
  } from "src/ts/storage/sql/storageEvents.svelte";
  import { prebuiltPresets } from "src/ts/process/templates/templates";
  import { updateTextThemeAndCSS } from "src/ts/gui/colorscheme";
  import { getSqlRuntime } from "src/ts/storage/sql/sqlRuntime";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import {
    detectLocalLegacyDatabase,
    migrateLegacyDatabase,
    type LegacyDatabaseInfo,
  } from "src/ts/storage/database/migration";
  import { MobileGUI } from "src/ts/core/stores.svelte";
  import { connectRemoteStorageProfile } from "src/ts/storage/runtime/storageProfileConnection";
  import { StorageProfileRepository } from "src/ts/storage/runtime/storageProfile";
  import { getActiveStorageRuntime } from "src/ts/storage/runtime/activeStorageRuntime";
  import { isNodeServer, isTauriMacOS } from "src/ts/core/platform";
  import AirisuMascot from "../UI/AirisuMascot.svelte";
  import WelcomeRisuMobile from "./WelcomeRisuMobile.svelte";
  import WelcomeRisuGateway from "./WelcomeRisuGateway.svelte";
  import WelcomeRisuMigration from "./WelcomeRisuMigration.svelte";
  import WelcomeRisuStorageModal from "./WelcomeRisuStorageModal.svelte";
  import {
    WELCOME_CONTEXT_PRESETS,
    WELCOME_LANGUAGES,
    WELCOME_PROVIDERS,
    type WelcomeStage,
  } from "./WelcomeRisuConfig";
  import { resolveDesktopIrisDialogue } from "./WelcomeRisuDialogue";
  import {
    getWelcomeErrorMessage,
    initializeWelcomeLanguage,
    loadInitialWelcomePersonaName,
    loadInitialWelcomePresetLimits,
    persistWelcomeSetup,
  } from "./WelcomeRisuPersistence";

  const storageProfiles = new StorageProfileRepository(localStorage);

  let innerWidth = $state(
    typeof window !== "undefined" ? window.innerWidth : 1200,
  );
  let isMobile = $derived(innerWidth < 768 || $MobileGUI);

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
  const languages = WELCOME_LANGUAGES, providers = WELCOME_PROVIDERS, contextPresets = WELCOME_CONTEXT_PRESETS;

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

  function selectProvider(provId: string) {
    selectedProvider = provId;
    const found = providers.find((p) => p.id === provId);
    if (found && found.defaultModel) {
      modelName = found.defaultModel;
    }
  }

  // Dynamic Iris Companion Speech Bubble text
  let irisDialogue = $derived.by(() => {
    void langTick;
    return resolveDesktopIrisDialogue(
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

  function handleMigrate(info: LegacyDatabaseInfo) {
    void performMigration(info);
  }

  // Execute database migration for detected local database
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

  // Complete onboarding & enter app
  async function finishAndEnterApp() {
    await applyPresetToCurrentState(prebuiltPresets.OAI2);
    const sql = await getSqlStorage();
    await batchStorageNotifications(async () => {
      await sql.setting.set("textTheme", "highcontrast");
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
    });
    await updateTextThemeAndCSS();
  }
</script>

<svelte:window bind:innerWidth />

{#if isMobile}
  <WelcomeRisuMobile />
{:else}
  <div
    class="isolate relative w-full h-full min-h-screen bg-bgcolor text-textcolor flex flex-col items-center justify-center p-3 md:p-6 overflow-y-auto selection:bg-blue-600 selection:text-white"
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
    <!-- Header: Brand & Language Bar -->
    <header
      class="w-full max-w-4xl flex items-center justify-between py-2 px-1 mb-3 z-10"
      data-tauri-drag-region={isTauriMacOS ? "true" : undefined}
    >
      <div
        class="flex items-center gap-2"
        data-tauri-drag-region={isTauriMacOS ? "true" : undefined}
      >
        <img
          src="/logo_192.png"
          alt="Haejeok RisuAI"
          class="w-6 h-6 object-contain pointer-events-none"
        />
        <span
          class="font-bold text-base md:text-lg tracking-tight text-textcolor pointer-events-none"
        >
          Haejeok RisuAI
        </span>
      </div>

      <!-- Language Selector Pills -->
      <div
        class="flex items-center gap-1 bg-darkbg border border-borderc/40 px-2 py-1 rounded-full text-xs shadow-sm overflow-x-auto max-w-[70vw]"
      >
        <Globe class="w-3.5 h-3.5 text-textcolor2 shrink-0 mr-0.5" />
        {#each languages as item (item.code)}
          <button
            onclick={() => handleLanguageSelect(item.code)}
            class="px-2 py-0.5 rounded-full transition-colors flex items-center gap-1 font-medium whitespace-nowrap {langCodeState ===
            item.code
              ? 'bg-selected text-white'
              : 'text-textcolor2 hover:text-textcolor hover:bg-darkbutton'}"
          >
            <span>{item.flag}</span>
            <span>{item.label}</span>
          </button>
        {/each}
      </div>
    </header>

    <!-- Main Container -->
    <main
      class="w-full max-w-4xl bg-darkbg border border-borderc/40 rounded-2xl p-5 md:p-7 shadow-xl flex flex-col md:flex-row gap-6 relative z-10"
    >
      <!-- Left Column: Iris Mascot & Dialogue Companion -->
      <aside
        class="flex flex-col items-center md:items-start md:w-64 shrink-0 gap-3.5"
      >
        <!-- Iris Sprite Avatar -->
        <div
          class="relative w-36 h-36 md:w-48 md:h-48 rounded-2xl overflow-hidden border border-borderc/30 bg-textcolor/5 shadow flex items-end justify-center p-1"
        >
          <AirisuMascot
            variant="welcome"
            alt="Airisu welcoming you to Haejeok RisuAI"
            className="w-full h-full"
            eager
          />
          <span
            class="absolute bottom-2 right-2 px-1.5 py-0.5 rounded bg-black/70 text-[10px] text-textcolor font-semibold border border-borderc/30 flex items-center gap-1"
          >
            Airisu
          </span>
        </div>

        <!-- Mascot Speech Bubble -->
        <div
          class="w-full bg-bgcolor border border-borderc/30 rounded-xl p-3.5 shadow-sm text-xs leading-relaxed text-textcolor"
        >
          <div class="flex items-center gap-1 font-bold text-textcolor mb-1">
            <span>{t(m.setup_irisName) || "아이리스 (Iris)"}</span>
          </div>
          <p class="text-textcolor/90">
            {irisDialogue}
          </p>
        </div>
      </aside>

      <!-- Right Column: Interactive Step Stages -->
      <section class="flex-1 flex flex-col justify-center min-h-[360px]">
        <WelcomeRisuGateway
          bind:currentStage
          bind:quickStep
          {detectedLocalDb}
          {storageMode}
          {t}
          onMigrate={handleMigrate}
          onOpenStorage={() => {
            showStorageForm = true;
            storageError = "";
          }}
          onFinish={() => void finishAndEnterApp()}
        />

        <WelcomeRisuMigration
          bind:currentStage
          bind:migrationError
          {detectedLocalDb}
          {isMigrating}
          {migrationProgress}
          {migrationDone}
          {t}
          onMigrate={handleMigrate}
          onFinish={() => void finishAndEnterApp()}
        />

        <!-- ================= STAGE 3: QUICK AI SETUP ================= -->
        {#if currentStage === "quick-setup"}
          <div
            class="flex-1 flex flex-col justify-between gap-3.5"
            in:fade={{ duration: 150 }}
          >
            <!-- Step Nav Indicator -->
            <div
              class="flex items-center justify-between border-b border-borderc/40 pb-2.5 shrink-0"
            >
              <button
                onclick={() => {
                  if (quickStep > 1) {
                    quickStep--;
                  } else {
                    currentStage = "gateway";
                  }
                }}
                class="text-xs text-textcolor2 hover:text-textcolor flex items-center gap-1 transition-colors"
              >
                <ArrowLeft class="w-3.5 h-3.5" />
                <span>{t(m.setup_prevStep) || "이전"}</span>
              </button>

              <!-- Step Dots -->
              <div class="flex items-center gap-1.5">
                {#each [1, 2, 3, 4] as s (s)}
                  <div
                    class="h-1.5 rounded-full transition-all {quickStep === s
                      ? 'w-5 bg-selected border border-borderc/40'
                      : 'w-2 bg-borderc/30'}"
                  ></div>
                {/each}
              </div>

              <span class="text-xs font-semibold text-textcolor2">
                {t(m.setup_stepIndicator) || "Step"}
                {quickStep}/4
              </span>
            </div>

            <!-- Sub-Step 1: Nickname Input (Full Height & Bottom Anchor Button) -->
            {#if quickStep === 1}
              <div
                class="flex-1 flex flex-col justify-between py-2"
                in:fly={{ x: 8, duration: 150 }}
              >
                <div class="flex flex-col gap-3 pt-1">
                  <div>
                    <h3
                      class="text-base md:text-lg font-bold text-textcolor flex items-center gap-2"
                    >
                      <User class="w-4 h-4 text-textcolor2" />
                      <span>{t(m.setup_nicknameTitle) || "닉네임 설정"}</span>
                    </h3>
                  </div>

                  <div class="max-w-md">
                    <input
                      type="text"
                      bind:value={username}
                      placeholder={t(m.setup_nicknameInputPlaceholder) ||
                        "사용하실 닉네임을 입력해주세요"}
                      class="w-full px-4 py-3 rounded-xl bg-darkbutton/40 border border-borderc/40 text-textcolor text-sm focus:border-borderc focus:ring-1 focus:ring-selected outline-none transition-colors"
                      onkeydown={(e) => {
                        if (e.key === "Enter" && username.trim()) quickStep = 2;
                      }}
                    />
                  </div>
                </div>

                <!-- Bottom Action Button -->
                <div
                  class="flex items-center justify-end mt-auto pt-4 border-t border-borderc/30 shrink-0"
                >
                  <button
                    onclick={() => {
                      if (username.trim()) quickStep = 2;
                    }}
                    disabled={!username.trim()}
                    class="px-6 py-2.5 rounded-xl bg-darkbutton hover:bg-selected active:bg-selected border border-borderc/40 text-textcolor font-bold text-xs md:text-sm transition-all active:scale-[0.98] flex items-center gap-1.5 disabled:opacity-40 disabled:pointer-events-none shadow-sm"
                  >
                    <span>{t(m.setup_nextStep) || "다음"}</span>
                    <ArrowRight class="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <!-- Sub-Step 2: AI Provider / Model Selection -->
            {:else if quickStep === 2}
              <div class="flex flex-col gap-3" in:fly={{ x: 8, duration: 150 }}>
                <div>
                  <h3
                    class="text-base md:text-lg font-bold text-textcolor flex items-center gap-2"
                  >
                    <Bot class="w-4 h-4 text-purple-400" />
                    <span>
                      {t(m.setup_selectAiModel) || "AI 모델 제공자 선택"}
                    </span>
                  </h3>
                  <p class="text-xs text-textcolor2 mt-0.5">
                    {t(m.setup_selectAiModelDesc) ||
                      "주로 사용하실 AI 제공자를 선택해주세요."}
                  </p>
                </div>

                <div
                  class="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-[280px] overflow-y-auto pr-1"
                >
                  {#each providers as prov (prov.id)}
                    <button
                      onclick={() => selectProvider(prov.id)}
                      class="text-left p-3 rounded-xl border transition-all flex flex-col justify-between {selectedProvider ===
                      prov.id
                        ? 'border-blue-500 bg-blue-500/10 ring-1 ring-blue-500'
                        : 'border-borderc bg-darkbutton/30 hover:bg-darkbutton/70'}"
                    >
                      <div class="flex items-center justify-between w-full">
                        <span class="font-bold text-xs text-textcolor">
                          {prov.name}
                        </span>
                        {#if selectedProvider === prov.id}
                          <span class="text-[10px] text-blue-400 font-semibold">
                            ✓ 선택됨
                          </span>
                        {/if}
                      </div>
                      <span
                        class="text-[11px] text-textcolor2 mt-0.5 leading-tight"
                      >
                        {prov.sub}
                      </span>
                    </button>
                  {/each}
                </div>

                <div class="flex justify-between items-center mt-1">
                  <button
                    onclick={() => (quickStep = 1)}
                    class="px-3.5 py-1.5 rounded-lg border border-borderc text-xs font-semibold text-textcolor2 hover:text-textcolor transition-colors"
                  >
                    {t(m.setup_prevStep) || "이전"}
                  </button>

                  <button
                    onclick={() => (quickStep = 3)}
                    class="px-5 py-2 rounded-xl bg-darkbutton hover:bg-selected active:bg-selected border border-borderc/40 text-textcolor font-bold text-xs md:text-sm transition-all active:scale-[0.98] flex items-center gap-1.5 shadow-sm"
                  >
                    <span>{t(m.setup_nextStep) || "다음 단계로"}</span>
                    <ArrowRight class="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <!-- Sub-Step 3: Custom Model, API Key & Direct Context Token Inputs -->
            {:else if quickStep === 3}
              {@const curProv = providers.find(
                (p) => p.id === selectedProvider,
              )}
              <div
                class="flex flex-col gap-3 max-h-[340px] overflow-y-auto pr-1"
                in:fly={{ x: 8, duration: 150 }}
              >
                <!-- Header -->
                <div>
                  <h3
                    class="text-sm md:text-base font-bold text-textcolor flex items-center gap-2"
                  >
                    <Key class="w-4 h-4 text-amber-400" />
                    <span>
                      {curProv?.name}
                      {t(m.setup_inputApiKeyTitle) || "설정 및 컨텍스트"}
                    </span>
                  </h3>
                  {#if curProv?.keyLink}
                    <a
                      href={curProv.keyLink}
                      target="_blank"
                      rel="noreferrer"
                      class="text-xs text-blue-400 hover:underline flex items-center gap-1 mt-0.5"
                    >
                      <span>
                        {t(m.setup_apiKeyLink) || "API 키 발급 페이지 바로가기"}
                      </span>
                      <ExternalLink class="w-3 h-3" />
                    </a>
                  {/if}
                </div>

                <!-- Endpoint URL for Reverse Proxy or Ollama -->
                {#if selectedProvider === "reverse_proxy" || selectedProvider === "ollama"}
                  <div class="flex flex-col gap-1">
                    <span
                      class="text-xs font-semibold text-textcolor flex items-center gap-1"
                    >
                      <Server class="w-3 h-3 text-blue-400" />
                      {t(m.setup_endpointUrlLabel) || "엔드포인트 / 프록시 URL"}
                    </span>
                    <input
                      type="text"
                      bind:value={customURL}
                      placeholder={selectedProvider === "ollama"
                        ? "http://127.0.0.1:11434"
                        : t(m.setup_endpointUrlPlaceholder) ||
                          "https://api.openai.com/v1"}
                      class="w-full px-3 py-2 rounded-xl bg-darkbutton/50 border border-borderc text-textcolor text-xs md:text-sm focus:border-blue-500 outline-none transition-colors"
                    />
                  </div>
                {/if}

                <!-- Model Name Selection & Direct Input (For all customizable providers) -->
                {#if selectedProvider !== "self" && selectedProvider !== "horde"}
                  <div class="flex flex-col gap-1">
                    <span
                      class="text-xs font-semibold text-textcolor flex items-center gap-1"
                    >
                      <Cpu class="w-3 h-3 text-purple-400" />
                      {t(m.setup_modelNameLabel) || "모델 이름 (선택/직접 입력)"}
                    </span>
                    <div class="flex flex-col gap-1.5">
                      <input
                        type="text"
                        bind:value={modelName}
                        placeholder={t(m.setup_modelNamePlaceholder) ||
                          "예: claude-3-7-sonnet, deepseek-chat, gpt-4o"}
                        class="w-full px-3 py-2 rounded-xl bg-darkbutton/50 border border-borderc text-textcolor text-xs md:text-sm focus:border-blue-500 outline-none transition-colors"
                      />

                      <!-- Quick Model Chips if available -->
                      {#if curProv && curProv.models.length > 0}
                        <div class="flex items-center gap-1.5 flex-wrap">
                          {#each curProv.models as m (m)}
                            <button
                              type="button"
                              onclick={() => (modelName = m)}
                              class="px-2 py-0.5 rounded text-[11px] border transition-colors {modelName ===
                              m
                                ? 'bg-selected text-white border-blue-500 font-semibold'
                                : 'bg-darkbutton/40 border-borderc text-textcolor2 hover:text-textcolor'}"
                            >
                              {m}
                            </button>
                          {/each}
                        </div>
                      {/if}
                    </div>
                  </div>
                {/if}

                <!-- API Key Input -->
                {#if curProv?.keyPlaceholder && selectedProvider !== "ollama"}
                  <div class="flex flex-col gap-1">
                    <span class="text-xs font-semibold text-textcolor">
                      API 키
                    </span>
                    <input
                      type="password"
                      bind:value={apiKey}
                      placeholder={curProv.keyPlaceholder}
                      class="w-full px-3 py-2 rounded-xl bg-darkbutton/50 border border-borderc text-textcolor text-xs md:text-sm focus:border-blue-500 outline-none transition-colors"
                    />
                    <span class="text-[10px] text-textcolor2">
                      {t(m.setup_apiKeyDesc) ||
                        "키는 기기 내부에만 안전하게 저장됩니다."}
                    </span>
                  </div>
                {/if}

                <!-- Direct Context Token Input (직접 입력!) -->
                <div
                  class="flex flex-col gap-1.5 pt-1 border-t border-borderc/40"
                >
                  <div class="flex items-center justify-between">
                    <span
                      class="text-xs font-semibold text-textcolor flex items-center gap-1"
                    >
                      <Hash class="w-3 h-3 text-emerald-400" />
                      {t(m.setup_maxContextLabel) ||
                        "최대 컨텍스트 토큰 (Max Context)"}
                    </span>
                    <span class="text-[11px] text-textcolor2">
                      {maxContext.toLocaleString()} Tokens
                    </span>
                  </div>

                  <div class="flex items-center gap-2">
                    <input
                      type="number"
                      min="1000"
                      max="2000000"
                      step="1000"
                      bind:value={maxContext}
                      placeholder="16000"
                      class="w-32 px-3 py-1.5 rounded-lg bg-darkbutton/50 border border-borderc text-textcolor text-xs md:text-sm focus:border-blue-500 outline-none transition-colors"
                    />

                    <!-- Quick Chips for Context Size -->
                    <div class="flex items-center gap-1 flex-wrap">
                      {#each contextPresets as cp (cp.value)}
                        <button
                          type="button"
                          onclick={() => (maxContext = cp.value)}
                          class="px-2 py-1 rounded text-[11px] border transition-colors {maxContext ===
                          cp.value
                            ? 'bg-selected text-white border-blue-500 font-semibold'
                            : 'bg-darkbutton/40 border-borderc text-textcolor2 hover:text-textcolor'}"
                        >
                          {cp.label}
                        </button>
                      {/each}
                    </div>
                  </div>
                </div>

                <!-- Max Response Tokens (Output size) -->
                <div class="flex items-center justify-between gap-2">
                  <span class="text-xs font-semibold text-textcolor">
                    {t(m.setup_maxResponseLabel) || "최대 응답 토큰 (Max Output)"}
                  </span>
                  <input
                    type="number"
                    min="100"
                    max="8192"
                    step="100"
                    bind:value={maxResponse}
                    placeholder="1000"
                    class="w-24 px-2.5 py-1 rounded-lg bg-darkbutton/50 border border-borderc text-textcolor text-xs focus:border-blue-500 outline-none transition-colors text-right"
                  />
                </div>

                <!-- Chat Translation Preference -->
                <div
                  class="flex flex-col gap-1 pt-1 border-t border-borderc/40"
                >
                  <span class="text-xs font-semibold text-textcolor">
                    {t(m.setup_chatTranslationMode) || "채팅 번역 모드"}
                  </span>
                  <div class="grid grid-cols-3 gap-1.5">
                    <button
                      onclick={() => (chatLang = 0)}
                      class="p-1.5 rounded-lg border text-xs font-medium transition-colors {chatLang ===
                      0
                        ? 'bg-selected text-white border-blue-500'
                        : 'bg-darkbutton/40 border-borderc text-textcolor2 hover:text-textcolor'}"
                    >
                      {t(m.setup_chatTransModeEnglish) || "영어 원문"}
                    </button>
                    <button
                      onclick={() => (chatLang = 1)}
                      class="p-1.5 rounded-lg border text-xs font-medium transition-colors {chatLang ===
                      1
                        ? 'bg-selected text-white border-blue-500'
                        : 'bg-darkbutton/40 border-borderc text-textcolor2 hover:text-textcolor'}"
                    >
                      {t(m.setup_chatTransModeAuto) || "자동 번역"}
                    </button>
                    <button
                      onclick={() => (chatLang = 2)}
                      class="p-1.5 rounded-lg border text-xs font-medium transition-colors {chatLang ===
                      2
                        ? 'bg-selected text-white border-blue-500'
                        : 'bg-darkbutton/40 border-borderc text-textcolor2 hover:text-textcolor'}"
                    >
                      {t(m.setup_chatTransModeDirect) || "직접 입력"}
                    </button>
                  </div>
                </div>

                <!-- Nav Action -->
                <div
                  class="flex justify-between items-center mt-2 pt-2 border-t border-borderc/40"
                >
                  <button
                    onclick={() => (quickStep = 2)}
                    class="px-3.5 py-1.5 rounded-lg border border-borderc text-xs font-semibold text-textcolor2 hover:text-textcolor transition-colors"
                  >
                    {t(m.setup_prevStep) || "이전"}
                  </button>

                  <button
                    onclick={() => (quickStep = 4)}
                    class="px-5 py-2 rounded-xl bg-darkbutton hover:bg-selected active:bg-selected border border-borderc/40 text-textcolor font-bold text-xs md:text-sm transition-all active:scale-[0.98] flex items-center gap-1.5 shadow-sm"
                  >
                    <span>{t(m.setup_completeSetupBtn) || "설정 완료하기"}</span>
                    <ArrowRight class="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <!-- Sub-Step 4: All Ready Celebration -->
            {:else if quickStep === 4}
              <div
                class="flex flex-col items-center justify-center text-center p-5 gap-3.5 my-auto"
                in:scale={{ duration: 200 }}
              >
                <div
                  class="p-3 rounded-full bg-selected/30 text-textcolor border border-borderc/40"
                >
                  <CheckCircle2 class="w-8 h-8" />
                </div>
                <div>
                  <h3 class="text-lg md:text-xl font-bold text-textcolor">
                    {t(m.setup_allDone) || "모든 설정이 끝났어요!"}
                  </h3>
                  <p class="text-xs text-textcolor2 mt-1 max-w-sm">
                    {t(m.setup_allSetMessage) || "Haejeok RisuAI를 시작합니다."}
                  </p>
                </div>

                <button
                  onclick={finishAndEnterApp}
                  class="px-6 py-2.5 rounded-xl bg-darkbutton hover:bg-selected active:bg-selected border border-borderc/40 text-textcolor font-bold text-xs md:text-sm shadow-sm transition-all active:scale-[0.98] flex items-center gap-2 mt-1"
                >
                  <span>
                    {t(m.setup_finishSetup) || "Haejeok RisuAI 시작하기"}
                  </span>
                  <ArrowRight class="w-4 h-4" />
                </button>
              </div>
            {/if}
          </div>
        {/if}
      </section>
    </main>

    <!-- Floating Self-Hosted Server Connection Modal -->
    {#if showStorageForm}
      <WelcomeRisuStorageModal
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
{/if}
