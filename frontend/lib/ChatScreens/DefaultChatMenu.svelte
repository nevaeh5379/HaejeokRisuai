<script lang="ts">
  import {
    ArrowDown,
    ArrowUp,
    BrainIcon,
    CameraIcon,
    CompassIcon,
    DatabaseIcon,
    DicesIcon,
    ExternalLinkIcon,
    FileText,
    GlobeIcon,
    ImagePlusIcon,
    MicOffIcon,
    PackageIcon,
    RefreshCcwIcon,
    ReplyIcon,
    SparkleIcon,
    StepForwardIcon,
  } from "@lucide/svelte";
  import {
    additionalChatMenu,
    easyPanelStore,
    hypaV3ModalOpen,
  } from "src/ts/core/stores.svelte";
  import { isTauriWindows } from "src/ts/core/platform";
  import { showHypaV2Alert } from "../../ts/gui/alert";
  import { getActiveOnboarding } from "src/ts/character/onboarding";
  import { openLogExporter } from "src/ts/logexporter/index";
  import * as m from "src/paraglide/messages";
  import type { CharacterFields } from "@risuai/protocol/domain/character.ts";
  import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
  import PluginDefinedIcon from "../Others/PluginDefinedIcon.svelte";
  import { isGroupCharacterLike } from "./chatHelpers";
  import {
    updateActiveChat,
    type DefaultChatSettings,
  } from "./defaultChatScreenHelpers";

  interface Props {
    settings: DefaultChatSettings;
    currentCharacter: CharacterFields;
    currentChatSession: ChatFields;
    canContinue: boolean;
    selectedCharacterIndex: number;
    selectedChatIndex: number;
    openChatList: boolean;
    openModuleList: boolean;
    onClose: () => void;
    onScrollToBeginning: () => void;
    onScrollToBottom: () => void;
    onRunAutoMode: () => void;
    onSendContinue: () => void;
    onSetBooleanSetting: (
      key: "useAutoTranslateInput" | "useAutoSuggestions",
      value: boolean,
    ) => Promise<void>;
    onScreenshot: () => void;
    onPostChatFile: () => Promise<void>;
    onOpenOnboarding: () => void;
    onReroll: () => void;
  }

  let {
    settings,
    currentCharacter,
    currentChatSession,
    canContinue,
    selectedCharacterIndex,
    selectedChatIndex,
    openChatList = $bindable(false),
    openModuleList = $bindable(false),
    onClose,
    onScrollToBeginning,
    onScrollToBottom,
    onRunAutoMode,
    onSendContinue,
    onSetBooleanSetting,
    onScreenshot,
    onPostChatFile,
    onOpenOnboarding,
    onReroll,
  }: Props = $props();

  let isGroupCharacter = $derived(isGroupCharacterLike(currentCharacter));
  let hasHypaMemory =
    $derived(
      ((settings.supaModelType !== "none" && settings.hypav2) ||
        settings.hypaV3) &&
        settings.showMenuHypaMemoryModal,
    );

  /** Opens the scroll-to-beginning action and closes the menu. */
  /** 맨 처음으로 스크롤 동작을 실행하고 메뉴를 닫습니다. */
  function handleScrollToBeginning(): void {
    onClose();
    onScrollToBeginning();
  }

  /** Opens the scroll-to-latest action and closes the menu. */
  /** 최신 메시지로 스크롤 동작을 실행하고 메뉴를 닫습니다. */
  function handleScrollToBottom(): void {
    onClose();
    onScrollToBottom();
  }

  /** Stops active text-to-speech playback. */
  /** 활성 텍스트 음성 재생을 중지합니다. */
  async function handleStopTts(): Promise<void> {
    const { stopTTS } = await import("src/ts/process/tts/tts");
    await stopTTS();
  }

  /** Sends a continue response when allowed and closes the menu. */
  /** 허용된 경우 이어쓰기 응답을 보내고 메뉴를 닫습니다. */
  function handleContinue(): void {
    if (!canContinue) return;
    onSendContinue();
  }

  /** Opens the chat list and closes the menu. */
  /** 채팅 목록을 열고 메뉴를 닫습니다. */
  function handleOpenChatList(): void {
    openChatList = true;
    onClose();
  }

  /** Toggles the pro tools easy panel. */
  /** 프로 도구 이지 패널을 토글합니다. */
  function handleEasyPanel(): void {
    easyPanelStore.open = !easyPanelStore.open;
  }

  /** Runs a plugin-provided chat menu callback and closes the menu. */
  /** 플러그인이 제공한 채팅 메뉴 콜백을 실행하고 메뉴를 닫습니다. */
  function handlePluginMenu(callback: () => void | Promise<void>): void {
    void callback();
    onClose();
  }

  /** Opens or initializes the hypa memory modal and closes the menu. */
  /** 하이파 메모리 모달을 열거나 초기화하고 메뉴를 닫습니다. */
  function handleHypaMemory(): void {
    if (settings.hypav2) {
      if (!currentChatSession.hypaV2Data) {
        void updateActiveChat({
          hypaV2Data: {
            lastMainChunkID: 0,
            mainChunks: [],
            chunks: [],
          },
        });
      }
      showHypaV2Alert();
    } else if (settings.hypaV3) {
      $hypaV3ModalOpen = true;
    }
    onClose();
  }

  /** Toggles the auto-translate input setting. */
  /** 자동 번역 입력 설정을 토글합니다. */
  async function handleToggleAutoTranslateInput(): Promise<void> {
    await onSetBooleanSetting(
      "useAutoTranslateInput",
      !settings.useAutoTranslateInput,
    );
  }

  /** Opens the log exporter modal. */
  /** 로그 내보내기 모달을 엽니다. */
  function handleOpenLogExporter(): void {
    openLogExporter();
  }

  /** Creates a desktop shortcut for the active chat on Windows Tauri. */
  /** Windows Tauri에서 활성 채팅의 데스크톱 바로 가기를 생성합니다. */
  async function handleCreateWindowsShortcut(): Promise<void> {
    onClose();
    const { createWindowsChatShortcut } =
      await import("src/ts/desktop/windowsShortcut");
    await createWindowsChatShortcut(
      selectedCharacterIndex,
      selectedChatIndex,
    );
  }

  /** Toggles the auto-suggestion setting. */
  /** 자동 제안 설정을 토글합니다. */
  async function handleToggleAutoSuggestions(): Promise<void> {
    await onSetBooleanSetting(
      "useAutoSuggestions",
      !settings.useAutoSuggestions,
    );
  }

  /** Initializes modules when needed, opens the module list, and closes the menu. */
  /** 필요 시 모듈을 초기화하고 모듈 목록을 연 뒤 메뉴를 닫습니다. */
  function handleOpenModules(): void {
    if (!currentChatSession.modules) {
      void updateActiveChat({ modules: [] });
    }
    openModuleList = true;
    onClose();
  }

  /** Opens onboarding and closes the menu. */
  /** 온보딩을 열고 메뉴를 닫습니다. */
  function handleOpenOnboarding(): void {
    onOpenOnboarding();
    onClose();
  }
