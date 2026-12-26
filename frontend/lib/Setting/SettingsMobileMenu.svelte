<script lang="ts">
  import {
    AccessibilityIcon,
    ActivityIcon,
    ArchiveRestoreIcon,
    BotIcon,
    BoxIcon,
    BrainIcon,
    ChevronDown,
    CodeIcon,
    ContactIcon,
    DatabaseIcon,
    FileTextIcon,
    FilmIcon,
    HardDriveIcon,
    ImageIcon,
    KeyboardIcon,
    KeyIcon,
    LanguagesIcon,
    MessageSquareIcon,
    MonitorIcon,
    PackageIcon,
    Settings2Icon,
    SlidersHorizontal,
    SmileIcon,
    SparkleIcon,
    Volume2Icon,
    WaypointsIcon,
  } from "@lucide/svelte";
  import * as m from "src/paraglide/messages";
  import {
    additionalSettingsMenu,
    easyPanelStore,
    SettingsMenuIndex,
    mobileBotTargetStore,
  } from "src/ts/core/stores.svelte";
  import { isLite } from "src/ts/core/lite";
  import PluginDefinedIcon from "../Others/PluginDefinedIcon.svelte";
  import SettingsSearch from "./SettingsSearch.svelte";
  import type { SettingSearchResult } from "src/ts/setting/searchIndex";

  interface Props {
    dbExplorerOpen: boolean;
    storageExplorerOpen: boolean;
    pluginStorageExplorerOpen: boolean;
    enableRisuaiProTools: boolean;
    isRemoteStorage: boolean;
    hasLocalExplorers: boolean;
    onselect: (result: SettingSearchResult) => void;
  }

  let {
    dbExplorerOpen = $bindable(),
    storageExplorerOpen = $bindable(),
    pluginStorageExplorerOpen = $bindable(),
    enableRisuaiProTools,
    isRemoteStorage,
    hasLocalExplorers,
    onselect,
  }: Props = $props();

  type MobileCollapsibleGroup = "model" | "prompt" | "media" | "data";

  let openGroups = $state<Record<MobileCollapsibleGroup, boolean>>({
    model: true,
    prompt: false,
    media: false,
    data: false,
  });

  /**
   * Toggles the expanded state of a collapsible mobile settings group.
   * 접이식 모바일 설정 그룹의 펼침/접힘 상태를 전환함.
   *
   * @param group - Collapsible group key. 접이식 그룹 키.
   */
  function toggleGroup(group: MobileCollapsibleGroup): void {
    openGroups[group] = !openGroups[group];
  }
