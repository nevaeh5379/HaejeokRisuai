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
  import AirisuMascot from "../UI/AirisuMascot.svelte";
  import type { WelcomeStage } from "./WelcomeRisuConfig";

  interface Props {
    currentStage: WelcomeStage;
    quickStep: number;
    detectedLocalDb: LegacyDatabaseInfo | null;
    storageMode: "local" | "remote";
    irisDialogue: string;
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
    irisDialogue,
    t,
    onMigrate,
    onOpenStorage,
    onFinish,
  }: Props = $props();
</script>

    <!-- ================= STAGE 1: GATEWAY ================= -->
    {#if currentStage === "gateway"}
      <div
        class="flex-1 flex flex-col justify-between py-2 sm:py-4 gap-4"
        in:fade={{ duration: 150 }}
      >
        <!-- Central Iris Hero Section (Fills Vertical Space Elegantly) -->
        <div class="flex flex-col items-center text-center gap-3 my-auto pt-2">
          <!-- Large Mascot Sprite -->
          <div
            class="relative w-36 h-36 sm:w-44 sm:h-44 rounded-3xl overflow-hidden border border-borderc/30 bg-textcolor/5 shadow-xl flex items-end justify-center p-1"
          >
            <AirisuMascot
              variant="welcome"
              alt="Airisu"
              className="w-full h-full object-contain"
              eager
            />
            <span
              class="absolute bottom-2 right-2 px-1.5 py-0.5 rounded-lg bg-black/70 text-[10px] text-textcolor font-semibold border border-borderc/30"
            >
              Airisu
            </span>
          </div>

          <!-- Hero Speech Bubble -->
          <div
            class="w-full max-w-sm bg-darkbg border border-borderc/30 rounded-2xl p-3.5 shadow-sm text-xs leading-relaxed text-textcolor"
          >
            <div class="font-bold text-xs text-textcolor mb-1">
              {t(m.setup_irisName) || "아이리스 (Iris)"}
            </div>
            <p class="text-textcolor/90 leading-normal">
              {irisDialogue}
            </p>
          </div>
        </div>

        <!-- Action Cards & Bottom Links Section -->
        <div class="flex flex-col gap-3 w-full shrink-0 pb-1">
          <!-- Highlight Banner: Detected Local database.bin (Compact) -->
          {#if detectedLocalDb}
            <div
              in:fly={{ y: 10, duration: 200 }}
              class="rounded-2xl border border-blue-500/40 bg-blue-500/10 p-3 flex items-center justify-between gap-2"
            >
              <div class="flex items-center gap-2.5 min-w-0">
                <div
                  class="p-2 rounded-xl bg-blue-500/20 text-blue-400 shrink-0"
                >
                  <Database class="w-4 h-4" />
                </div>
                <div class="flex flex-col min-w-0">
                  <span class="font-bold text-xs text-textcolor truncate">
                    {t(m.setup_detectedLegacyDbTitle) || "기존 database.bin 발견"}
                  </span>
                  <span class="text-[11px] text-textcolor2 truncate">
                    {detectedLocalDb.stats.characterCount}
                    {t(m.setup_migrationCharacters) || "캐릭터"} · {detectedLocalDb
                      .stats.chatCount}
                    {t(m.setup_migrationChats) || "대화"}
                  </span>
                </div>
              </div>

              <button
                onclick={() => {
                  onMigrate(detectedLocalDb);
                }}
                class="px-3 py-1.5 rounded-xl bg-darkbutton hover:bg-selected border border-borderc/40 text-textcolor font-semibold text-xs shrink-0 transition-colors"
              >
                {t(m.setup_actionRestore) || "복원"}
              </button>
            </div>
          {/if}

          <!-- 2 Main Streamlined Cards -->
          <div class="flex flex-col gap-2.5">
            <!-- Choice 1: Quick AI Setup -->
            <button
              onclick={() => {
                currentStage = "quick-setup";
                quickStep = 1;
              }}
              class="text-left p-4 rounded-2xl border border-borderc/40 bg-darkbutton/30 hover:bg-selected/30 active:bg-selected/40 transition-all flex items-center justify-between shadow-sm"
            >
              <div class="flex items-center gap-3.5 min-w-0">
                <div
                  class="p-3 rounded-2xl bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 shrink-0"
                >
                  <Zap class="w-5 h-5" />
                </div>
                <span
                  class="font-bold text-sm text-textcolor whitespace-nowrap truncate"
                >
                  {t(m.setup_gatewayQuickSetupTitle) || "빠른 설정"}
                </span>
              </div>
              <ChevronRight class="w-5 h-5 text-textcolor2 shrink-0 ml-2" />
            </button>

            <!-- Choice 2: Data Migration / Restore -->
            <button
              onclick={() => {
                currentStage = "migration";
              }}
              class="text-left p-4 rounded-2xl border border-borderc/40 bg-darkbutton/30 hover:bg-selected/30 active:bg-selected/40 transition-all flex items-center justify-between shadow-sm"
            >
              <div class="flex items-center gap-3.5 min-w-0">
                <div
                  class="p-3 rounded-2xl bg-blue-500/10 text-blue-400 border border-blue-500/20 shrink-0"
                >
                  <Database class="w-5 h-5" />
                </div>
                <span
                  class="font-bold text-sm text-textcolor whitespace-nowrap truncate"
                >
                  {t(m.setup_gatewayMigrationTitle) || "데이터 가져오기"}
                </span>
              </div>
              <ChevronRight class="w-5 h-5 text-textcolor2 shrink-0 ml-2" />
            </button>
          </div>

          <!-- Storage Location Section -->
          {#if !isNodeServer}
            {#if storageMode === "remote"}
              <div
                class="flex items-center justify-center gap-2 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2.5 text-xs font-semibold text-emerald-300"
              >
                <Server class="w-3.5 h-3.5 shrink-0" />
                <span>{t(m.setup_storageConnectedBadge) || "서버 사용 중"}</span>
              </div>
            {:else}
              <button
                type="button"
                onclick={onOpenStorage}
                class="w-full flex items-center justify-center gap-2 rounded-2xl border border-borderc/40 bg-darkbutton/30 active:bg-darkbutton/70 px-3 py-3 text-sm font-bold text-textcolor transition-colors"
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

          <!-- Skip Action Link -->
          <div class="pt-1">
            <button
              data-testid="setup-skip-button"
              onclick={onFinish}
              class="w-full py-2.5 rounded-xl border border-transparent text-center text-xs text-textcolor2 hover:text-textcolor active:bg-darkbutton/50 transition-colors flex items-center justify-center gap-1"
            >
              <span>{t(m.setup_gatewaySkipTitle)}</span>
              <ArrowRight class="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    {/if}

