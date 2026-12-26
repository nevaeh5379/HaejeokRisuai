<script lang="ts">
  import DisplaySettings from "./Pages/DisplaySettings.svelte";
  import UserSettings from "./Pages/UserSettings.svelte";
  import BotSettings from "./Pages/BotSettings.svelte";
  import OtherBotSettings from "./Pages/OtherBotSettings.svelte";
  import PluginSettings from "./Pages/PluginSettings.svelte";
  import AdvancedSettings from "./Pages/AdvancedSettings.svelte";
  import Communities from "./Pages/Communities.svelte";
  import GlobalLoreBookSettings from "./Pages/GlobalLoreBookSettings.svelte";
  import GlobalRegex from "./Pages/GlobalRegex.svelte";
  import LanguageSettings from "./Pages/LanguageSettings.svelte";
  import AccessibilitySettings from "./Pages/AccessibilitySettings.svelte";
  import PersonaSettings from "./Pages/PersonaSettings.svelte";
  import PromptSettings from "./Pages/PromptSettings.svelte";
  import PromptCategorySettings from "./Pages/PromptCategorySettings.svelte";
  import LongTermMemorySettings from "./Pages/LongTermMemorySettings.svelte";
  import ThanksPage from "./Pages/ThanksPage.svelte";
  import ModuleSettings from "./Pages/Module/ModuleSettings.svelte";
  import McpSettings from "./Pages/Mcp/McpSettings.svelte";
  import HotkeySettings from "./Pages/HotkeySettings.svelte";
  import StorageSettings from "./Pages/StorageSettings.svelte";
  import { SettingsMenuIndex, type MobileBotTarget } from "src/ts/core/stores.svelte";
  import {
    resolveBotModelTab,
    resolveBotSubmenu,
    resolveMediaSubmenu,
    resolvePromptSubmenu,
    type DesktopBotTarget,
    type SettingsSearchNavigation,
  } from "./settingsNavigation";

  interface Props {
    menuIndex: number;
    searchNavigation: SettingsSearchNavigation | null;
    isMobile: boolean;
    mobileBotTarget: MobileBotTarget | null;
    desktopBotTarget: DesktopBotTarget;
    desktopPromptSubmenu: number;
    desktopMediaSubmenu: number;
    openLoreList: boolean;
    onGoPromptTemplate: () => void;
  }

  let {
    menuIndex,
    searchNavigation,
    isMobile,
    mobileBotTarget,
    desktopBotTarget,
    desktopPromptSubmenu,
    desktopMediaSubmenu,
    openLoreList = $bindable(),
    onGoPromptTemplate,
  }: Props = $props();
</script>

  {#if menuIndex === 0}
    <UserSettings />
  {:else if menuIndex === 1}
    <BotSettings
      targetSubmenu={resolveBotSubmenu(searchNavigation, isMobile, mobileBotTarget, desktopBotTarget.submenu)}
      targetModelTab={resolveBotModelTab(searchNavigation, isMobile, mobileBotTarget, desktopBotTarget.modelTab)}
      hideTabs={!isMobile || !!mobileBotTarget}
    />
  {:else if menuIndex === 2}
    <OtherBotSettings
      targetSubmenu={resolveMediaSubmenu(searchNavigation, isMobile, mobileBotTarget, desktopMediaSubmenu)}
      hideTabs={!isMobile || !!mobileBotTarget}
    />
  {:else if menuIndex === 3}
    <DisplaySettings
      targetSubmenu={searchNavigation?.menuIndex === 3
        ? searchNavigation.subTab
        : undefined}
    />
  {:else if menuIndex === 4}
    <PluginSettings />
  {:else if menuIndex === 6}
    <AdvancedSettings />
  {:else if menuIndex === 7}
    <Communities />
  {:else if menuIndex === 8}
    <GlobalLoreBookSettings bind:openLoreList />
  {:else if menuIndex === 9}
    <GlobalRegex />
  {:else if menuIndex === 10}
    <LanguageSettings />
  {:else if menuIndex === 11}
    <AccessibilitySettings />
  {:else if menuIndex === 12}
    <PersonaSettings />
  {:else if menuIndex === 14}
    <ModuleSettings />
  {:else if menuIndex === 13}
    <PromptSettings
      onGoBack={() => {
        $SettingsMenuIndex = 18;
      }}
    />
  {:else if menuIndex === 15 && window.innerWidth >= 768}
    <HotkeySettings />
  {:else if menuIndex === 17}
    <StorageSettings />
  {:else if menuIndex === 18}
    <PromptCategorySettings
      targetSubmenu={resolvePromptSubmenu(searchNavigation, isMobile, mobileBotTarget, desktopPromptSubmenu)}
      hideTabs={!isMobile || !!mobileBotTarget}
      goPromptTemplate={onGoPromptTemplate}
    />
  {:else if menuIndex === 19}
    <LongTermMemorySettings />
  {:else if menuIndex === 20}
    <McpSettings />
  {:else if menuIndex === 77}
    <ThanksPage />
  {/if}
