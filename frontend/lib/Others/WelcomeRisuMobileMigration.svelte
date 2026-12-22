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
  import { LoadLocalBackup } from "src/ts/drive/backup/local";
  import type { LegacyDatabaseInfo } from "src/ts/storage/database/migration";
  import AirisuMascot from "../UI/AirisuMascot.svelte";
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
</script>

    <!-- ================= STAGE 2: MIGRATION ================= -->
    {#if currentStage === "migration"}
      <div
        class="flex-1 flex flex-col justify-between gap-3"
        in:fade={{ duration: 150 }}
      >
        <!-- Mobile Top Navigation Header -->
        <div
          class="flex items-center justify-between border-b border-borderc/60 pb-2"
        >
          <button
            onclick={() => {
              if (!isMigrating) {
                currentStage = "gateway";
                migrationError = null;
              }
            }}
            disabled={isMigrating}
            class="text-xs text-textcolor2 hover:text-textcolor flex items-center gap-1 py-1 px-2 rounded-lg bg-darkbutton/50 disabled:opacity-50 transition-colors"
          >
            <ArrowLeft class="w-3.5 h-3.5" />
            <span>{t(m.setup_prevStep) || "이전"}</span>
          </button>

          <h2
            class="font-bold text-xs text-textcolor flex items-center gap-1.5"
          >
            <Database class="w-3.5 h-3.5 text-blue-400" />
            <span>
              {t(m.setup_gatewayMigrationTitle) || "데이터 마이그레이션"}
            </span>
          </h2>
        </div>

        <!-- Error Alert Banner -->
        {#if migrationError}
          <div
            in:fly={{ y: -5, duration: 150 }}
            class="p-2.5 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs flex items-center gap-2"
          >
            <AlertCircle class="w-4 h-4 text-red-400 shrink-0" />
            <span>{migrationError}</span>
          </div>
        {/if}

        {#if !migrationDone}
          <div class="flex flex-col gap-3">
            <!-- Local Detection Quick Load Card -->
            {#if detectedLocalDb}
              <div
                class="p-3 rounded-2xl border border-blue-500/40 bg-blue-500/10 flex flex-col gap-2"
              >
                <div class="flex items-center gap-2">
                  <FolderCheck class="w-4 h-4 text-blue-400 shrink-0" />
                  <div class="flex-1 min-w-0">
                    <h4 class="font-bold text-xs text-textcolor">
                      {t(m.setup_detectedLegacyDbTitle) ||
                        "로컬 저장소에서 database.bin 감지됨"}
                    </h4>
                    <p class="text-[11px] text-textcolor2 truncate">
                      {t(m.setup_migrationCharacters) || "캐릭터"}
                      {detectedLocalDb.stats.characterCount} · {t(m.setup_migrationChats) || "대화"}
                      {detectedLocalDb.stats.chatCount}
                    </p>
                  </div>
                </div>

                {#if isMigrating}
                  <div
                    class="flex items-center justify-center gap-2 py-2 text-xs text-blue-400 font-semibold"
                  >
                    <RefreshCw class="w-3.5 h-3.5 animate-spin" />
                    <span>{migrationProgress}</span>
                  </div>
                {:else}
                  <button
                    onclick={() => {
                      onMigrate(detectedLocalDb);
                    }}
                    class="w-full py-2 rounded-xl bg-darkbutton hover:bg-selected active:bg-selected border border-borderc text-textcolor font-semibold text-xs active:scale-[0.98] transition-all shadow-sm"
                  >
                    {t(m.setup_startMigrationBtn) || "바로 복원하기"}
                  </button>
                {/if}
              </div>
            {/if}

            <!-- Mobile Touch-friendly File Upload Card -->
            <button
              type="button"
              onclick={() => LoadLocalBackup()}
              class="border-2 border-dashed border-borderc rounded-2xl p-5 flex flex-col items-center justify-center text-center bg-darkbg active:border-borderc active:bg-darkbutton/30 transition-all gap-2.5 shadow-sm"
            >
              <div class="relative flex h-20 w-20 items-center justify-center">
                <AirisuMascot
                  variant="progress"
                  decorative
                  className="h-20 w-20 drop-shadow-sm"
                />
                <span
                  class="absolute bottom-0 right-0 rounded-full border border-borderc bg-darkbg p-1 text-textcolor2 shadow-md"
                >
                  <FileUp class="h-3.5 w-3.5" />
                </span>
              </div>

              <div>
                <h3 class="font-bold text-xs text-textcolor">
                  {t(m.setup_selectFileBtn) || "백업 파일 선택"} (.bin, .risum, .risubackup)
                </h3>
                <p class="text-[11px] text-textcolor2 mt-0.5">
                  {t(m.setup_dropDatabaseBinDesc) ||
                    "기기에서 백업 파일을 찾아 선택해 주세요."}
                </p>
              </div>

              <div
                class="px-4 py-1.5 rounded-xl bg-darkbutton border border-borderc text-xs font-semibold text-textcolor pointer-events-none mt-1"
              >
                {t(m.setup_selectFileBtn) || "파일 선택하기"}
              </div>
            </button>
          </div>

          <!-- Migration Completed -->
        {:else if migrationDone}
          <div
            class="flex flex-col items-center justify-center text-center p-4 gap-3"
            in:scale={{ duration: 200 }}
          >
            <div
              class="p-3 rounded-full bg-emerald-500/20 text-emerald-400 border border-emerald-500/30"
            >
              <CheckCircle2 class="w-8 h-8" />
            </div>
            <div>
              <h3 class="text-base font-bold text-textcolor">
                {t(m.setup_migrationSuccessTitle) || "마이그레이션 완료"}
              </h3>
              <p class="text-xs text-textcolor2 mt-0.5">
                {t(m.setup_migrationSuccessDesc) ||
                  "모든 캐릭터와 대화 기록이 고성능 SQL 저장소로 이전되었습니다."}
              </p>
            </div>

            <button
              onclick={onFinish}
              class="w-full py-3 rounded-xl bg-darkbutton hover:bg-selected active:bg-selected border border-borderc text-textcolor font-bold text-sm transition-all active:scale-[0.98] flex items-center justify-center gap-2 mt-2 shadow-sm"
            >
              <span>{t(m.setup_finishSetup) || "Haejeok RisuAI 시작하기"}</span>
              <ArrowRight class="w-4 h-4" />
            </button>
          </div>
        {/if}
      </div>
    {/if}

