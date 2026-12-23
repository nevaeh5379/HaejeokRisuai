<script lang="ts">
  import { fade, fly } from "svelte/transition";
  import {
    ArrowRight,
    ChevronRight,
    Database,
    Server,
    Zap,
  } from "@lucide/svelte";
  import * as m from "src/paraglide/messages";
  import { isNodeServer } from "src/ts/core/platform";
  import type { LegacyDatabaseInfo } from "src/ts/storage/database/migration";
  import type { WelcomeStage } from "./WelcomeRisuConfig";

  interface Props {
    currentStage: WelcomeStage;
    quickStep: number;
    detectedLocalDb: LegacyDatabaseInfo | null;
    storageMode: "local" | "remote";
    t: (fn: () => string) => string;
    onMigrate: (info: LegacyDatabaseInfo) => void;
    onOpenStorage: () => void;
    onFinish: () => void;
  }

  let {
    currentStage = $bindable(),
    quickStep = $bindable(),
    detectedLocalDb,
    storageMode,
    t,
    onMigrate,
    onOpenStorage,
    onFinish,
  }: Props = $props();
</script>

{#if currentStage === "gateway"}
  <div class="flex flex-col gap-4 my-auto" in:fade={{ duration: 150 }}>
    <div>
      <h1
        class="text-xl md:text-2xl font-bold tracking-tight text-textcolor flex items-center gap-2"
      >
        <span>
          {t(m.setup_welcomeTitle) || "Haejeok RisuAI에 오신 것을 환영합니다."}
        </span>
      </h1>
      <p class="text-textcolor2 text-xs md:text-sm mt-0.5">
        {t(m.setup_welcomeSubGreeting) || "원하시는 시작 방법을 선택해주세요."}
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
          onclick={() => onMigrate(detectedLocalDb)}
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
          <span class="font-bold text-sm md:text-base text-textcolor break-keep">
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
          <span class="font-bold text-sm md:text-base text-textcolor break-keep">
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
          <span>{t(m.setup_storageConnectedBadge) || "서버 사용 중"}</span>
        </div>
      {:else}
        <button
          type="button"
          onclick={onOpenStorage}
          class="w-full flex items-center justify-center gap-2 rounded-xl border border-borderc/40 bg-darkbutton/30 hover:bg-darkbutton/70 px-3.5 py-2.5 text-xs md:text-sm font-bold text-textcolor transition-colors"
        >
          <Server class="w-4 h-4 text-textcolor2" />
          <span>
            {t(m.setup_storageRemoteLabel) || "셀프 호스트 서버 연결 (베타)"}
          </span>
          <ChevronRight class="w-3.5 h-3.5 text-textcolor2" />
        </button>
      {/if}
    {/if}

    <!-- Option 3: Skip / Explore directly -->
    <div class="flex justify-end mt-1">
      <button
        data-testid="setup-skip-button"
        onclick={onFinish}
        class="text-xs text-textcolor2 hover:text-textcolor px-2.5 py-1 rounded hover:bg-darkbutton transition-colors flex items-center gap-1"
      >
        <span>{t(m.setup_gatewaySkipTitle)}</span>
        <ArrowRight class="w-3 h-3" />
      </button>
    </div>
  </div>
{/if}
