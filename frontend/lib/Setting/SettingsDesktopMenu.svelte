<script lang="ts">
  import {
    AccessibilityIcon,
    ActivityIcon,
    ArchiveRestoreIcon,
    BotIcon,
    BoxIcon,
    BrainIcon,
    ChevronDownIcon,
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
  } from "src/ts/core/stores.svelte";
  import { isLite } from "src/ts/core/lite";
  import PluginDefinedIcon from "../Others/PluginDefinedIcon.svelte";
  import SettingsSearch from "./SettingsSearch.svelte";
  import type { SettingSearchResult } from "src/ts/setting/searchIndex";
  import type { DesktopBotTarget } from "./settingsNavigation";

  interface Props {
    desktopBotTarget: DesktopBotTarget;
    desktopPromptSubmenu: number;
    desktopMediaSubmenu: number;
    dbExplorerOpen: boolean;
    storageExplorerOpen: boolean;
    pluginStorageExplorerOpen: boolean;
    enableRisuaiProTools: boolean;
    isRemoteStorage: boolean;
    hasLocalExplorers: boolean;
    onselect: (result: SettingSearchResult) => void;
  }

  let {
    desktopBotTarget = $bindable(),
    desktopPromptSubmenu = $bindable(),
    desktopMediaSubmenu = $bindable(),
    dbExplorerOpen = $bindable(),
    storageExplorerOpen = $bindable(),
    pluginStorageExplorerOpen = $bindable(),
    enableRisuaiProTools,
    isRemoteStorage,
    hasLocalExplorers,
    onselect,
  }: Props = $props();

  type CollapsibleGroup = "model" | "prompt" | "media" | "data";

  let openGroups = $state<Record<CollapsibleGroup, boolean>>({
    model: true,
    prompt: false,
    media: false,
    data: false,
  });

  const isDataGroupActive = $derived(
    $SettingsMenuIndex === 0 ||
      $SettingsMenuIndex === 17 ||
      dbExplorerOpen ||
      storageExplorerOpen ||
      pluginStorageExplorerOpen,
  );

  $effect(() => {
    if ($SettingsMenuIndex === 1) {
      openGroups.model = true;
    } else if ($SettingsMenuIndex === 18 || $SettingsMenuIndex === 13) {
      openGroups.prompt = true;
    } else if ($SettingsMenuIndex === 2) {
      openGroups.media = true;
    } else if (
      $SettingsMenuIndex === 0 ||
      $SettingsMenuIndex === 17 ||
      dbExplorerOpen ||
      storageExplorerOpen ||
      pluginStorageExplorerOpen
    ) {
      openGroups.data = true;
    }
  });

  /**
   * Toggles the expanded state of a collapsible settings group without navigating.
   * 이동하지 않고 접이식 설정 그룹의 펼침/접힘 상태를 전환함.
   *
   * @param group - Collapsible group key. 접이식 그룹 키.
   */
  function toggleGroup(group: CollapsibleGroup): void {
    openGroups[group] = !openGroups[group];
  }

  const sectionLabelBase =
    "px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wider text-textcolor2/70 select-none";
  const menuBtnBase =
    "flex gap-2.5 items-center w-full px-2.5 py-1.5 rounded-lg text-sm text-left transition-colors cursor-pointer";
  const menuBtnActive = "bg-darkbutton/70 text-textcolor font-semibold";
  const menuBtnInactive =
    "text-textcolor2 hover:text-textcolor hover:bg-darkbutton/40";