</script>

  <div
    class="flex flex-col gap-5 p-4 pb-[max(var(--risu-safe-area-inset-bottom),32px)]"
  >
    <SettingsSearch {onselect} />

    {#if !$isLite}
      <!-- Group 1: Chat -->
      <div class="flex flex-col gap-1.5">
        <span
          class="text-xs font-semibold text-textcolor2 uppercase tracking-wider px-2"
        >
          {m.settingsSectionChat()}
        </span>
        <div
          class="bg-darkbg rounded-2xl border border-darkborderc overflow-hidden divide-y divide-darkborderc/40 shadow-xs"
        >
          <!-- Model Settings (Collapsible) -->
          <button
            class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
            aria-expanded={openGroups.model}
            onclick={() => toggleGroup("model")}
            data-testid="settings-model-category-button"
          >
            <div class="flex items-center gap-3.5 min-w-0">
              <div
                class="w-8 h-8 rounded-lg bg-blue-500/15 text-blue-400 flex items-center justify-center shrink-0"
              >
                <BotIcon size={18} />
              </div>
              <span class="text-base font-medium text-textcolor truncate">
                {m.modelSettings()}
              </span>
            </div>
            <ChevronDown
              size={18}
              class="text-textcolor2/60 shrink-0 transition-transform duration-150 {openGroups.model
                ? 'rotate-180'
                : ''}"
            />
          </button>

          {#if openGroups.model}
            <div class="bg-bgcolor/30 divide-y divide-darkborderc/30">
              <button
                class="w-full flex items-center justify-between py-3 pl-10 pr-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                onclick={() => {
                  $mobileBotTargetStore = {
                    submenu: 0,
                    modelTab: "main",
                    title: m.mainModelCardTitle() || m.model(),
                  };
                  $SettingsMenuIndex = 1;
                }}
                data-testid="settings-main-model-button"
              >
                <div class="flex items-center gap-3 min-w-0">
                  <BotIcon size={16} class="text-blue-400 shrink-0" />
                  <span class="text-sm font-medium text-textcolor truncate">
                    {m.mainModelCardTitle() || m.model()}
                  </span>
                </div>
              </button>
              <button
                class="w-full flex items-center justify-between py-3 pl-10 pr-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                onclick={() => {
                  $mobileBotTargetStore = {
                    submenu: 0,
                    modelTab: "sub",
                    title: m.subModelCardTitle() || m.submodel(),
                  };
                  $SettingsMenuIndex = 1;
                }}
                data-testid="settings-sub-model-button"
              >
                <div class="flex items-center gap-3 min-w-0">
                  <SparkleIcon size={16} class="text-blue-400 shrink-0" />
                  <span class="text-sm font-medium text-textcolor truncate">
                    {m.subModelCardTitle() || m.submodel()}
                  </span>
                </div>
              </button>
              <button
                class="w-full flex items-center justify-between py-3 pl-10 pr-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                onclick={() => {
                  $mobileBotTargetStore = {
                    submenu: 0,
                    modelTab: "provider",
                    title: m.providerSettings() || "API & Providers",
                  };
                  $SettingsMenuIndex = 1;
                }}
                data-testid="settings-provider-button"
              >
                <div class="flex items-center gap-3 min-w-0">
                  <KeyIcon size={16} class="text-blue-400 shrink-0" />
                  <span class="text-sm font-medium text-textcolor truncate">
                    {m.providerSettings() || "API & Providers"}
                  </span>
                </div>
              </button>
              <button
                class="w-full flex items-center justify-between py-3 pl-10 pr-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                onclick={() => {
                  $mobileBotTargetStore = {
                    submenu: 1,
                    title: m.parameters(),
                  };
                  $SettingsMenuIndex = 1;
                }}
                data-testid="settings-parameters-button"
              >
                <div class="flex items-center gap-3 min-w-0">
                  <SlidersHorizontal size={16} class="text-blue-400 shrink-0" />
                  <span class="text-sm font-medium text-textcolor truncate">
                    {m.parameters()}
                  </span>
                </div>
              </button>
            </div>
          {/if}

          <!-- Prompt (Collapsible) -->
          <button
            class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
            aria-expanded={openGroups.prompt}
            onclick={() => toggleGroup("prompt")}
            data-testid="settings-prompt-category-button"
          >
            <div class="flex items-center gap-3.5 min-w-0">
              <div
                class="w-8 h-8 rounded-lg bg-indigo-500/15 text-indigo-400 flex items-center justify-center shrink-0"
              >
                <MessageSquareIcon size={18} />
              </div>
              <span class="text-base font-medium text-textcolor truncate">
                {m.prompt()}
              </span>
            </div>
            <ChevronDown
              size={18}
              class="text-textcolor2/60 shrink-0 transition-transform duration-150 {openGroups.prompt
                ? 'rotate-180'
                : ''}"
            />
          </button>

          {#if openGroups.prompt}
            <div class="bg-bgcolor/30 divide-y divide-darkborderc/30">
              <button
                class="w-full flex items-center justify-between py-3 pl-10 pr-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                onclick={() => {
                  $mobileBotTargetStore = { submenu: 0, title: m.template() };
                  $SettingsMenuIndex = 18;
                }}
                data-testid="settings-prompt-template-button"
              >
                <div class="flex items-center gap-3 min-w-0">
                  <FileTextIcon size={16} class="text-indigo-400 shrink-0" />
                  <span class="text-sm font-medium text-textcolor truncate">
                    {m.template()}
                  </span>
                </div>
              </button>
              <button
                class="w-full flex items-center justify-between py-3 pl-10 pr-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                onclick={() => {
                  $mobileBotTargetStore = { submenu: 1, title: m.promptDetails() };
                  $SettingsMenuIndex = 18;
                }}
                data-testid="settings-prompt-details-button"
              >
                <div class="flex items-center gap-3 min-w-0">
                  <Settings2Icon size={16} class="text-indigo-400 shrink-0" />
                  <span class="text-sm font-medium text-textcolor truncate">
                    {m.promptDetails()}
                  </span>
                </div>
              </button>
            </div>
          {/if}

          <!-- Media (Collapsible) -->
          <button
            class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
            aria-expanded={openGroups.media}
            onclick={() => toggleGroup("media")}
            data-testid="settings-media-category-button"
          >
            <div class="flex items-center gap-3.5 min-w-0">
              <div
                class="w-8 h-8 rounded-lg bg-amber-500/15 text-amber-400 flex items-center justify-center shrink-0"
              >
                <FilmIcon size={18} />
              </div>
              <span class="text-base font-medium text-textcolor truncate">
                {m.mediaSettings()}
              </span>
            </div>
            <ChevronDown
              size={18}
              class="text-textcolor2/60 shrink-0 transition-transform duration-150 {openGroups.media
                ? 'rotate-180'
                : ''}"
            />
          </button>

          {#if openGroups.media}
            <div class="bg-bgcolor/30 divide-y divide-darkborderc/30">
              <button
                class="w-full flex items-center justify-between py-3 pl-10 pr-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                onclick={() => {
                  $mobileBotTargetStore = { submenu: 0, title: "TTS" };
                  $SettingsMenuIndex = 2;
                }}
                data-testid="settings-media-tts-button"
              >
                <div class="flex items-center gap-3 min-w-0">
                  <Volume2Icon size={16} class="text-amber-400 shrink-0" />
                  <span class="text-sm font-medium text-textcolor truncate">
                    TTS
                  </span>
                </div>
              </button>
              <button
                class="w-full flex items-center justify-between py-3 pl-10 pr-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                onclick={() => {
                  $mobileBotTargetStore = { submenu: 1, title: m.emotionImage() };
                  $SettingsMenuIndex = 2;
                }}
                data-testid="settings-media-emotion-button"
              >
                <div class="flex items-center gap-3 min-w-0">
                  <SmileIcon size={16} class="text-amber-400 shrink-0" />
                  <span class="text-sm font-medium text-textcolor truncate">
                    {m.emotionImage()}
                  </span>
                </div>
              </button>
              <button
                class="w-full flex items-center justify-between py-3 pl-10 pr-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                onclick={() => {
                  $mobileBotTargetStore = { submenu: 2, title: m.imageGeneration() };
                  $SettingsMenuIndex = 2;
                }}
                data-testid="settings-media-image-button"
              >
                <div class="flex items-center gap-3 min-w-0">
                  <ImageIcon size={16} class="text-amber-400 shrink-0" />
                  <span class="text-sm font-medium text-textcolor truncate">
                    {m.imageGeneration()}
                  </span>
                </div>
              </button>
            </div>
          {/if}

          <!-- Long-Term Memory -->
          <button
            class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
            onclick={() => {
              $SettingsMenuIndex = 19;
            }}
            data-testid="settings-memory-button"
          >
            <div class="flex items-center gap-3.5 min-w-0">
              <div
                class="w-8 h-8 rounded-lg bg-blue-500/15 text-blue-400 flex items-center justify-center shrink-0"
              >
                <BrainIcon size={18} />
              </div>
              <span class="text-base font-medium text-textcolor truncate">
                {m.longTermMemory()}
              </span>
            </div>
          </button>

          <!-- Persona -->
          <button
            class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
            onclick={() => {
              $SettingsMenuIndex = 12;
            }}
            data-testid="settings-persona-button"
          >
            <div class="flex items-center gap-3.5 min-w-0">
              <div
                class="w-8 h-8 rounded-lg bg-blue-500/15 text-blue-400 flex items-center justify-center shrink-0"
              >
                <ContactIcon size={18} />
              </div>
              <span class="text-base font-medium text-textcolor truncate">
                {m.persona()}
              </span>
            </div>
          </button>

          <!-- Modules -->
          <button
            class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
            onclick={() => {
              $SettingsMenuIndex = 14;
            }}
            data-testid="settings-modules-button"
          >
            <div class="flex items-center gap-3.5 min-w-0">
              <div
                class="w-8 h-8 rounded-lg bg-blue-500/15 text-blue-400 flex items-center justify-center shrink-0"
              >
                <PackageIcon size={18} />
              </div>
              <span class="text-base font-medium text-textcolor truncate">
                {m.modules()}
              </span>
            </div>
          </button>

          <!-- MCP -->
          <button
            class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
            onclick={() => {
              $SettingsMenuIndex = 20;
            }}
            data-testid="settings-mcp-button"
          >
            <div class="flex items-center gap-3.5 min-w-0">
              <div
                class="w-8 h-8 rounded-lg bg-blue-500/15 text-blue-400 flex items-center justify-center shrink-0"
              >
                <WaypointsIcon size={18} />
              </div>
              <span class="text-base font-medium text-textcolor truncate">
                {m.mcp()}
              </span>
            </div>
          </button>
        </div>
      </div>
    {/if}

    <!-- Group 2: Interface -->
    <div class="flex flex-col gap-1.5">
      <span
        class="text-xs font-semibold text-textcolor2 uppercase tracking-wider px-2"
      >
        {m.settingsSectionInterface()}
      </span>
      <div
        class="bg-darkbg rounded-2xl border border-darkborderc overflow-hidden divide-y divide-darkborderc/40 shadow-xs"
      >
        {#if !$isLite}
          <button
            class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
            onclick={() => {
              $SettingsMenuIndex = 3;
            }}
            data-testid="settings-display-button"
          >
            <div class="flex items-center gap-3.5 min-w-0">
              <div
                class="w-8 h-8 rounded-lg bg-emerald-500/15 text-emerald-400 flex items-center justify-center shrink-0"
              >
                <MonitorIcon size={18} />
              </div>
              <span class="text-base font-medium text-textcolor truncate">
                {m.display()}
              </span>
            </div>
          </button>
        {/if}
        <button
          class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
          onclick={() => {
            $SettingsMenuIndex = 10;
          }}
          data-testid="settings-language-button"
        >
          <div class="flex items-center gap-3.5 min-w-0">
            <div
              class="w-8 h-8 rounded-lg bg-emerald-500/15 text-emerald-400 flex items-center justify-center shrink-0"
            >
              <LanguagesIcon size={18} />
            </div>
            <span class="text-base font-medium text-textcolor truncate">
              {m.language()}
            </span>
          </div>
        </button>
        {#if !$isLite}
          <button
            class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
            onclick={() => {
              $SettingsMenuIndex = 11;
            }}
            data-testid="settings-accessibility-button"
          >
            <div class="flex items-center gap-3.5 min-w-0">
              <div
                class="w-8 h-8 rounded-lg bg-emerald-500/15 text-emerald-400 flex items-center justify-center shrink-0"
              >
                <AccessibilityIcon size={18} />
              </div>
              <span class="text-base font-medium text-textcolor truncate">
                {m.accessibility()}
              </span>
            </div>
          </button>
          <button
            class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
            onclick={() => {
              $SettingsMenuIndex = 15;
            }}
            data-testid="settings-hotkey-button"
          >
            <div class="flex items-center gap-3.5 min-w-0">
              <div
                class="w-8 h-8 rounded-lg bg-emerald-500/15 text-emerald-400 flex items-center justify-center shrink-0"
              >
                <KeyboardIcon size={18} />
              </div>
              <span class="text-base font-medium text-textcolor truncate">
                {m.hotkey()}
              </span>
            </div>
          </button>
        {/if}
      </div>
    </div>

    <!-- Group 3: System -->
    <div class="flex flex-col gap-1.5">
      <span
        class="text-xs font-semibold text-textcolor2 uppercase tracking-wider px-2"
      >
        {m.settingsSectionSystem()}
      </span>
      <div
        class="bg-darkbg rounded-2xl border border-darkborderc overflow-hidden divide-y divide-darkborderc/40 shadow-xs"
      >
        <!-- Data (Collapsible) -->
        <button
          class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
          aria-expanded={openGroups.data}
          onclick={() => toggleGroup("data")}
          data-testid="settings-data-category-button"
        >
          <div class="flex items-center gap-3.5 min-w-0">
            <div
              class="w-8 h-8 rounded-lg bg-cyan-500/15 text-cyan-400 flex items-center justify-center shrink-0"
            >
              <DatabaseIcon size={18} />
            </div>
            <span class="text-base font-medium text-textcolor truncate">
              {m.data()}
            </span>
          </div>
          <ChevronDown
            size={18}
            class="text-textcolor2/60 shrink-0 transition-transform duration-150 {openGroups.data
              ? 'rotate-180'
              : ''}"
          />
        </button>

        {#if openGroups.data}
          <div class="bg-bgcolor/30 divide-y divide-darkborderc/30">
            <button
              class="w-full flex items-center justify-between py-3 pl-10 pr-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
              onclick={() => {
                $SettingsMenuIndex = 0;
              }}
              data-testid="settings-data-backup-button"
            >
              <div class="flex items-center gap-3 min-w-0">
                <ArchiveRestoreIcon size={16} class="text-cyan-400 shrink-0" />
                <span class="text-sm font-medium text-textcolor truncate">
                  {m.data()} & {m.backup()}
                </span>
              </div>
            </button>
            <button
              class="w-full flex items-center justify-between py-3 pl-10 pr-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
              onclick={() => {
                $SettingsMenuIndex = 17;
              }}
              data-testid="settings-storage-button"
            >
              <div class="flex items-center gap-3 min-w-0">
                <HardDriveIcon size={16} class="text-cyan-400 shrink-0" />
                <span class="text-sm font-medium text-textcolor truncate">
                  저장소
                </span>
              </div>
            </button>
            {#if !$isLite}
              {#if isRemoteStorage || hasLocalExplorers}
                <button
                  class="w-full flex items-center justify-between py-3 pl-10 pr-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                  onclick={() => {
                    storageExplorerOpen = false;
                    pluginStorageExplorerOpen = false;
                    dbExplorerOpen = true;
                  }}
                  data-testid="settings-db-explorer-button"
                >
                  <div class="flex items-center gap-3 min-w-0">
                    <DatabaseIcon size={16} class="text-cyan-400 shrink-0" />
                    <span class="text-sm font-medium text-textcolor truncate">
                      {m.postgresDbExplorer()}
                    </span>
                  </div>
                </button>
                <button
                  class="w-full flex items-center justify-between py-3 pl-10 pr-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                  onclick={() => {
                    dbExplorerOpen = false;
                    pluginStorageExplorerOpen = false;
                    storageExplorerOpen = true;
                  }}
                  data-testid="settings-storage-explorer-button"
                >
                  <div class="flex items-center gap-3 min-w-0">
                    <HardDriveIcon size={16} class="text-cyan-400 shrink-0" />
                    <span class="text-sm font-medium text-textcolor truncate">
                      {m.storageExplorer()}
                    </span>
                  </div>
                </button>
              {/if}
              <button
                class="w-full flex items-center justify-between py-3 pl-10 pr-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                onclick={() => {
                  dbExplorerOpen = false;
                  storageExplorerOpen = false;
                  pluginStorageExplorerOpen = true;
                }}
                data-testid="settings-plugin-storage-explorer-button"
              >
                <div class="flex items-center gap-3 min-w-0">
                  <CodeIcon size={16} class="text-cyan-400 shrink-0" />
                  <span class="text-sm font-medium text-textcolor truncate">
                    {m.pluginStorageExplorer()}
                  </span>
                </div>
              </button>
            {/if}
          </div>
        {/if}

        {#if !$isLite}
          <button
            class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
            onclick={() => {
              $SettingsMenuIndex = 4;
            }}
            data-testid="settings-plugin-button"
          >
            <div class="flex items-center gap-3.5 min-w-0">
              <div
                class="w-8 h-8 rounded-lg bg-purple-500/15 text-purple-400 flex items-center justify-center shrink-0"
              >
                <CodeIcon size={18} />
              </div>
              <span class="text-base font-medium text-textcolor truncate">
                {m.plugin()}
              </span>
            </div>
          </button>
          <button
            class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
            onclick={() => {
              $SettingsMenuIndex = 6;
            }}
            data-testid="settings-advanced-button"
          >
            <div class="flex items-center gap-3.5 min-w-0">
              <div
                class="w-8 h-8 rounded-lg bg-purple-500/15 text-purple-400 flex items-center justify-center shrink-0"
              >
                <ActivityIcon size={18} />
              </div>
              <span class="text-base font-medium text-textcolor truncate">
                {m.advancedSettings()}
              </span>
            </div>
          </button>
          <button
            class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
            onclick={() => {
              $SettingsMenuIndex = 77;
            }}
            data-testid="settings-thanks-button"
          >
            <div class="flex items-center gap-3.5 min-w-0">
              <div
                class="w-8 h-8 rounded-lg bg-purple-500/15 text-purple-400 flex items-center justify-center shrink-0"
              >
                <BoxIcon size={18} />
              </div>
              <span class="text-base font-medium text-textcolor truncate">
                {m.supporterThanks()}
              </span>
            </div>
          </button>
          {#if enableRisuaiProTools}
            <button
              class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
              onclick={() => {
                easyPanelStore.open = true;
              }}
              data-testid="settings-easypanel-button"
            >
              <div class="flex items-center gap-3.5 min-w-0">
                <div
                  class="w-8 h-8 rounded-lg bg-purple-500/15 text-purple-400 flex items-center justify-center shrink-0"
                >
                  <SparkleIcon size={18} />
                </div>
                <span class="text-base font-medium text-textcolor truncate">
                  {m.easyPanel()}
                </span>
              </div>
            </button>
          {/if}
        {/if}
      </div>
    </div>

    {#if !$isLite && additionalSettingsMenu.length > 0}
      <!-- Group 4: Plugin Custom Settings -->
      <div class="flex flex-col gap-1.5">
        <span
          class="text-xs font-semibold text-textcolor2 uppercase tracking-wider px-2"
        >
          {m.pluginCustomSettings()}
        </span>
        <div
          class="bg-darkbg rounded-2xl border border-darkborderc overflow-hidden divide-y divide-darkborderc/40 shadow-xs"
        >
          {#each additionalSettingsMenu as menu (menu.id)}
            <button
              class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
              onclick={() => {
                void menu.callback();
              }}
              data-testid={`settings-plugin-custom-${menu.id}-button`}
            >
              <div class="flex items-center gap-3.5 min-w-0">
                <div
                  class="w-8 h-8 rounded-lg bg-fuchsia-500/15 text-fuchsia-400 flex items-center justify-center shrink-0"
                >
                  <PluginDefinedIcon ico={menu} />
                </div>
                <span class="text-base font-medium text-textcolor truncate">
                  {menu.name}
                </span>
              </div>
            </button>
          {/each}
        </div>
      </div>
    {/if}
  </div>
