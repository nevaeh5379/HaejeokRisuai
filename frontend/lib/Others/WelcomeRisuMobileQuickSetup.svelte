<script lang="ts">
  import { fade, fly, scale } from "svelte/transition";
  import {
    ArrowLeft,
    ArrowRight,
    Bot,
    CheckCircle2,
    ChevronDown,
    CircleXIcon,
  } from "@lucide/svelte";
  import * as m from "src/paraglide/messages";
  import ModelBrowser from "src/lib/UI/Model/ModelBrowser.svelte";
  import { getModelInfo } from "src/ts/model/modellist";
  import AirisuMascot from "../UI/AirisuMascot.svelte";
  import {
    WELCOME_CONTEXT_PRESETS,
    WELCOME_MOBILE_PROVIDERS,
    type WelcomeStage,
  } from "./WelcomeRisuConfig";
  import {
    resolveBrowserModelProvider,
    resolveQuickModelProvider,
  } from "./WelcomeRisuMobileLogic";

  interface Props {
    currentStage: WelcomeStage;
    quickStep: number;
    username: string;
    selectedProvider: string;
    modelName: string;
    customURL: string;
    apiKey: string;
    maxContext: number;
    maxResponse: number;
    chatLang: number;
    irisDialogue: string;
    closeButtonSize: number;
    t: (fn: () => string) => string;
    onFinish: () => void;
  }

  let {
    currentStage = $bindable(),
    quickStep = $bindable(),
    username = $bindable(),
    selectedProvider = $bindable(),
    modelName = $bindable(),
    customURL = $bindable(),
    apiKey = $bindable(),
    maxContext = $bindable(),
    maxResponse = $bindable(),
    chatLang = $bindable(),
    irisDialogue,
    closeButtonSize,
    t,
    onFinish,
  }: Props = $props();

  let showAdvanced = $state(false);
  let showModelBrowser = $state(false);
  const providers = WELCOME_MOBILE_PROVIDERS;
  const contextPresets = WELCOME_CONTEXT_PRESETS;

  /**
   * Selects a quick model and updates its matching provider.
   * 빠른 모델을 선택하고 해당 제공자를 갱신합니다.
   *
   * @param modelId - Selected model identifier. 선택한 모델 식별자입니다.
   */
  function selectModelQuick(modelId: string) {
    modelName = modelId;
    const provider = resolveQuickModelProvider(modelId);
    if (provider) {
      selectedProvider = provider;
    }
  }

  /**
   * Applies a model selected from the model browser.
   * 모델 브라우저에서 선택한 모델을 적용합니다.
   *
   * @param newModelId - Selected model identifier. 선택한 모델 식별자입니다.
   */
  function handleModelBrowserChange(newModelId: string) {
    modelName = newModelId;
    const provider = resolveBrowserModelProvider(newModelId);
    if (provider) {
      selectedProvider = provider;
    }
    showModelBrowser = false;
  }
