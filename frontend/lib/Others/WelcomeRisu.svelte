<script lang="ts">
  import WelcomeBackground from "./WelcomeBackground.svelte";

  import { onMount } from "svelte";
  import { fade, fly, scale } from "svelte/transition";
  import {
    Database,
    ArrowRight,
    ArrowLeft,
    CheckCircle2,
    AlertCircle,
    Globe,
    User,
    Key,
    RefreshCw,
    Bot,
    Zap,
    ChevronRight,
    ChevronDown,
    CircleHelp,
    CircleXIcon,
    FileUp,
    FolderCheck,
    ExternalLink,
    Server,
    Cpu,
    Hash,
  } from "@lucide/svelte";

  import { changeLanguage } from "src/lang";
  import * as m from "src/paraglide/messages";
  import { applyPresetToCurrentState } from "../../ts/storage/presets/presetService";
  import { installStartupData } from "src/ts/storage/database/databaseLifecycle";
  import { loadInitialData } from "src/ts/bootstrap/loadInitialData";
  import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
  import {
    batchStorageNotifications,
    trackSettingKeys,
  } from "src/ts/storage/sql/storageEvents.svelte";
  import type { PresetUpdate } from "@risuai/protocol/domain/preset.ts";
  import { createPresetSettings } from "@risuai/protocol/domain/presetSchema.ts";
  import { prebuiltPresets } from "src/ts/process/templates/templates";
  import { updateTextThemeAndCSS } from "src/ts/gui/colorscheme";
  import { getSqlRuntime } from "src/ts/storage/sql/sqlRuntime";
  import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
  import {
    detectLocalLegacyDatabase,
    migrateLegacyDatabase,
    type LegacyDatabaseInfo,
  } from "src/ts/storage/database/migration";
  import {
    LoadLocalBackup,
    restoreLocalBackupFile,
  } from "src/ts/drive/backuplocal";
  import { MobileGUI } from "src/ts/core/stores.svelte";
  import { connectRemoteStorageProfile } from "src/ts/storage/runtime/storageProfileConnection";
  import {
    StorageProfileFactory,
    StorageProfileRepository,
  } from "src/ts/storage/runtime/storageProfile";
  const storageProfiles = new StorageProfileRepository(localStorage);
  import { getActiveStorageRuntime } from "src/ts/storage/runtime/activeStorageRuntime";
  import { isNodeServer, isTauriMacOS } from "src/ts/core/platform";
  import AirisuMascot from "../UI/AirisuMascot.svelte";
  import WelcomeRisuMobile from "./WelcomeRisuMobile.svelte";
  import Help from "./Help.svelte";

  let innerWidth = $state(
    typeof window !== "undefined" ? window.innerWidth : 1200,
  );
  let isMobile = $derived(innerWidth < 768 || $MobileGUI);

  type Stage = "gateway" | "migration" | "quick-setup" | "done";

  let currentStage = $state<Stage>("gateway");
  let quickStep = $state<number>(1); // 1: Username, 2: Provider, 3: Key, Model & Context, 4: Done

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
  let chatLang = $state(0); // 0: English, 1: Auto translate, 2: Direct

  // Common context preset tokens for quick chips
  const contextPresets = [
    { label: "8k", value: 8192 },
    { label: "16k", value: 16384 },
    { label: "32k", value: 32768 },
    { label: "64k", value: 65536 },
    { label: "128k", value: 128000 },
    { label: "200k", value: 200000 },
  ];

  // Migration State
  let detectedLocalDb = $state<LegacyDatabaseInfo | null>(null);
  let isDragging = $state(false);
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

  // Available Languages
  const languages = [
    { code: "ko", label: "한국어", flag: "🇰🇷" },
    { code: "en", label: "English", flag: "🇺🇸" },
    { code: "zh-Hant", label: "繁體中文", flag: "🇹🇼" },
    { code: "cn", label: "简体中文", flag: "🇨🇳" },
    { code: "de", label: "Deutsch", flag: "🇩🇪" },
    { code: "vi", label: "Tiếng Việt", flag: "🇻🇳" },
    { code: "es", label: "Español", flag: "🇪🇸" },
  ];

  // AI Providers list
  const providers = [
    {
      id: "claude",
      name: "Anthropic Claude",
      sub: "Claude Sonnet 4.6, Opus 5",
      defaultModel: "claude-sonnet-4-6",
      models: [
        "claude-sonnet-4-6",
        "claude-sonnet-4-5-20250929",
        "claude-haiku-4-5-20251001",
        "claude-opus-5",
      ],
      keyLink: "https://console.anthropic.com/settings/keys",
      keyPlaceholder: "sk-ant-api03-...",
    },
    {
      id: "openai",
      name: "OpenAI (ChatGPT)",
      sub: "GPT-4o, o3-mini, o1",
      defaultModel: "gpt-4o",
      models: ["gpt-4o", "gpt-4o-mini", "o3-mini", "o1"],
      keyLink: "https://platform.openai.com/api-keys",
      keyPlaceholder: "sk-proj-...",
    },
    {
      id: "gemini",
      name: "Google Gemini",
      sub: "Gemini 2.5 Flash, 2.5 Pro",
      defaultModel: "gemini-2.5-flash",
      models: ["gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.0-flash"],
      keyLink: "https://aistudio.google.com/app/apikey",
      keyPlaceholder: "AIzaSy...",
    },
    {
      id: "openrouter",
      name: "OpenRouter",
      sub: "Multi-Model Hub",
      defaultModel: "anthropic/claude-sonnet-4.6",
      models: [
        "anthropic/claude-sonnet-4.6",
        "deepseek/deepseek-r1",
        "meta-llama/llama-3.3-70b-instruct",
        "google/gemini-2.5-flash",
      ],
      keyLink: "https://openrouter.ai/keys",
      keyPlaceholder: "sk-or-v1-...",
    },
    {
      id: "reverse_proxy",
      name: "커스텀 / 리버스 프록시",
      sub: "OpenAI 호환 엔드포인트 / 프록시",
      defaultModel: "gpt-4o",
      models: ["gpt-4o", "claude-3-7-sonnet", "deepseek-chat"],
      keyLink: "",
      keyPlaceholder: "API 키 또는 프록시 비밀번호 (선택)",
    },
    {
      id: "ollama",
      name: "Ollama / 로컬 LLM",
      sub: "오프라인 로컬 서버",
      defaultModel: "llama3.3",
      models: ["llama3.3", "qwen2.5:32b", "mistral", "deepseek-r1:14b"],
      keyLink: "",
      keyPlaceholder: "",
    },
    {
      id: "horde",
      name: "AI Horde",
      sub: "무료 분산형 커뮤니티",
      defaultModel: "horde:::auto",
      models: ["horde:::auto"],
      keyLink: "https://aihorde.net/register",
      keyPlaceholder: "0000000000 또는 Horde API Key",
    },
    {
      id: "self",
      name: "나중에 설정하기",
      sub: "설정 화면에서 직접 구성",
      defaultModel: "",
      models: [],
      keyLink: "",
      keyPlaceholder: "",
    },
  ];

  function selectProvider(provId: string) {
    selectedProvider = provId;
    const found = providers.find((p) => p.id === provId);
    if (found && found.defaultModel) {
      modelName = found.defaultModel;
    }
  }

  // Dynamic Iris Companion Speech Bubble text
  let irisDialogue = $derived.by(() => {
    langTick; // Reactivity dependency
    if (migrationDone) {
      return (
        t(m.setup_migrationSuccessDesc) ||
        "성공적으로 이전되었어요! 이제 즐겨보세요~ 🎉"
      );
    }
    if (isMigrating) {
      return (
        migrationProgress ||
        t(m.setup_migrationInProgress) ||
        "열심히 데이터를 변환하고 있어요..."
      );
    }
    if (migrationError) {
      return (
        t(m.setup_migrationFailedDesc) ||
        "앗, 파일을 읽는 도중 오류가 발생했어요..."
      );
    }
    if (currentStage === "migration") {
      if (detectedLocalDb) {
        return (
          t(m.setup_detectedLegacyDbDesc) ||
          "기존 database.bin을 찾았어요! 바로 마이그레이션할까요?"
        );
      }
      return (
        t(m.setup_irisMigrationDrop) ||
        "백업 파일(.bin, .risubackup)을 올려주시면 캐릭터와 대화를 고성능 SQL로 척척 복원해드릴게요!"
      );
    }
    if (currentStage === "quick-setup") {
      if (quickStep === 1)
        return t(m.setup_irisStep1) || "대화할 때 불릴 멋진 닉네임을 알려주세요!";
      if (quickStep === 2)
        return (
          t(m.setup_irisStep2) ||
          "사용하실 AI 모델 또는 커스텀 설정을 골라주세요!"
        );
      if (quickStep === 3)
        return (
          t(m.setup_irisStep3) || "API 키와 컨텍스트 용량을 직접 설정해주세요."
        );
      if (quickStep === 4)
        return (
          t(m.setup_irisStep4) ||
          "모든 준비가 완료되었습니다. 이제 Haejeok RisuAI를 시작합니다."
        );
    }
    if (detectedLocalDb) {
      return (
        t(m.setup_irisGatewayDetected) ||
        "이전 데이터(database.bin)를 발견했습니다. 바로 복원하시겠습니까?"
      );
    }
    return t(m.setup_irisGatewayDefault) || "원하시는 시작 방식을 선택해 주세요.";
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
    void (async () => {
      const sql = await getSqlStorage();
      const storedLang = await sql.setting.get("language");
      const browserLang = navigator.language.split("-")[0];
      const usableLangs = ["de", "en", "ko", "cn", "vi", "zh-Hant", "es"];
      const targetLang =
        storedLang || (usableLangs.includes(browserLang) ? browserLang : "ko");
      await sql.setting.set("language", targetLang);
      langCodeState = targetLang;
      await changeLanguage(targetLang);
      langTick++;
    })().catch(() => {});

    void (async () => {
      const sql = await getSqlStorage();
      const active = await sql.persona.active.get();
      const persona = active
        ? await active.get()
        : ((
            await sql.persona.list(
              { offset: 0, limit: 1 },
              "name",
              "icon",
              "personaPrompt",
              "note",
              "largePortrait",
            )
          )[0] ?? null);
      const activeName = persona?.name;
      if (activeName && username === "User") username = activeName;
    })().catch(() => {});

    void (async () => {
      const sql = await getSqlStorage();
      const active = await sql.preset.active.get();
      let targetId = active?.id ?? null;
      if (!targetId) {
        const first = await sql.preset.list({ offset: 0, limit: 1 });
        targetId = first[0]?.id ?? null;
      }
      if (!targetId) return;
      const raw = await sql.preset.read(targetId, "maxContext", "maxResponse");
      const presetSettings = createPresetSettings(raw);
      if (presetSettings.maxContext) maxContext = presetSettings.maxContext;
      if (presetSettings.maxResponse) maxResponse = presetSettings.maxResponse;
    })().catch(() => {});

    void detectLocalLegacyDatabase()
      .then((info) => {
        if (info && info.stats.characterCount > 0) {
          detectedLocalDb = info;
        }
      })
      .catch(() => {});
  });

  // Handle drag and drop or manual file selection
  async function processSelectedFile(file: File) {
    if (!file) return;
    migrationError = null;
    try {
      await restoreLocalBackupFile(file);
    } catch (err: any) {
      console.error("File restore error:", err);
      migrationError =
        err?.message ||
        t(m.setup_migrationFailedDesc) ||
        "파일을 읽는 중 오류가 발생했습니다.";
    }
  }

  function handleDrop(e: DragEvent) {
    e.preventDefault();
    isDragging = false;
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      void processSelectedFile(e.dataTransfer.files[0]);
    }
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
    } catch (err: any) {
      console.error("Migration error:", err);
      isMigrating = false;
      migrationError = err?.message || "마이그레이션 중 오류가 발생했습니다.";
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
    applyPresetToCurrentState(prebuiltPresets.OAI2);
    const sql = await getSqlStorage();
    await batchStorageNotifications(async () => {
      await sql.setting.set("textTheme", "highcontrast");

      const trimmedUsername = username.trim();
      const trimmedModel = modelName.trim();
      const trimmedUrl = customURL.trim();
      const trimmedApiKey = apiKey.trim();
      const contextTokens = Number(maxContext);
      const responseTokens = Number(maxResponse);

      if (trimmedUsername) {
        const active = await sql.persona.active.get();
        if (active) {
          await active.update({ name: trimmedUsername });
        } else {
          const created = await sql.persona.create(trimmedUsername);
          await sql.persona.active.set(created.id);
        }
      }

      // Match the limits enforced by the numeric inputs even when values are set programmatically.
      const presetPatch: PresetUpdate = {};
      presetPatch.maxContext = Number.isFinite(contextTokens)
        ? Math.min(2_000_000, Math.max(1_000, contextTokens))
        : 16_000;
      presetPatch.maxResponse = Number.isFinite(responseTokens)
        ? Math.min(8_192, Math.max(100, responseTokens))
        : 1_000;

      // Provider & model setup. aiModel stores Risu's registry ID, not always the API model slug.
      if (selectedProvider === "claude") {
        const targetModel = trimmedModel || "claude-sonnet-4-6";
        presetPatch.aiModel = targetModel;
        presetPatch.subModel = targetModel;
        if (trimmedApiKey) await sql.setting.set("claudeAPIKey", trimmedApiKey);
        await sql.setting.set("claudeCachingExperimental", true);
      } else if (selectedProvider === "openai") {
        const apiModel = trimmedModel || "gpt-4o";
        const targetModel =
          apiModel === "gpt-4o"
            ? "gpt4o"
            : apiModel === "gpt-4o-mini"
              ? "gpt4om"
              : apiModel;
        presetPatch.aiModel = targetModel;
        presetPatch.subModel = targetModel;
        if (trimmedApiKey) await sql.setting.set("openAIKey", trimmedApiKey);
      } else if (selectedProvider === "gemini") {
        const targetModel = trimmedModel || "gemini-2.5-flash";
        presetPatch.aiModel = targetModel;
        presetPatch.subModel = targetModel;
        if (trimmedApiKey) {
          const google = (await sql.setting.get("google")) ?? {
            accessToken: "",
            projectId: "",
          };
          await sql.setting.set("google", {
            ...google,
            accessToken: trimmedApiKey,
          });
        }
      } else if (selectedProvider === "openrouter") {
        const targetModel = trimmedModel || "anthropic/claude-sonnet-4.6";
        presetPatch.aiModel = "openrouter";
        presetPatch.subModel = "openrouter";
        presetPatch.openrouterRequestModel = targetModel;
        presetPatch.openrouterSubRequestModel = targetModel;
        if (trimmedApiKey) await sql.setting.set("openrouterKey", trimmedApiKey);
      } else if (selectedProvider === "reverse_proxy") {
        presetPatch.aiModel = "reverse_proxy";
        presetPatch.subModel = "reverse_proxy";
        if (trimmedUrl) presetPatch.forceReplaceUrl = trimmedUrl;
        if (trimmedModel) {
          presetPatch.customProxyRequestModel = trimmedModel;
          presetPatch.customProxySubRequestModel = trimmedModel;
        }
        if (trimmedApiKey) presetPatch.proxyKey = trimmedApiKey;
      } else if (selectedProvider === "ollama") {
        presetPatch.aiModel = "ollama-hosted";
        presetPatch.subModel = "ollama-hosted";
        if (trimmedModel) {
          await sql.setting.set("ollamaModel", trimmedModel);
          await sql.setting.set("ollamaSubModel", trimmedModel);
        }
        if (trimmedUrl) await sql.setting.set("ollamaURL", trimmedUrl);
        await sql.setting.set("ollamaModelSource", "local");
      } else if (selectedProvider === "horde") {
        presetPatch.aiModel = "horde:::auto";
        presetPatch.subModel = "horde:::auto";
        if (trimmedApiKey) {
          const horde = (await sql.setting.get("hordeConfig")) ?? {
            apiKey: "",
            model: "",
            softPrompt: "",
          };
          await sql.setting.set("hordeConfig", {
            ...horde,
            apiKey: trimmedApiKey,
          });
        }
      }
      if (Object.keys(presetPatch).length > 0) {
        const activePreset = await sql.preset.active.get();
        if (activePreset) {
          await activePreset.update(presetPatch);
        } else {
          const first = await sql.preset.list({ offset: 0, limit: 1 });
          if (first.length > 0) {
            await sql.preset.update(first[0].id, presetPatch);
          }
        }
      }

      // Translation setup
      if (chatLang !== 0) {
        const curLang = (await sql.setting.get("language")) || langCodeState;
        await sql.setting.set(
          "translator",
          curLang === "zh-Hant" ? "zh-TW" : curLang === "cn" ? "zh" : curLang,
        );
      }
      if (chatLang === 1) {
        await sql.setting.set("autoTranslate", true);
        await sql.setting.set("translatorType", "google");
        await sql.setting.set("useAutoTranslateInput", true);
      }

      // Persist the storage profile chosen (or defaulted) during onboarding so
      // the next refresh resolves it directly instead of re-probing.
      if (!isNodeServer && storageMode === "local") {
        storageProfiles.save(StorageProfileFactory.local());
      }

      await sql.setting.set("didFirstSetup", true);
    });
    updateTextThemeAndCSS();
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
        {#each languages as item}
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
        <!-- ================= STAGE 1: GATEWAY ================= -->
        {#if currentStage === "gateway"}
          <div class="flex flex-col gap-4 my-auto" in:fade={{ duration: 150 }}>
            <div>
              <h1
                class="text-xl md:text-2xl font-bold tracking-tight text-textcolor flex items-center gap-2"
              >
                <span>
                  {t(m.setup_welcomeTitle) ||
                    "Haejeok RisuAI에 오신 것을 환영합니다."}
                </span>
              </h1>
              <p class="text-textcolor2 text-xs md:text-sm mt-0.5">
                {t(m.setup_welcomeSubGreeting) ||
                  "원하시는 시작 방법을 선택해주세요."}
              </p>
            </div>

            <!-- Highlight Banner: Detected Local database.bin -->
            {#if detectedLocalDb}
              <div
                in:fly={{ y: 10, duration: 200 }}
                class="rounded-xl border border-blue-500/50 bg-blue-500/10 p-3.5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3"
              >
                <div class="flex items-start gap-3">
                  <div class="p-2 rounded-lg bg-blue-500/20 text-blue-400">
                    <Database class="w-4 h-4" />
                  </div>
                  <div>
                    <h3 class="font-bold text-sm text-textcolor">
                      {t(m.setup_detectedLegacyDbTitle) ||
                        "기존 저장 데이터(database.bin) 발견!"}
                    </h3>
                    <p class="text-xs text-textcolor2 mt-0.5">
                      {t(m.setup_migrationCharacters) || "캐릭터"}
                      {detectedLocalDb.stats.characterCount} · {t(m.setup_migrationChats) || "대화"}
                      {detectedLocalDb.stats.chatCount} · {t(m.setup_migrationPresets) || "프리셋"}
                      {detectedLocalDb.stats.presetCount}
                    </p>
                  </div>
                </div>

                <button
                  onclick={() => {
                    if (detectedLocalDb) void performMigration(detectedLocalDb);
                  }}
                  class="w-full sm:w-auto px-3.5 py-1.5 rounded-lg bg-darkbutton hover:bg-selected active:bg-selected border border-borderc/40 text-textcolor font-semibold text-xs transition-colors flex items-center justify-center gap-1.5 shrink-0"
                >
                  <span>
                    {t(m.setup_migrateDetectedBtn) || "바로 마이그레이션"}
                  </span>
                  <Zap class="w-3 h-3 text-textcolor2" />
                </button>
              </div>
            {/if}

            <!-- 2 Main Choice Cards -->
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-1">
              <!-- Option 1: Data Migration / Restore -->
              <button
                onclick={() => {
                  currentStage = "migration";
                }}
                class="text-left p-3.5 rounded-xl border border-borderc/40 bg-darkbutton/30 hover:bg-darkbutton/70 hover:border-borderc transition-all flex items-center justify-between group"
              >
                <div class="flex items-center gap-3 min-w-0">
                  <div
                    class="p-2 rounded-lg bg-blue-500/10 text-blue-400 border border-blue-500/20 shrink-0"
                  >
                    <Database class="w-4 h-4" />
                  </div>
                  <span
                    class="font-bold text-sm md:text-base text-textcolor break-keep"
                  >
                    {t(m.setup_gatewayMigrationTitle) || "데이터 가져오기"}
                  </span>
                </div>
                <ChevronRight
                  class="w-4 h-4 text-textcolor2 group-hover:text-blue-400 group-hover:translate-x-0.5 transition-all shrink-0 ml-2"
                />
              </button>

              <!-- Option 2: Quick AI Setup -->
              <button
                onclick={() => {
                  currentStage = "quick-setup";
                  quickStep = 1;
                }}
                class="text-left p-3.5 rounded-xl border border-borderc/40 bg-darkbutton/30 hover:bg-darkbutton/70 hover:border-borderc transition-all flex items-center justify-between group"
              >
                <div class="flex items-center gap-3 min-w-0">
                  <div
                    class="p-2 rounded-lg bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 shrink-0"
                  >
                    <Zap class="w-4 h-4" />
                  </div>
                  <span
                    class="font-bold text-sm md:text-base text-textcolor break-keep"
                  >
                    {t(m.setup_gatewayQuickSetupTitle) || "빠른 설정"}
                  </span>
                </div>
                <ChevronRight
                  class="w-4 h-4 text-textcolor2 group-hover:text-emerald-400 group-hover:translate-x-0.5 transition-all shrink-0 ml-2"
                />
              </button>
            </div>

            <!-- Storage Location Section -->
            {#if !isNodeServer}
              {#if storageMode === "remote"}
                <div
                  class="flex items-center justify-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs font-semibold text-emerald-300"
                >
                  <Server class="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {t(m.setup_storageConnectedBadge) || "서버 사용 중"}
                  </span>
                </div>
              {:else}
                <button
                  type="button"
                  onclick={() => {
                    showStorageForm = true;
                    storageError = "";
                  }}
                  class="w-full flex items-center justify-center gap-2 rounded-xl border border-borderc/40 bg-darkbutton/30 hover:bg-darkbutton/70 px-3.5 py-2.5 text-xs md:text-sm font-bold text-textcolor transition-colors"
                >
                  <Server class="w-4 h-4 text-textcolor2" />
                  <span>
                    {t(m.setup_storageRemoteLabel) ||
                      "셀프 호스트 서버 연결 (베타)"}
                  </span>
                  <ChevronRight class="w-3.5 h-3.5 text-textcolor2" />
                </button>
              {/if}
            {/if}

            <!-- Option 3: Skip / Explore directly -->
            <div class="flex justify-end mt-1">
              <button
                data-testid="setup-skip-button"
                onclick={finishAndEnterApp}
                class="text-xs text-textcolor2 hover:text-textcolor px-2.5 py-1 rounded hover:bg-darkbutton transition-colors flex items-center gap-1"
              >
                <span>{t(m.setup_gatewaySkipTitle)}</span>
                <ArrowRight class="w-3 h-3" />
              </button>
            </div>
          </div>
        {/if}

        <!-- ================= STAGE 2: MIGRATION ================= -->
        {#if currentStage === "migration"}
          <div class="flex flex-col gap-3.5" in:fade={{ duration: 150 }}>
            <!-- Top Navigation Header -->
            <div
              class="flex items-center justify-between border-b border-borderc pb-2.5"
            >
              <button
                onclick={() => {
                  if (!isMigrating) {
                    currentStage = "gateway";
                    migrationError = null;
                  }
                }}
                disabled={isMigrating}
                class="text-xs text-textcolor2 hover:text-textcolor flex items-center gap-1 disabled:opacity-50 transition-colors"
              >
                <ArrowLeft class="w-3.5 h-3.5" />
                <span>{t(m.setup_prevStep) || "이전으로"}</span>
              </button>
              <h2
                class="font-bold text-xs md:text-sm text-textcolor flex items-center gap-1.5"
              >
                <Database class="w-4 h-4 text-blue-400" />
                <span>
                  {t(m.setup_gatewayMigrationTitle) || "데이터 마이그레이션"}
                </span>
              </h2>
            </div>

            <!-- Error Alert Banner -->
            {#if migrationError}
              <div
                in:fly={{ y: -5, duration: 150 }}
                class="p-2.5 rounded-lg bg-red-500/10 border border-red-500/30 text-red-300 text-xs flex items-center gap-2"
              >
                <AlertCircle class="w-4 h-4 text-red-400 shrink-0" />
                <span>{migrationError}</span>
              </div>
            {/if}

            <!-- Sub-state 1: File selection / Drag-and-drop & Local Detection -->
            {#if !migrationDone}
              <div class="flex flex-col gap-3">
                <!-- Local detection quick load card (if available) -->
                {#if detectedLocalDb}
                  <div
                    class="p-3 rounded-xl border border-blue-500/40 bg-blue-500/10 flex items-center justify-between gap-3"
                  >
                    <div class="flex items-center gap-2.5">
                      <FolderCheck class="w-4 h-4 text-blue-400 shrink-0" />
                      <div>
                        <h4 class="font-bold text-xs text-textcolor">
                          {t(m.setup_detectedLegacyDbTitle) ||
                            "로컬 저장소에서 database.bin 감지됨"}
                        </h4>
                        <p class="text-[11px] text-textcolor2">
                          {t(m.setup_migrationCharacters) || "캐릭터"}
                          {detectedLocalDb.stats.characterCount} · {t(m.setup_migrationChats) || "대화"}
                          {detectedLocalDb.stats.chatCount}
                        </p>
                      </div>
                    </div>
                    {#if isMigrating}
                      <div
                        class="flex items-center gap-1.5 text-xs text-blue-400"
                      >
                        <RefreshCw class="w-3.5 h-3.5 animate-spin" />
                        <span>{migrationProgress}</span>
                      </div>
                    {:else}
                      <button
                        onclick={() => {
                          if (detectedLocalDb)
                            void performMigration(detectedLocalDb);
                        }}
                        class="px-3 py-1 rounded-lg bg-darkbutton hover:bg-selected active:bg-selected border border-borderc/40 text-textcolor font-medium text-xs transition-colors shrink-0"
                      >
                        {t(m.setup_startMigrationBtn) || "바로 복원하기"}
                      </button>
                    {/if}
                  </div>
                {/if}

                <!-- Interactive Drag & Drop Area (Reuses LoadLocalBackup & restoreLocalBackupFile) -->
                <!-- svelte-ignore a11y_click_events_have_key_events -->
                <!-- svelte-ignore a11y_no_static_element_interactions -->
                <div
                  ondragover={(e) => {
                    e.preventDefault();
                    isDragging = true;
                  }}
                  ondragleave={() => {
                    isDragging = false;
                  }}
                  ondrop={handleDrop}
                  onclick={() => LoadLocalBackup()}
                  class="border border-dashed rounded-xl p-6 flex flex-col items-center justify-center text-center cursor-pointer transition-colors gap-2.5 {isDragging
                    ? 'border-blue-400 bg-blue-500/10'
                    : 'border-borderc bg-darkbutton/30 hover:border-blue-400/60'}"
                >
                  <div
                    class="relative flex h-24 w-24 items-center justify-center"
                  >
                    <AirisuMascot
                      variant="progress"
                      decorative
                      className="h-24 w-24 drop-shadow-md"
                    />
                    <span
                      class="absolute bottom-1 right-0 rounded-full border border-borderc bg-darkbg p-1.5 text-blue-400 shadow-md"
                    >
                      <FileUp class="h-3.5 w-3.5" />
                    </span>
                  </div>
                  <div>
                    <h3 class="font-bold text-xs md:text-sm text-textcolor">
                      {t(m.setup_dropDatabaseBinTitle) ||
                        "백업 파일(.bin, .risubackup)을 여기에 끌어다 놓으세요"}
                    </h3>
                    <p class="text-[11px] text-textcolor2 mt-0.5">
                      {t(m.setup_dropDatabaseBinDesc) ||
                        "또는 클릭하여 파일 탐색기에서 백업 파일 선택"}
                    </p>
                  </div>
                  <button
                    type="button"
                    class="px-3 py-1 rounded-lg bg-darkbg border border-borderc text-xs font-semibold text-textcolor pointer-events-none"
                  >
                    {t(m.setup_selectFileBtn) || "파일 선택"}
                  </button>
                </div>
              </div>

              <!-- Sub-state 3: Migration Completed -->
            {:else if migrationDone}
              <div
                class="flex flex-col items-center justify-center text-center p-5 gap-3"
                in:scale={{ duration: 200 }}
              >
                <div
                  class="p-3 rounded-full bg-emerald-500/20 text-emerald-400 border border-emerald-500/30"
                >
                  <CheckCircle2 class="w-8 h-8" />
                </div>
                <div>
                  <h3 class="text-lg font-bold text-textcolor">
                    {t(m.setup_migrationSuccessTitle) || "마이그레이션 완료"}
                  </h3>
                  <p class="text-xs text-textcolor2 mt-0.5 max-w-sm">
                    {t(m.setup_migrationSuccessDesc) ||
                      "모든 캐릭터와 대화 기록이 새로운 고성능 SQL 저장소로 이전되었습니다."}
                  </p>
                </div>

                <button
                  onclick={finishAndEnterApp}
                  class="px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs md:text-sm transition-colors flex items-center gap-2 mt-1"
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
                {#each [1, 2, 3, 4] as s}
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
                  {#each providers as prov}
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
                          {#each curProv.models as m}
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
                      {#each contextPresets as cp}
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
      <div
        class="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
        in:fade={{ duration: 150 }}
      >
        <button
          type="button"
          tabindex="-1"
          class="fixed inset-0 cursor-default border-none outline-none -z-10"
          onclick={() => {
            showStorageForm = false;
            storageError = "";
          }}
          aria-label="Close modal"
        ></button>

        <div
          class="bg-darkbg border border-borderc/20 rounded-2xl p-5 md:p-6 w-full max-w-md shadow-2xl flex flex-col gap-4 relative z-10"
          in:scale={{ duration: 180, start: 0.96 }}
        >
          <!-- Modal Header -->
          <div
            class="flex items-center justify-between border-b border-borderc/15 pb-3"
          >
            <h2
              class="font-bold text-sm md:text-base text-textcolor flex items-center gap-2"
            >
              <div
                class="p-1.5 rounded-lg bg-blue-500/10 text-blue-400 border border-blue-500/20"
              >
                <Server class="w-4 h-4" />
              </div>
              <span>
                {t(m.setup_storageRemoteLabel) || "셀프 호스트 서버 연결 (베타)"}
              </span>
            </h2>
            <button
              type="button"
              onclick={() => {
                showStorageForm = false;
                storageError = "";
              }}
              class="hover:text-green-500 text-textcolor transition-colors cursor-pointer shrink-0 p-1 flex items-center justify-center"
              aria-label="Close"
            >
              <CircleXIcon size={settings.settingsCloseButtonSize || 24} />
            </button>
          </div>

          <!-- Form Content -->
          <form
            class="flex flex-col gap-3"
            onsubmit={(event) => {
              event.preventDefault();
              void connectRemoteStorage();
            }}
          >
            <label class="block">
              <span class="text-xs font-bold text-textcolor">
                {t(m.setup_storageServerUrlLabel) || "서버 주소"}
              </span>
              <input
                type="url"
                bind:value={storageUrl}
                placeholder={t(m.setup_storageServerUrlPlaceholder) ||
                  "https://risu.example.com"}
                autocomplete="url"
                class="mt-1 w-full px-3 py-2.5 rounded-xl bg-darkbutton/30 border border-borderc/20 text-textcolor text-xs focus:border-borderc/50 outline-none transition-colors"
              />
            </label>

            <label class="block">
              <span
                class="text-xs font-bold text-textcolor flex items-center gap-1.5"
              >
                <span>
                  {t(m.setup_storageServerPasswordLabel) || "서버 비밀번호"}
                </span>
                <Help
                  text={t(m.setup_storageServerPasswordDesc) ||
                    "비밀번호는 저장하지 않고 공개키 등록에만 사용해요."}
                />
              </span>
              <input
                type="password"
                bind:value={storagePassword}
                autocomplete="current-password"
                class="mt-1 w-full px-3 py-2.5 rounded-xl bg-darkbutton/30 border border-borderc/20 text-textcolor text-xs focus:border-borderc/50 outline-none transition-colors"
              />
            </label>

            <div
              class="flex items-center gap-1.5 text-xs text-textcolor select-none"
            >
              <label class="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  bind:checked={storageAllowInsecureHttp}
                  class="rounded"
                />
                <span>
                  {t(m.setup_storageInsecureHttpLabel) ||
                    "안전하지 않은 HTTP 허용"}
                </span>
              </label>
              <Help
                text={t(m.setup_storageInsecureHttpHelp) ||
                  "HTTP 허용 시 비암호화 통신이 가능하지만, 네트워크 상에서 내용과 인증 정보가 노출될 수 있어요."}
              />
            </div>

            {#if storageError}
              <p
                class="rounded-xl bg-red-500/10 border border-red-500/30 p-2.5 text-xs text-red-300 break-words"
              >
                {storageError}
              </p>
            {/if}

            <div class="pt-2">
              <button
                type="submit"
                class="w-full py-2.5 rounded-xl bg-selected hover:bg-selected/90 font-bold text-xs text-textcolor disabled:opacity-50 flex items-center justify-center gap-1.5 transition-colors"
                disabled={storageConnecting || !storageUrl.trim()}
              >
                {#if storageConnecting}
                  <RefreshCw class="w-3 h-3 animate-spin" />
                  <span>{t(m.setup_storageConnecting) || "연결 확인 중..."}</span>
                {:else}
                  <span>{t(m.setup_storageConnectUse) || "연결"}</span>
                {/if}
              </button>
            </div>
          </form>
        </div>
      </div>
    {/if}
  </div>
{/if}