</script>

<div
  class="{settings.fixedChatTextarea
    ? 'fixed'
    : 'absolute'} right-2 bottom-16 p-5 bg-darkbg flex flex-col gap-3 text-textcolor rounded-md rs-chat-menu-popover"
  onclick={(event) => {
    event.stopPropagation();
  }}
>
  <div
    class="flex items-center cursor-pointer hover:text-green-500 transition-colors"
    onclick={handleScrollToBeginning}
  >
    <ArrowUp />
    <span class="ml-2">{m.goToBeginning()}</span>
  </div>
  <div
    class="flex items-center cursor-pointer hover:text-green-500 transition-colors"
    onclick={handleScrollToBottom}
  >
    <ArrowDown />
    <span class="ml-2">{m.goToLatest()}</span>
  </div>
  {#if isGroupCharacter}
    <div
      class="flex items-center cursor-pointer hover:text-green-500 transition-colors"
      onclick={onRunAutoMode}
    >
      <DicesIcon />
      <span class="ml-2">{m.autoMode()}</span>
    </div>
  {/if}
  {#if currentCharacter.ttsMode === "webspeech" || currentCharacter.ttsMode === "elevenlab"}
    <div
      class="flex items-center cursor-pointer hover:text-green-500 transition-colors"
      onclick={() => {
        void handleStopTts();
      }}
    >
      <MicOffIcon />
      <span class="ml-2">{m.ttsStop()}</span>
    </div>
  {/if}
  <div
    class="flex items-center cursor-pointer hover:text-green-500 transition-colors"
    class:text-textcolor2={!canContinue}
    onclick={handleContinue}
  >
    <StepForwardIcon />
    <span class="ml-2">{m.continueResponse()}</span>
  </div>
  {#if settings.showMenuChatList}
    <div
      class="flex items-center cursor-pointer hover:text-green-500 transition-colors"
      onclick={handleOpenChatList}
    >
      <DatabaseIcon />
      <span class="ml-2">{m.chatList()}</span>
    </div>
  {/if}
  {#if settings.enableRisuaiProTools}
    <div
      class="flex items-center cursor-pointer hover:text-green-500 transition-colors"
      onclick={handleEasyPanel}
    >
      <SparkleIcon />
      <span class="ml-2">{m.easyPanel()}</span>
    </div>
  {/if}
  {#each additionalChatMenu as menu (menu.id)}
    <div
      class="flex items-center cursor-pointer hover:text-green-500 transition-colors"
      onclick={() => {
        handlePluginMenu(menu.callback);
      }}
    >
      <PluginDefinedIcon ico={menu} />
      <span class="ml-2">{menu.name}</span>
    </div>
  {/each}
  {#if hasHypaMemory}
    <div
      class="flex items-center cursor-pointer hover:text-green-500 transition-colors"
      onclick={handleHypaMemory}
    >
      <BrainIcon />
      <span class="ml-2">
        {settings.hypav2
          ? m.hypaMemoryV2Modal()
          : m.hypaMemoryV3Modal()}
      </span>
    </div>
  {/if}
  {#if settings.translator !== ""}
    <div
      class={"flex items-center cursor-pointer " +
        (settings.useAutoTranslateInput
          ? "text-green-500"
          : "lg:hover:text-green-500")}
      onclick={() => {
        void handleToggleAutoTranslateInput();
      }}
    >
      <GlobeIcon />
      <span class="ml-2">{m.autoTranslateInput()}</span>
    </div>
  {/if}
  <div
    class="flex items-center cursor-pointer hover:text-green-500 transition-colors"
    onclick={onScreenshot}
  >
    <CameraIcon />
    <span class="ml-2">{m.screenshot()}</span>
  </div>
  <div
    class="flex items-center cursor-pointer hover:text-green-500 transition-colors"
    onclick={handleOpenLogExporter}
  >
    <FileText />
    <span class="ml-2">로그 내보내기</span>
  </div>
  {#if isTauriWindows}
    <div
      class="flex items-center cursor-pointer hover:text-green-500 transition-colors"
      onclick={() => {
        void handleCreateWindowsShortcut();
      }}
    >
      <ExternalLinkIcon />
      <span class="ml-2">{m.createDesktopShortcut()}</span>
    </div>
  {/if}
  <div
    class="flex items-center cursor-pointer hover:text-green-500 transition-colors"
    onclick={() => {
      void onPostChatFile();
    }}
  >
    <ImagePlusIcon />
    <span class="ml-2">{m.postFile()}</span>
  </div>
  <div
    class={"flex items-center cursor-pointer " +
      (settings.useAutoSuggestions
        ? "text-green-500"
        : "lg:hover:text-green-500")}
    onclick={() => {
      void handleToggleAutoSuggestions();
    }}
  >
    <ReplyIcon />
    <span class="ml-2">{m.autoSuggest()}</span>
  </div>
  <div
    class="flex items-center cursor-pointer hover:text-green-500 transition-colors"
    onclick={handleOpenModules}
  >
    <PackageIcon />
    <span class="ml-2">{m.modules()}</span>
  </div>
  {#if getActiveOnboarding(currentCharacter)}
    <div
      class="flex items-center cursor-pointer hover:text-green-500 transition-colors"
      onclick={handleOpenOnboarding}
    >
      <CompassIcon />
      <span class="ml-2">{m.onboarding()}</span>
    </div>
  {/if}
  {#if settings.sideMenuRerollButton}
    <div
      class="flex items-center cursor-pointer hover:text-green-500 transition-colors"
      onclick={onReroll}
    >
      <RefreshCcwIcon />
      <span class="ml-2">{m.reroll()}</span>
    </div>
  {/if}
</div>
