<script lang="ts">
  import {
    AccessibilityIcon,
    ActivityIcon,
    ArchiveRestoreIcon,
    BotIcon,
    BoxIcon,
    CodeIcon,
    ContactIcon,
    DatabaseIcon,
    HardDriveIcon,
    KeyboardIcon,
    KeyIcon,
    LanguagesIcon,
    LayersIcon,
    MessageSquareIcon,
    MonitorIcon,
    PackageIcon,
    Sailboat,
    SlidersHorizontal,
    SparkleIcon,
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
    dbExplorerOpen = $bindable(),
    storageExplorerOpen = $bindable(),
    pluginStorageExplorerOpen = $bindable(),
    enableRisuaiProTools,
    isRemoteStorage,
    hasLocalExplorers,
    onselect,
  }: Props = $props();
</script>

  <SettingsSearch {onselect} />

  {#if !$isLite}
    <button
      class="flex gap-2 items-center hover:text-textcolor"
      class:text-textcolor={$SettingsMenuIndex === 1 ||
        $SettingsMenuIndex === 13}
      class:text-textcolor2={$SettingsMenuIndex !== 1 &&
        $SettingsMenuIndex !== 13}
      onclick={() => {
        $SettingsMenuIndex = 1;
      }}
    >
      <BotIcon />
      <span>{m.chatBot()}</span>
    </button>

    <div
      class="rs-settings-bot-submenu flex flex-col ml-3 pl-3 border-l border-darkborderc/60 gap-1 my-1"
    >
      <button
        title={m.mainModelCardDesc()}
        class="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors text-left {$SettingsMenuIndex ===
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
        <BotIcon size={13} />
        <span class="truncate">
          {m.mainModelCardTitle() || m.model()}
        </span>
      </button>
      <button
        class="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors text-left {$SettingsMenuIndex ===
          1 &&
        desktopBotTarget.submenu === 0 &&
        desktopBotTarget.modelTab === 'sub'
          ? 'bg-darkbutton text-textcolor font-bold shadow-xs'
          : 'text-textcolor2 hover:text-textcolor hover:bg-darkbutton/40'}"
        onclick={() => {
          $SettingsMenuIndex = 1;
          desktopBotTarget = { submenu: 0, modelTab: "sub" };
        }}
      >
        <SparkleIcon size={13} />
        <span class="truncate">
          {m.subModelCardTitle() || m.submodel()}
        </span>
      </button>
      <button
        title={m.providerCredentialsDesc()}
        class="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors text-left {$SettingsMenuIndex ===
          1 &&
        desktopBotTarget.submenu === 0 &&
        desktopBotTarget.modelTab === 'provider'
          ? 'bg-darkbutton text-textcolor font-bold shadow-xs'
          : 'text-textcolor2 hover:text-textcolor hover:bg-darkbutton/40'}"
        onclick={() => {
          $SettingsMenuIndex = 1;
          desktopBotTarget = { submenu: 0, modelTab: "provider" };
        }}
      >
        <KeyIcon size={13} />
        <span class="truncate">
          {m.providerSettings() || "API & Providers"}
        </span>
      </button>
      <button
        class="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors text-left {$SettingsMenuIndex ===
          1 && desktopBotTarget.submenu === 1
          ? 'bg-darkbutton text-textcolor font-bold shadow-xs'
          : 'text-textcolor2 hover:text-textcolor hover:bg-darkbutton/40'}"
        onclick={() => {
          $SettingsMenuIndex = 1;
          desktopBotTarget = { submenu: 1 };
        }}
      >
        <SlidersHorizontal size={13} />
        <span class="truncate">{m.parameters()}</span>
      </button>
      <button
        class="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors text-left {$SettingsMenuIndex ===
          1 && desktopBotTarget.submenu === 2
          ? 'bg-darkbutton text-textcolor font-bold shadow-xs'
          : 'text-textcolor2 hover:text-textcolor hover:bg-darkbutton/40'}"
        onclick={() => {
          $SettingsMenuIndex = 1;
          desktopBotTarget = { submenu: 2 };
        }}
      >
        <MessageSquareIcon size={13} />
        <span class="truncate">{m.prompt()}</span>
      </button>
      <button
        class="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors text-left {$SettingsMenuIndex ===
          1 && desktopBotTarget.submenu === 3
          ? 'bg-darkbutton text-textcolor font-bold shadow-xs'
          : 'text-textcolor2 hover:text-textcolor hover:bg-darkbutton/40'}"
        onclick={() => {
          $SettingsMenuIndex = 1;
          desktopBotTarget = { submenu: 3 };
        }}
      >
        <LayersIcon size={13} />
        <span class="truncate">{m.others()}</span>
      </button>
    </div>

    <button
      class="flex gap-2 items-center hover:text-textcolor"
      class:text-textcolor={$SettingsMenuIndex === 12}
      class:text-textcolor2={$SettingsMenuIndex !== 12}
      onclick={() => {
        $SettingsMenuIndex = 12;
      }}
    >
      <ContactIcon />
      <span>{m.persona()}</span>
    </button>
    <button
      class="flex gap-2 items-center hover:text-textcolor"
      class:text-textcolor={$SettingsMenuIndex === 2}
      class:text-textcolor2={$SettingsMenuIndex !== 2}
      onclick={() => {
        $SettingsMenuIndex = 2;
      }}
    >
      <Sailboat />
      <span>{m.otherBots()}</span>
    </button>
    <button
      class="flex gap-2 items-center hover:text-textcolor"
      class:text-textcolor={$SettingsMenuIndex === 3}
      class:text-textcolor2={$SettingsMenuIndex !== 3}
      onclick={() => {
        $SettingsMenuIndex = 3;
      }}
    >
      <MonitorIcon />
      <span>{m.display()}</span>
    </button>
  {/if}
  <button
    class="flex gap-2 items-center hover:text-textcolor"
    class:text-textcolor={$SettingsMenuIndex === 10}
    class:text-textcolor2={$SettingsMenuIndex !== 10}
    onclick={() => {
      $SettingsMenuIndex = 10;
    }}
  >
    <LanguagesIcon />
    <span>{m.language()}</span>
  </button>
  {#if !$isLite}
    <button
      class="flex gap-2 items-center hover:text-textcolor"
      class:text-textcolor={$SettingsMenuIndex === 11}
      class:text-textcolor2={$SettingsMenuIndex !== 11}
      onclick={() => {
        $SettingsMenuIndex = 11;
      }}
    >
      <AccessibilityIcon />
      <span>{m.accessibility()}</span>
    </button>
    <button
      class="flex gap-2 items-center hover:text-textcolor"
      class:text-textcolor={$SettingsMenuIndex === 14}
      class:text-textcolor2={$SettingsMenuIndex !== 14}
      onclick={() => {
        $SettingsMenuIndex = 14;
      }}
    >
      <PackageIcon />
      <span>{m.modules()}</span>
    </button>
    <button
      class="flex gap-2 items-center hover:text-textcolor"
      class:text-textcolor={$SettingsMenuIndex === 4}
      class:text-textcolor2={$SettingsMenuIndex !== 4}
      onclick={() => {
        $SettingsMenuIndex = 4;
      }}
      data-testid="settings-plugin-button"
    >
      <CodeIcon />
      <span>{m.plugin()}</span>
    </button>
  {/if}
  <button
    class="flex gap-2 items-center hover:text-textcolor"
    class:text-textcolor={$SettingsMenuIndex === 0}
    class:text-textcolor2={$SettingsMenuIndex !== 0}
    onclick={() => {
      $SettingsMenuIndex = 0;
    }}
  >
    <ArchiveRestoreIcon />
    <span>{m.data()} & {m.backup()}</span>
  </button>
  <button
    class="flex gap-2 items-center hover:text-textcolor"
    class:text-textcolor={$SettingsMenuIndex === 17}
    class:text-textcolor2={$SettingsMenuIndex !== 17}
    onclick={() => {
      $SettingsMenuIndex = 17;
    }}
  >
    <HardDriveIcon />
    <span>저장소</span>
  </button>
  <button
    class="flex gap-2 items-center hover:text-textcolor"
    class:text-textcolor={$SettingsMenuIndex === 15}
    class:text-textcolor2={$SettingsMenuIndex !== 15}
    onclick={() => {
      $SettingsMenuIndex = 15;
    }}
  >
    <KeyboardIcon />
    <span>{m.hotkey()}</span>
  </button>
  {#if !$isLite}
    <button
      class="flex gap-2 items-center hover:text-textcolor"
      class:text-textcolor={$SettingsMenuIndex === 6}
      class:text-textcolor2={$SettingsMenuIndex !== 6}
      onclick={() => {
        $SettingsMenuIndex = 6;
      }}
    >
      <ActivityIcon />
      <span>{m.advancedSettings()}</span>
    </button>
    {#if isRemoteStorage || hasLocalExplorers}
      <button
        class="flex gap-2 items-center hover:text-textcolor"
        class:text-textcolor={dbExplorerOpen}
        class:text-textcolor2={!dbExplorerOpen}
        onclick={() => {
          storageExplorerOpen = false;
          pluginStorageExplorerOpen = false;
          dbExplorerOpen = true;
        }}
      >
        <DatabaseIcon />
        <span>{m.postgresDbExplorer()}</span>
      </button>
      <button
        class="flex gap-2 items-center hover:text-textcolor"
        class:text-textcolor={storageExplorerOpen}
        class:text-textcolor2={!storageExplorerOpen}
        onclick={() => {
          dbExplorerOpen = false;
          pluginStorageExplorerOpen = false;
          storageExplorerOpen = true;
        }}
      >
        <HardDriveIcon />
        <span>{m.storageExplorer()}</span>
      </button>
    {/if}
    <button
      class="flex gap-2 items-center hover:text-textcolor"
      class:text-textcolor={pluginStorageExplorerOpen}
      class:text-textcolor2={!pluginStorageExplorerOpen}
      onclick={() => {
        dbExplorerOpen = false;
        storageExplorerOpen = false;
        pluginStorageExplorerOpen = true;
      }}
    >
      <CodeIcon />
      <span>{m.pluginStorageExplorer()}</span>
    </button>
    <button
      class="flex gap-2 items-center hover:text-textcolor"
      class:text-textcolor={$SettingsMenuIndex === 77}
      class:text-textcolor2={$SettingsMenuIndex !== 77}
      onclick={() => {
        $SettingsMenuIndex = 77;
      }}
    >
      <BoxIcon />
      <span>{m.supporterThanks()}</span>
    </button>
    {#each additionalSettingsMenu as menu (menu.id)}
      <button
        class="flex gap-2 items-center hover:text-textcolor text-textcolor2"
        onclick={() => {
          void menu.callback();
        }}
      >
        <PluginDefinedIcon ico={menu} />
        <span>{menu.name}</span>
      </button>
    {/each}

    {#if enableRisuaiProTools}
      <button
        class="flex gap-2 items-center hover:text-textcolor"
        class:text-textcolor={$SettingsMenuIndex === 16}
        class:text-textcolor2={$SettingsMenuIndex !== 16}
        onclick={() => {
          easyPanelStore.open = true;
        }}
      >
        <!-- From Lucide Icons, licensed under MIT/ISC License, modified to fit the design. see license from bundled lucide icons. -->
        <svg width={24} height={24}>
          <defs>
            <linearGradient id="grad1" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" style="stop-color:#587bff" />
              <stop offset="100%" style="stop-color:#00a1ad" />
            </linearGradient>
          </defs>
          <SparkleIcon color="url(#grad1)" />
        </svg>
        <span>{m.easyPanel()}</span>
      </button>
    {/if}
  {/if}
