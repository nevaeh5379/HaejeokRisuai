<script lang="ts">
  import { fade, fly, scale } from "svelte/transition";
  import {
    AlertCircle,
    ArrowLeft,
    ArrowRight,
    CheckCircle2,
    Database,
    FileUp,
    FolderCheck,
    RefreshCw,
  } from "@lucide/svelte";
  import * as m from "src/paraglide/messages";
  import {
    LoadLocalBackup,
    restoreLocalBackupFile,
  } from "src/ts/drive/backup/local";
  import type { LegacyDatabaseInfo } from "src/ts/storage/database/migration";
  import AirisuMascot from "../UI/AirisuMascot.svelte";
  import { getWelcomeErrorMessage } from "./WelcomeRisuPersistence";
  import type { WelcomeStage } from "./WelcomeRisuConfig";

  interface Props {
    currentStage: WelcomeStage;
    detectedLocalDb: LegacyDatabaseInfo | null;
    isMigrating: boolean;
    migrationProgress: string;
    migrationDone: boolean;
    migrationError: string | null;
    t: (fn: () => string) => string;
    onMigrate: (info: LegacyDatabaseInfo) => void;
    onFinish: () => void;
  }

  let {
    currentStage = $bindable(),
    detectedLocalDb,
    isMigrating,
    migrationProgress,
    migrationDone,
    migrationError = $bindable(),
    t,
    onMigrate,
    onFinish,
  }: Props = $props();

  let isDragging = $state(false);

  async function processSelectedFile(file: File) {
    migrationError = null;
    try {
      await restoreLocalBackupFile(file);
    } catch (error) {
      console.error("File restore error:", error);
      migrationError = getWelcomeErrorMessage(
        error,
        t(m.setup_migrationFailedDesc) || "파일을 읽는 중 오류가 발생했습니다.",
      );
    }
  }

  function handleDrop(e: DragEvent) {
    e.preventDefault();
    isDragging = false;
    const files = e.dataTransfer?.files;
    if (!files || files.length === 0) {
      return;
    }
    const file = files.item(0);
    if (file) {
      void processSelectedFile(file);
    }
  }
</script>

{#if currentStage === "migration"}
  <div class="flex flex-col gap-3.5" in:fade={{ duration: 150 }}>
    <!-- Top Navigation Header -->
    <div class="flex items-center justify-between border-b border-borderc pb-2.5">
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
      <h2 class="font-bold text-xs md:text-sm text-textcolor flex items-center gap-1.5">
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
              <div class="flex items-center gap-1.5 text-xs text-blue-400">
                <RefreshCw class="w-3.5 h-3.5 animate-spin" />
                <span>{migrationProgress}</span>
              </div>
            {:else}
              <button
                onclick={() => onMigrate(detectedLocalDb)}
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
          <div class="relative flex h-24 w-24 items-center justify-center">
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
          onclick={onFinish}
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