</script>

  <SettingsSearch {onselect} />

  {#if !$isLite}
    <!-- Section: Chat -->
    <div class="{sectionLabelBase} pt-1.5">{m.settingsSectionChat()}</div>

    <button
      class="{menuBtnBase} {$SettingsMenuIndex === 1
        ? menuBtnActive
        : menuBtnInactive}"
      aria-expanded={openGroups.model}
      onclick={() => toggleGroup("model")}
      data-testid="settings-model-category-button"
    >
      <BotIcon size={17} class="shrink-0" />
      <span class="truncate">{m.modelSettings()}</span>
      <ChevronDownIcon
        size={15}
        class="ml-auto shrink-0 opacity-70 transition-transform duration-150 {openGroups.model
          ? ''
          : '-rotate-90'}"
      />
    </button>

    {#if openGroups.model}
      <div
        class="rs-settings-bot-submenu flex flex-col ml-3 pl-2.5 border-l border-darkborderc/60 gap-0.5 my-0.5"
      >
        <button
          title={m.mainModelCardDesc()}
          class="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors text-left cursor-pointer {$SettingsMenuIndex ===
            1 &&
          desktopBotTarget.submenu === 0 &&
          desktopBotTarget.modelTab === 'main'
            ? 'bg-darkbutton text-textcolor font-bold shadow-xs'
            : 'text-textcolor2 hover:text-textcolor hover:bg-darkbutton/40'}"
          onclick={() => {
            $SettingsMenuIndex = 1;
            desktopBotTarget = { submenu: 0, modelTab: "main" };
          }}
          data-testid="settings-main-model-button"
        >
          <BotIcon size={14} class="shrink-0" />
          <span class="truncate">
            {m.mainModelCardTitle() || m.model()}
          </span>
        </button>
        <button
          class="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors text-left cursor-pointer {$SettingsMenuIndex ===
            1 &&
          desktopBotTarget.submenu === 0 &&
          desktopBotTarget.modelTab === 'sub'
            ? 'bg-darkbutton text-textcolor font-bold shadow-xs'
            : 'text-textcolor2 hover:text-textcolor hover:bg-darkbutton/40'}"
          onclick={() => {
            $SettingsMenuIndex = 1;
            desktopBotTarget = { submenu: 0, modelTab: "sub" };
          }}
          data-testid="settings-sub-model-button"
        >
          <SparkleIcon size={14} class="shrink-0" />
          <span class="truncate">
            {m.subModelCardTitle() || m.submodel()}
          </span>
        </button>
        <button
          title={m.providerCredentialsDesc()}
          class="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors text-left cursor-pointer {$SettingsMenuIndex ===
            1 &&
          desktopBotTarget.submenu === 0 &&
          desktopBotTarget.modelTab === 'provider'
            ? 'bg-darkbutton text-textcolor font-bold shadow-xs'
            : 'text-textcolor2 hover:text-textcolor hover:bg-darkbutton/40'}"
          onclick={() => {
            $SettingsMenuIndex = 1;
            desktopBotTarget = { submenu: 0, modelTab: "provider" };
          }}
          data-testid="settings-provider-button"
        >
          <KeyIcon size={14} class="shrink-0" />
          <span class="truncate">
            {m.providerSettings() || "API & Providers"}
          </span>
        </button>
        <button
          class="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors text-left cursor-pointer {$SettingsMenuIndex ===
            1 && desktopBotTarget.submenu === 1
            ? 'bg-darkbutton text-textcolor font-bold shadow-xs'
            : 'text-textcolor2 hover:text-textcolor hover:bg-darkbutton/40'}"
          onclick={() => {
            $SettingsMenuIndex = 1;
            desktopBotTarget = { submenu: 1 };
          }}
          data-testid="settings-parameters-button"
        >
          <SlidersHorizontal size={14} class="shrink-0" />
          <span class="truncate">{m.parameters()}</span>
        </button>
      </div>
    {/if}

    <button
      class="{menuBtnBase} {$SettingsMenuIndex === 18 ||
      $SettingsMenuIndex === 13
        ? menuBtnActive
        : menuBtnInactive}"
      aria-expanded={openGroups.prompt}
      onclick={() => toggleGroup("prompt")}
      data-testid="settings-prompt-category-button"
    >
      <MessageSquareIcon size={17} class="shrink-0" />
      <span class="truncate">{m.prompt()}</span>
      <ChevronDownIcon
        size={15}
        class="ml-auto shrink-0 opacity-70 transition-transform duration-150 {openGroups.prompt
          ? ''
          : '-rotate-90'}"
      />
    </button>

    {#if openGroups.prompt}
      <div
        class="rs-settings-prompt-submenu flex flex-col ml-3 pl-2.5 border-l border-darkborderc/60 gap-0.5 my-0.5"
      >
        <button
          class="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors text-left cursor-pointer {$SettingsMenuIndex ===
            18 && desktopPromptSubmenu === 0
            ? 'bg-darkbutton text-textcolor font-bold shadow-xs'
            : 'text-textcolor2 hover:text-textcolor hover:bg-darkbutton/40'}"
          onclick={() => {
            $SettingsMenuIndex = 18;
            desktopPromptSubmenu = 0;
          }}
          data-testid="settings-prompt-template-button"
        >
          <FileTextIcon size={14} class="shrink-0" />
          <span class="truncate">{m.template()}</span>
        </button>
        <button
          class="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors text-left cursor-pointer {$SettingsMenuIndex ===
            18 && desktopPromptSubmenu === 1
            ? 'bg-darkbutton text-textcolor font-bold shadow-xs'
            : 'text-textcolor2 hover:text-textcolor hover:bg-darkbutton/40'}"
          onclick={() => {
            $SettingsMenuIndex = 18;
            desktopPromptSubmenu = 1;
          }}
          data-testid="settings-prompt-details-button"
        >
          <Settings2Icon size={14} class="shrink-0" />
          <span class="truncate">{m.promptDetails()}</span>
        </button>
      </div>
    {/if}

    <button
      class="{menuBtnBase} {$SettingsMenuIndex === 2
        ? menuBtnActive
        : menuBtnInactive}"
      aria-expanded={openGroups.media}
      onclick={() => toggleGroup("media")}
      data-testid="settings-media-category-button"
    >
      <FilmIcon size={17} class="shrink-0" />
      <span class="truncate">{m.mediaSettings()}</span>
      <ChevronDownIcon
        size={15}
        class="ml-auto shrink-0 opacity-70 transition-transform duration-150 {openGroups.media
          ? ''
          : '-rotate-90'}"
      />
    </button>

    {#if openGroups.media}
      <div
        class="rs-settings-media-submenu flex flex-col ml-3 pl-2.5 border-l border-darkborderc/60 gap-0.5 my-0.5"
      >
        <button
          class="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors text-left cursor-pointer {$SettingsMenuIndex ===
            2 && desktopMediaSubmenu === 0
            ? 'bg-darkbutton text-textcolor font-bold shadow-xs'
            : 'text-textcolor2 hover:text-textcolor hover:bg-darkbutton/40'}"
          onclick={() => {
            $SettingsMenuIndex = 2;
            desktopMediaSubmenu = 0;
          }}
          data-testid="settings-media-tts-button"
        >
          <Volume2Icon size={14} class="shrink-0" />
          <span class="truncate">TTS</span>
        </button>
        <button
          class="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors text-left cursor-pointer {$SettingsMenuIndex ===
            2 && desktopMediaSubmenu === 1
            ? 'bg-darkbutton text-textcolor font-bold shadow-xs'
            : 'text-textcolor2 hover:text-textcolor hover:bg-darkbutton/40'}"
          onclick={() => {
            $SettingsMenuIndex = 2;
            desktopMediaSubmenu = 1;
          }}
          data-testid="settings-media-emotion-button"
        >
          <SmileIcon size={14} class="shrink-0" />
          <span class="truncate">{m.emotionImage()}</span>
        </button>
        <button
          class="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors text-left cursor-pointer {$SettingsMenuIndex ===
            2 && desktopMediaSubmenu === 2
            ? 'bg-darkbutton text-textcolor font-bold shadow-xs'
            : 'text-textcolor2 hover:text-textcolor hover:bg-darkbutton/40'}"
          onclick={() => {
            $SettingsMenuIndex = 2;
            desktopMediaSubmenu = 2;
          }}
          data-testid="settings-media-image-button"
        >
          <ImageIcon size={14} class="shrink-0" />
          <span class="truncate">{m.imageGeneration()}</span>
        </button>
      </div>
    {/if}

    <button
      class="{menuBtnBase} {$SettingsMenuIndex === 19
        ? menuBtnActive
        : menuBtnInactive}"
      onclick={() => {
        $SettingsMenuIndex = 19;
      }}
      data-testid="settings-memory-button"
    >
      <BrainIcon size={17} class="shrink-0" />
      <span class="truncate">{m.longTermMemory()}</span>
    </button>

    <button
      class="{menuBtnBase} {$SettingsMenuIndex === 12
        ? menuBtnActive
        : menuBtnInactive}"
      onclick={() => {
        $SettingsMenuIndex = 12;
      }}
      data-testid="settings-persona-button"
    >
      <ContactIcon size={17} class="shrink-0" />
      <span class="truncate">{m.persona()}</span>
    </button>
    <button
      class="{menuBtnBase} {$SettingsMenuIndex === 14
        ? menuBtnActive
        : menuBtnInactive}"
      onclick={() => {
        $SettingsMenuIndex = 14;
      }}
      data-testid="settings-modules-button"
    >
      <PackageIcon size={17} class="shrink-0" />
      <span class="truncate">{m.modules()}</span>
    </button>
    <button
      class="{menuBtnBase} {$SettingsMenuIndex === 20
        ? menuBtnActive
        : menuBtnInactive}"
      onclick={() => {
        $SettingsMenuIndex = 20;
      }}
      data-testid="settings-mcp-button"
    >
      <WaypointsIcon size={17} class="shrink-0" />
      <span class="truncate">{m.mcp()}</span>
    </button>
  {/if}

  <!-- Section: Interface -->
  <div class="{sectionLabelBase} {$isLite ? 'pt-1.5' : 'pt-3'}">
    {m.settingsSectionInterface()}
  </div>

  {#if !$isLite}
    <button
      class="{menuBtnBase} {$SettingsMenuIndex === 3
        ? menuBtnActive
        : menuBtnInactive}"
      onclick={() => {
        $SettingsMenuIndex = 3;
      }}
      data-testid="settings-display-button"
    >
      <MonitorIcon size={17} class="shrink-0" />
      <span class="truncate">{m.display()}</span>
    </button>
  {/if}
  <button
    class="{menuBtnBase} {$SettingsMenuIndex === 10
      ? menuBtnActive
      : menuBtnInactive}"
    onclick={() => {
      $SettingsMenuIndex = 10;
    }}
    data-testid="settings-language-button"
  >
    <LanguagesIcon size={17} class="shrink-0" />
    <span class="truncate">{m.language()}</span>
  </button>
  {#if !$isLite}
    <button
      class="{menuBtnBase} {$SettingsMenuIndex === 11
        ? menuBtnActive
        : menuBtnInactive}"
      onclick={() => {
        $SettingsMenuIndex = 11;
      }}
      data-testid="settings-accessibility-button"
    >
      <AccessibilityIcon size={17} class="shrink-0" />
      <span class="truncate">{m.accessibility()}</span>
    </button>
  {/if}
  <button
    class="{menuBtnBase} {$SettingsMenuIndex === 15
      ? menuBtnActive
      : menuBtnInactive}"
    onclick={() => {
      $SettingsMenuIndex = 15;
    }}
    data-testid="settings-hotkey-button"
  >
    <KeyboardIcon size={17} class="shrink-0" />
    <span class="truncate">{m.hotkey()}</span>
  </button>

  <!-- Section: System -->
  <div class="{sectionLabelBase} pt-3">{m.settingsSectionSystem()}</div>

  <button
    class="{menuBtnBase} {isDataGroupActive ? menuBtnActive : menuBtnInactive}"
    aria-expanded={openGroups.data}
    onclick={() => toggleGroup("data")}
    data-testid="settings-data-category-button"
  >
    <DatabaseIcon size={17} class="shrink-0" />
    <span class="truncate">{m.data()}</span>
    <ChevronDownIcon
      size={15}
      class="ml-auto shrink-0 opacity-70 transition-transform duration-150 {openGroups.data
        ? ''
        : '-rotate-90'}"
    />
  </button>

  {#if openGroups.data}
    <div
      class="rs-settings-data-submenu flex flex-col ml-3 pl-2.5 border-l border-darkborderc/60 gap-0.5 my-0.5"
    >
      <button
        class="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors text-left cursor-pointer {$SettingsMenuIndex ===
          0 &&
        !dbExplorerOpen &&
        !storageExplorerOpen &&
        !pluginStorageExplorerOpen
          ? 'bg-darkbutton text-textcolor font-bold shadow-xs'
          : 'text-textcolor2 hover:text-textcolor hover:bg-darkbutton/40'}"
        onclick={() => {
          dbExplorerOpen = false;
          storageExplorerOpen = false;
          pluginStorageExplorerOpen = false;
          $SettingsMenuIndex = 0;
        }}
        data-testid="settings-data-backup-button"
      >
        <ArchiveRestoreIcon size={14} class="shrink-0" />
        <span class="truncate">{m.data()} & {m.backup()}</span>
      </button>
      <button
        class="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors text-left cursor-pointer {$SettingsMenuIndex ===
          17 &&
        !dbExplorerOpen &&
        !storageExplorerOpen &&
        !pluginStorageExplorerOpen
          ? 'bg-darkbutton text-textcolor font-bold shadow-xs'
          : 'text-textcolor2 hover:text-textcolor hover:bg-darkbutton/40'}"
        onclick={() => {
          dbExplorerOpen = false;
          storageExplorerOpen = false;
          pluginStorageExplorerOpen = false;
          $SettingsMenuIndex = 17;
        }}
        data-testid="settings-storage-button"
      >
        <HardDriveIcon size={14} class="shrink-0" />
        <span class="truncate">저장소</span>
      </button>
      {#if !$isLite}
        {#if isRemoteStorage || hasLocalExplorers}
          <button
            class="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors text-left cursor-pointer {dbExplorerOpen
              ? 'bg-darkbutton text-textcolor font-bold shadow-xs'
              : 'text-textcolor2 hover:text-textcolor hover:bg-darkbutton/40'}"
            onclick={() => {
              storageExplorerOpen = false;
              pluginStorageExplorerOpen = false;
              dbExplorerOpen = true;
            }}
            data-testid="settings-db-explorer-button"
          >
            <DatabaseIcon size={14} class="shrink-0" />
            <span class="truncate">{m.postgresDbExplorer()}</span>
          </button>
          <button
            class="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors text-left cursor-pointer {storageExplorerOpen
              ? 'bg-darkbutton text-textcolor font-bold shadow-xs'
              : 'text-textcolor2 hover:text-textcolor hover:bg-darkbutton/40'}"
            onclick={() => {
              dbExplorerOpen = false;
              pluginStorageExplorerOpen = false;
              storageExplorerOpen = true;
            }}
            data-testid="settings-storage-explorer-button"
          >
            <HardDriveIcon size={14} class="shrink-0" />
            <span class="truncate">{m.storageExplorer()}</span>
          </button>
        {/if}
        <button
          class="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors text-left cursor-pointer {pluginStorageExplorerOpen
            ? 'bg-darkbutton text-textcolor font-bold shadow-xs'
            : 'text-textcolor2 hover:text-textcolor hover:bg-darkbutton/40'}"
          onclick={() => {
            dbExplorerOpen = false;
            storageExplorerOpen = false;
            pluginStorageExplorerOpen = true;
          }}
          data-testid="settings-plugin-storage-explorer-button"
        >
          <CodeIcon size={14} class="shrink-0" />
          <span class="truncate">{m.pluginStorageExplorer()}</span>
        </button>
      {/if}
    </div>
  {/if}

  {#if !$isLite}
    <button
      class="{menuBtnBase} {$SettingsMenuIndex === 4
        ? menuBtnActive
        : menuBtnInactive}"
      onclick={() => {
        $SettingsMenuIndex = 4;
      }}
      data-testid="settings-plugin-button"
    >
      <CodeIcon size={17} class="shrink-0" />
      <span class="truncate">{m.plugin()}</span>
    </button>
    <button
      class="{menuBtnBase} {$SettingsMenuIndex === 6
        ? menuBtnActive
        : menuBtnInactive}"
      onclick={() => {
        $SettingsMenuIndex = 6;
      }}
      data-testid="settings-advanced-button"
    >
      <ActivityIcon size={17} class="shrink-0" />
      <span class="truncate">{m.advancedSettings()}</span>
    </button>
    <button
      class="{menuBtnBase} {$SettingsMenuIndex === 77
        ? menuBtnActive
        : menuBtnInactive}"
      onclick={() => {
        $SettingsMenuIndex = 77;
      }}
      data-testid="settings-thanks-button"
    >
      <BoxIcon size={17} class="shrink-0" />
      <span class="truncate">{m.supporterThanks()}</span>
    </button>

    {#if enableRisuaiProTools}
      <button
        class="{menuBtnBase} {$SettingsMenuIndex === 16
          ? menuBtnActive
          : menuBtnInactive}"
        onclick={() => {
          easyPanelStore.open = true;
        }}
        data-testid="settings-easypanel-button"
      >
        <!-- From Lucide Icons, licensed under MIT/ISC License, modified to fit the design. see license from bundled lucide icons. -->
        <svg width={17} height={17} class="shrink-0" viewBox="0 0 24 24">
          <defs>
            <linearGradient id="grad1" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" style="stop-color:#587bff" />
              <stop offset="100%" style="stop-color:#00a1ad" />
            </linearGradient>
          </defs>
          <SparkleIcon color="url(#grad1)" />
        </svg>
        <span class="truncate">{m.easyPanel()}</span>
      </button>
    {/if}

    {#if additionalSettingsMenu.length > 0}
      <!-- Section: Plugin Custom Settings -->
      <div class="{sectionLabelBase} pt-3">{m.pluginCustomSettings()}</div>

      {#each additionalSettingsMenu as menu (menu.id)}
        <button
          class="{menuBtnBase} {menuBtnInactive}"
          onclick={() => {
            void menu.callback();
          }}
          data-testid={`settings-plugin-custom-${menu.id}-button`}
        >
          <PluginDefinedIcon ico={menu} />
          <span class="truncate">{menu.name}</span>
        </button>
      {/each}
    {/if}
  {/if}