</script>

    <!-- ================= STAGE 3: QUICK AI SETUP ================= -->
    {#if currentStage === "quick-setup"}
      <div
        class="flex-1 flex flex-col justify-between gap-3"
        in:fade={{ duration: 150 }}
      >
        <!-- Step Navigation Header (3 Steps) -->
        <div
          class="flex items-center justify-between border-b border-borderc/60 pb-2 shrink-0"
        >
          <button
            onclick={() => {
              if (quickStep > 1) {
                quickStep--;
              } else {
                currentStage = "gateway";
              }
            }}
            class="text-xs text-textcolor2 hover:text-textcolor flex items-center gap-1 py-1 px-2 rounded-lg bg-darkbutton/50 transition-colors"
          >
            <ArrowLeft class="w-3.5 h-3.5" />
            <span>{t(m.setup_prevStep) || "이전"}</span>
          </button>

          <!-- Step Indicators (3 Steps) -->
          <div class="flex items-center gap-1.5">
            {#each [1, 2, 3] as s (s)}
              <div
                class="h-1.5 rounded-full transition-all {quickStep === s
                  ? 'w-6 bg-selected border border-borderc'
                  : 'w-2 bg-borderc/50'}"
              ></div>
            {/each}
          </div>

          <span class="text-xs font-semibold text-textcolor2">
            {t(m.setup_stepIndicator) || "Step"}
            {quickStep}/3
          </span>
        </div>

        <!-- Sub-Step 1: Nickname Input (Centered Iris Hero + Clean Input + Bottom Action Button) -->
        {#if quickStep === 1}
          <div
            class="flex-1 flex flex-col justify-between py-2"
            in:fly={{ x: 8, duration: 150 }}
          >
            <!-- Central Hero: Airisu + Dialogue + Nickname Input -->
            <div
              class="flex flex-col items-center text-center gap-3.5 my-auto pt-2"
            >
              <!-- Mascot Sprite -->
              <div
                class="relative w-32 h-32 sm:w-40 sm:h-40 rounded-3xl overflow-hidden border border-borderc bg-textcolor/5 shadow-xl flex items-end justify-center p-1"
              >
                <AirisuMascot
                  variant="welcome"
                  alt="Airisu"
                  className="w-full h-full object-contain"
                  eager
                />
                <span
                  class="absolute bottom-2 right-2 px-1.5 py-0.5 rounded-lg bg-black/70 text-[10px] text-textcolor font-semibold border border-borderc"
                >
                  Airisu
                </span>
              </div>

              <!-- Hero Speech Bubble -->
              <div
                class="w-full max-w-sm bg-darkbg border border-borderc rounded-2xl p-3.5 shadow-sm text-xs leading-relaxed text-textcolor"
              >
                <div class="font-bold text-xs text-textcolor mb-1">
                  {t(m.setup_irisName) || "아이리스 (Iris)"}
                </div>
                <p class="text-textcolor/90 leading-normal">
                  {irisDialogue}
                </p>
              </div>

              <!-- Clean Nickname Input Field (No chips, no clutter) -->
              <div class="w-full max-w-sm mt-1">
                <input
                  type="text"
                  bind:value={username}
                  placeholder={t(m.setup_nicknameInputPlaceholder) ||
                    "사용하실 닉네임을 입력해주세요"}
                  class="w-full px-4 py-3.5 rounded-2xl bg-darkbutton/40 border border-borderc text-textcolor text-center text-base focus:border-borderc focus:ring-1 focus:ring-selected outline-none transition-colors"
                  onkeydown={(e) => {
                    if (e.key === "Enter" && username.trim()) quickStep = 2;
                  }}
                />
              </div>
            </div>

            <!-- Bottom Anchored Action Button -->
            <div class="mt-auto pt-4 border-t border-borderc/30 shrink-0">
              <button
                onclick={() => {
                  if (username.trim()) quickStep = 2;
                }}
                disabled={!username.trim()}
                class="w-full py-3.5 rounded-2xl bg-darkbutton hover:bg-selected active:bg-selected border border-borderc text-textcolor font-bold text-sm transition-all active:scale-[0.98] flex items-center justify-center gap-2 shadow-sm disabled:opacity-40 disabled:pointer-events-none"
              >
                <span>{t(m.setup_nextStep) || "다음 단계로"}</span>
                <ArrowRight class="w-4 h-4" />
              </button>
            </div>
          </div>

          <!-- Sub-Step 2: AI Model Selection & API Key (Clean Flat Layout - NO MULTI-NESTED BOXES & NO UNNECESSARY SCROLL) -->
        {:else if quickStep === 2}
          {@const curProv =
            providers.find((p) => p.id === selectedProvider) || providers[0]}
          <div
            class="flex-1 flex flex-col justify-between py-1 gap-3.5"
            in:fly={{ x: 8, duration: 150 }}
          >
            <div class="flex flex-col gap-3.5">
              <!-- Title -->
              <div>
                <h3 class="text-base font-bold text-textcolor">
                  AI 모델 및 API 키 설정
                </h3>
              </div>

              <!-- Quick Model Selector Bar -->
              <div class="flex flex-col gap-1.5">
                <div class="flex items-center justify-between text-xs">
                  <span class="font-semibold text-textcolor">AI 모델</span>
                  <button
                    type="button"
                    onclick={() => (showModelBrowser = true)}
                    class="text-textcolor2 hover:text-textcolor underline text-[11px]"
                  >
                    기존 모델 브라우저에서 찾기
                  </button>
                </div>

                <!-- 4 Quick Choice Buttons -->
                <div class="grid grid-cols-4 gap-1.5">
                  <button
                    type="button"
                    onclick={() => selectModelQuick("claude-sonnet-4-6")}
                    class="py-2 px-1 rounded-xl text-xs text-center border transition-all {modelName ===
                    'claude-sonnet-4-6'
                      ? 'bg-selected text-textcolor border-borderc font-bold shadow-xs'
                      : 'bg-darkbutton/40 border-borderc/60 text-textcolor2'}"
                  >
                    Claude
                  </button>
                  <button
                    type="button"
                    onclick={() => selectModelQuick("gpt-4o")}
                    class="py-2 px-1 rounded-xl text-xs text-center border transition-all {modelName ===
                    'gpt-4o'
                      ? 'bg-selected text-textcolor border-borderc font-bold shadow-xs'
                      : 'bg-darkbutton/40 border-borderc/60 text-textcolor2'}"
                  >
                    GPT-4o
                  </button>
                  <button
                    type="button"
                    onclick={() => selectModelQuick("gemini-2.5-flash")}
                    class="py-2 px-1 rounded-xl text-xs text-center border transition-all {modelName ===
                    'gemini-2.5-flash'
                      ? 'bg-selected text-textcolor border-borderc font-bold shadow-xs'
                      : 'bg-darkbutton/40 border-borderc/60 text-textcolor2'}"
                  >
                    Gemini
                  </button>
                  <button
                    type="button"
                    onclick={() => (showModelBrowser = true)}
                    class="py-2 px-1 rounded-xl text-xs text-center border bg-darkbutton/40 border-borderc/60 text-textcolor2 hover:text-textcolor"
                  >
                    브라우저...
                  </button>
                </div>

                <!-- Current Model Display & Direct Change Button -->
                <button
                  type="button"
                  onclick={() => (showModelBrowser = true)}
                  class="w-full px-3.5 py-2.5 rounded-xl bg-darkbutton/30 border border-borderc text-left flex items-center justify-between transition-colors hover:bg-darkbutton/60 mt-0.5"
                >
                  <div class="flex flex-col min-w-0 pr-2">
                    <span class="font-bold text-xs text-textcolor truncate">
                      {getModelInfo(modelName).name || modelName}
                    </span>
                    <span
                      class="text-[10px] text-textcolor2 font-mono truncate"
                    >
                      {modelName}
                    </span>
                  </div>
                  <span
                    class="text-[10px] px-2 py-1 rounded-lg bg-darkbutton border border-borderc text-textcolor font-medium shrink-0"
                  >
                    변경
                  </span>
                </button>
              </div>

              <!-- API Key Input Field (Clean single input, NO extra card nesting!) -->
              <div class="flex flex-col gap-1.5">
                <div class="flex items-center justify-between text-xs">
                  <span class="font-semibold text-textcolor">
                    {curProv.name} API 키
                  </span>
                  {#if curProv.keyLink}
                    <a
                      href={curProv.keyLink}
                      target="_blank"
                      rel="noreferrer"
                      class="text-[11px] text-textcolor2 hover:text-textcolor underline"
                    >
                      키 발급 페이지
                    </a>
                  {/if}
                </div>

                <input
                  type="password"
                  bind:value={apiKey}
                  placeholder={curProv.keyPlaceholder || "API 키를 입력하세요"}
                  class="w-full px-3.5 py-2.5 rounded-xl bg-darkbutton/40 border border-borderc text-textcolor text-xs focus:border-borderc focus:ring-1 focus:ring-selected outline-none transition-colors"
                />
                <span class="text-[10px] text-textcolor2 leading-tight">
                  키는 기기 내부에만 저장됩니다. (지금 비워두셔도 됩니다)
                </span>

                <!-- Custom URL for Ollama / Reverse Proxy -->
                {#if selectedProvider === "reverse_proxy" || selectedProvider === "ollama"}
                  <div
                    class="flex flex-col gap-1 pt-1.5 mt-1 border-t border-borderc/40"
                  >
                    <span class="text-xs font-semibold text-textcolor">
                      엔드포인트 URL
                    </span>
                    <input
                      type="text"
                      bind:value={customURL}
                      placeholder={selectedProvider === "ollama"
                        ? "http://127.0.0.1:11434"
                        : "https://api.openai.com/v1"}
                      class="w-full px-3.5 py-2.5 rounded-xl bg-darkbutton/40 border border-borderc text-textcolor text-xs focus:border-borderc focus:ring-1 focus:ring-selected outline-none transition-colors"
                    />
                  </div>
                {/if}
              </div>

              <!-- Collapsible Advanced Settings (No nested cards!) -->
              <div class="flex flex-col gap-2">
                <button
                  type="button"
                  onclick={() => (showAdvanced = !showAdvanced)}
                  class="text-left text-xs text-textcolor2 hover:text-textcolor flex items-center gap-1 py-0.5 transition-colors"
                >
                  <span>세부 옵션 (컨텍스트 토큰, 번역 모드)</span>
                  <ChevronDown
                    class="w-3 h-3 transition-transform duration-150 {showAdvanced
                      ? 'rotate-180'
                      : ''}"
                  />
                </button>

                {#if showAdvanced}
                  <div
                    class="flex flex-col gap-3 pt-1 border-t border-borderc/30"
                    in:fade={{ duration: 120 }}
                  >
                    <!-- Manual Model ID Input -->
                    <div class="flex flex-col gap-1">
                      <span class="text-[11px] font-semibold text-textcolor">
                        모델 ID 직접 입력
                      </span>
                      <input
                        type="text"
                        bind:value={modelName}
                        placeholder="예: claude-3-7-sonnet"
                        class="w-full px-3 py-2 rounded-lg bg-darkbutton/40 border border-borderc text-textcolor text-xs focus:border-borderc focus:ring-1 focus:ring-selected outline-none transition-colors"
                      />
                    </div>

                    <!-- Context Token Setting -->
                    <div class="flex flex-col gap-1">
                      <div class="flex items-center justify-between">
                        <span class="text-[11px] font-semibold text-textcolor">
                          최대 컨텍스트 토큰
                        </span>
                        <span class="text-[10px] text-textcolor2 font-medium">
                          {maxContext.toLocaleString()}
                        </span>
                      </div>
                      <div class="grid grid-cols-6 gap-1">
                        {#each contextPresets as cp (cp.value)}
                          <button
                            type="button"
                            onclick={() => (maxContext = cp.value)}
                            class="py-1 rounded text-[10px] border text-center font-medium transition-colors {maxContext ===
                            cp.value
                              ? 'bg-selected text-textcolor border-borderc font-semibold'
                              : 'bg-darkbutton/40 border-borderc/60 text-textcolor2'}"
                          >
                            {cp.label}
                          </button>
                        {/each}
                      </div>
                    </div>

                    <!-- Chat Translation Mode Tabs -->
                    <div class="flex flex-col gap-1">
                      <span class="text-[11px] font-semibold text-textcolor">
                        채팅 번역 모드
                      </span>
                      <div class="grid grid-cols-3 gap-1">
                        <button
                          type="button"
                          onclick={() => (chatLang = 0)}
                          class="py-1.5 rounded-lg border text-[10px] font-medium transition-colors {chatLang ===
                          0
                            ? 'bg-selected text-textcolor border-borderc font-semibold'
                            : 'bg-darkbutton/40 border-borderc/60 text-textcolor2'}"
                        >
                          영어 원문
                        </button>
                        <button
                          type="button"
                          onclick={() => (chatLang = 1)}
                          class="py-1.5 rounded-lg border text-[10px] font-medium transition-colors {chatLang ===
                          1
                            ? 'bg-selected text-textcolor border-borderc font-semibold'
                            : 'bg-darkbutton/40 border-borderc/60 text-textcolor2'}"
                        >
                          자동 번역
                        </button>
                        <button
                          type="button"
                          onclick={() => (chatLang = 2)}
                          class="py-1.5 rounded-lg border text-[10px] font-medium transition-colors {chatLang ===
                          2
                            ? 'bg-selected text-textcolor border-borderc font-semibold'
                            : 'bg-darkbutton/40 border-borderc/60 text-textcolor2'}"
                        >
                          직접 입력
                        </button>
                      </div>
                    </div>
                  </div>
                {/if}
              </div>
            </div>

            <!-- Sub-Step 2 Buttons (At bottom, no scroll needed!) -->
            <div
              class="flex items-center gap-2 pt-2 border-t border-borderc/40 mt-auto"
            >
              <button
                onclick={() => (quickStep = 1)}
                class="w-1/3 py-2.5 rounded-xl border border-borderc text-xs font-semibold text-textcolor2 active:bg-darkbutton transition-colors text-center"
              >
                이전
              </button>

              <button
                onclick={() => (quickStep = 3)}
                class="w-2/3 py-2.5 rounded-xl bg-darkbutton hover:bg-selected active:bg-selected border border-borderc text-textcolor font-semibold text-xs transition-all active:scale-[0.98] flex items-center justify-center gap-1.5 shadow-sm"
              >
                <span>설정 완료하기</span>
                <ArrowRight class="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <!-- Sub-Step 3: All Ready Celebration -->
        {:else if quickStep === 3}
          <div
            class="flex flex-col items-center justify-center text-center p-4 gap-3 my-auto"
            in:scale={{ duration: 200 }}
          >
            <div
              class="p-3 rounded-full bg-selected/30 text-textcolor border border-borderc"
            >
              <CheckCircle2 class="w-8 h-8" />
            </div>
            <div>
              <h3 class="text-base font-bold text-textcolor">
                {t(m.setup_allDone) || "모든 설정이 완료되었습니다."}
              </h3>
              <p class="text-xs text-textcolor2 mt-1 max-w-xs leading-relaxed">
                {t(m.setup_allSetMessage) || "Haejeok RisuAI를 시작합니다."}
              </p>
            </div>

            <button
              onclick={onFinish}
              class="w-full py-3.5 rounded-2xl bg-darkbutton hover:bg-selected active:bg-selected border border-borderc text-textcolor font-bold text-sm shadow-sm active:scale-[0.98] transition-all flex items-center justify-center gap-2 mt-2"
            >
              <span>{t(m.setup_finishSetup) || "Haejeok RisuAI 시작하기"}</span>
              <ArrowRight class="w-4 h-4" />
            </button>
          </div>
        {/if}
      </div>
    {/if}

    <!-- Official Model Browser Modal -->
    {#if showModelBrowser}
      <div
        class="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex flex-col justify-end sm:justify-center p-0 sm:p-4"
        in:fade={{ duration: 150 }}
      >
        <div
          class="bg-bgcolor border border-borderc rounded-t-3xl sm:rounded-2xl max-h-[85vh] h-[80vh] flex flex-col p-4 shadow-2xl overflow-hidden"
          in:fly={{ y: 20, duration: 200 }}
        >
          <!-- Modal Header -->
          <div
            class="flex items-center justify-between pb-3 border-b border-borderc shrink-0"
          >
            <div class="flex items-center gap-2">
              <Bot class="w-4 h-4 text-textcolor" />
              <h3 class="font-bold text-sm text-textcolor">
                AI 모델 브라우저 (기존 공식 목록)
              </h3>
            </div>
            <button
              type="button"
              onclick={() => (showModelBrowser = false)}
              class="hover:text-green-500 text-textcolor transition-colors cursor-pointer shrink-0 p-1 flex items-center justify-center"
              aria-label="Close"
            >
              <CircleXIcon size={closeButtonSize || 24} />
            </button>
          </div>

          <!-- Official ModelBrowser Component -->
          <div class="flex-1 overflow-y-auto min-h-0 pt-3">
            <ModelBrowser
              bind:value={modelName}
              onChange={handleModelBrowserChange}
            />
          </div>
        </div>
      </div>
    {/if}
