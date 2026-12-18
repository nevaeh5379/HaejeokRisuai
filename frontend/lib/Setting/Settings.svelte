<script lang="ts">
    import { AccessibilityIcon, ActivityIcon, PackageIcon, ArchiveRestoreIcon, BotIcon, BoxIcon, CodeIcon, ContactIcon, DatabaseIcon, HardDriveIcon, LanguagesIcon, MonitorIcon, Sailboat, CircleXIcon, CircleArrowLeft, KeyboardIcon, SparkleIcon, ChevronRight, KeyIcon, SlidersHorizontal, MessageSquareIcon, LayersIcon } from "@lucide/svelte";
    import { language } from "src/lang";
    import DisplaySettings from "./Pages/DisplaySettings.svelte";
    import UserSettings from "./Pages/UserSettings.svelte";
    import BotSettings from "./Pages/BotSettings.svelte";
    import OtherBotSettings from "./Pages/OtherBotSettings.svelte";
    import PluginSettings from "./Pages/PluginSettings.svelte";
    import AdvancedSettings from "./Pages/AdvancedSettings.svelte";
    import { additionalSettingsMenu, easyPanelStore, MobileGUI, SettingsMenuIndex, settingsOpen, mobileBotTargetStore } from "src/ts/stores.svelte";
    import { createSqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
    import { trackSettingKeys } from "src/ts/storage/sql/storageEvents.svelte";
    import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
    import Communities from "./Pages/Communities.svelte";
    import GlobalLoreBookSettings from "./Pages/GlobalLoreBookSettings.svelte";
    import Lorepreset from "./lorepreset.svelte";
    import GlobalRegex from "./Pages/GlobalRegex.svelte";
    import LanguageSettings from "./Pages/LanguageSettings.svelte";
    import AccessibilitySettings from "./Pages/AccessibilitySettings.svelte";
    import PersonaSettings from "./Pages/PersonaSettings.svelte";
    import PromptSettings from "./Pages/PromptSettings.svelte";
    import ThanksPage from "./Pages/ThanksPage.svelte";
    import ModuleSettings from "./Pages/Module/ModuleSettings.svelte";
    import { isLite } from "src/ts/lite";
    import HotkeySettings from "./Pages/HotkeySettings.svelte";
    import PluginDefinedIcon from "../Others/PluginDefinedIcon.svelte";
    import PostgresDbExplorerSettings from "./Pages/PostgresDbExplorerSettings.svelte";
    import StorageExplorerSettings from "./Pages/StorageExplorerSettings.svelte";
    import BrowserDbExplorerSettings from "./Pages/BrowserDbExplorerSettings.svelte";
    import BrowserStorageExplorerSettings from "./Pages/BrowserStorageExplorerSettings.svelte";
    import PluginStorageExplorerSettings from "./Pages/PluginStorageExplorerSettings.svelte";
    import StorageSettings from "./Pages/StorageSettings.svelte";
    import { isNodeServer, isTauri, isTauriWindows } from "src/ts/platform";
    import { windowDragRegion } from "src/ts/nativeWindowChrome";
    import SettingsSearch from "./SettingsSearch.svelte";
    import {
        scrollToSettingAnchor,
        type SettingSearchResult,
    } from "src/ts/setting/searchIndex";

    const settingsKeys = ["enableRisuaiProTools", "settingsCloseButtonSize"] as const;
    const settingsDefaults = { enableRisuaiProTools: false, settingsCloseButtonSize: 24 };
    const settingsQuery = createSqlQuery({
        query: async () => {
            trackSettingKeys(settingsKeys);
            const sql = await getSqlStorage();
            return sql.setting.getMany(settingsKeys);
        },
    });
    const settings = $derived({
        ...settingsDefaults,
        ...(settingsQuery.data ?? {}),
    });
    const enableRisuaiProTools = $derived(settings.enableRisuaiProTools);
    const settingsCloseButtonSize = $derived(settings.settingsCloseButtonSize);

    let openLoreList = $state(false)
    let dbExplorerOpen = $state(false)
    let storageExplorerOpen = $state(false)
    let pluginStorageExplorerOpen = $state(false)
    let searchNavigation = $state<{ menuIndex: number; subTab?: number; modelTab?: 'main' | 'sub' | 'provider' } | null>(null)
    let desktopBotTarget = $state<{ submenu: number; modelTab?: 'main' | 'sub' | 'provider' }>({ submenu: 0, modelTab: 'main' })
    let innerWidth = $state(typeof window !== "undefined" ? window.innerWidth : 1200)
    let isMobile = $derived(innerWidth < 768 || $MobileGUI)
    const hasLocalExplorers = !isNodeServer

    $effect(() => {
        if (!isMobile && $SettingsMenuIndex === -1) {
            $SettingsMenuIndex = 1
        }
        if ($SettingsMenuIndex === -1) {
            $mobileBotTargetStore = null
        }
        if (searchNavigation && searchNavigation.menuIndex === 1 && searchNavigation.subTab !== undefined) {
            desktopBotTarget = { submenu: searchNavigation.subTab, modelTab: searchNavigation.modelTab || 'main' }
        }
    })

    let currentMenuTitle = $derived.by(() => {
        if (isMobile && $SettingsMenuIndex === 1 && $mobileBotTargetStore?.title) {
            return $mobileBotTargetStore.title;
        }
        switch ($SettingsMenuIndex) {
            case 0: return `${language.data} & ${language.backup}`;
            case 1: return language.chatBot;
            case 2: return language.otherBots;
            case 3: return language.display;
            case 4: return language.plugin;
            case 6: return language.advancedSettings;
            case 7: return language.community;
            case 8: return language.globalLoreBook;
            case 9: return language.globalRegexScript;
            case 10: return language.language;
            case 11: return language.accessibility;
            case 12: return language.persona;
            case 13: return language.promptTemplate;
            case 14: return language.modules;
            case 15: return language.hotkey;
            case 17: return "저장소";
            case 77: return language.supporterThanks;
            default: return language.settings;
        }
    })

    $effect(() => {
        if (searchNavigation && $SettingsMenuIndex !== searchNavigation.menuIndex) {
            searchNavigation = null
        }
    })

    function handleSearchSelect(result: SettingSearchResult) {
        const target = result.target
        if (target.kind === "dbExplorer") {
            storageExplorerOpen = false
            pluginStorageExplorerOpen = false
            dbExplorerOpen = true
            return
        }
        if (target.kind === "storageExplorer") {
            dbExplorerOpen = false
            pluginStorageExplorerOpen = false
            storageExplorerOpen = true
            return
        }
        dbExplorerOpen = false
        storageExplorerOpen = false
        pluginStorageExplorerOpen = false
        searchNavigation = { menuIndex: target.menuIndex, subTab: target.subTab, modelTab: target.modelTab }
        if (isMobile && target.menuIndex === 1) {
            $mobileBotTargetStore = {
                submenu: target.subTab ?? 0,
                modelTab: target.modelTab,
                title: result.label,
            }
        }
        $SettingsMenuIndex = target.menuIndex
        if (target.itemId) {
            requestAnimationFrame(() => scrollToSettingAnchor(target.itemId!))
        }
    }

</script>

<svelte:window bind:innerWidth />

{#snippet desktopMenuButtons()}
    <SettingsSearch onselect={handleSearchSelect} />

    {#if !$isLite}
        <button class="flex gap-2 items-center hover:text-textcolor"
            class:text-textcolor={$SettingsMenuIndex === 1 || $SettingsMenuIndex === 13}
            class:text-textcolor2={$SettingsMenuIndex !== 1 && $SettingsMenuIndex !== 13}
            onclick={() => {
                $SettingsMenuIndex = 1
        }}>
            <BotIcon />
            <span>{language.chatBot}</span>
        </button>

        <div class="rs-settings-bot-submenu flex flex-col ml-3 pl-3 border-l border-darkborderc/60 gap-1 my-1">
            <button
                title={language.mainModelCardDesc}
                class="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors text-left {$SettingsMenuIndex === 1 && desktopBotTarget.submenu === 0 && desktopBotTarget.modelTab === 'main' ? 'bg-darkbutton text-textcolor font-bold shadow-xs' : 'text-textcolor2 hover:text-textcolor hover:bg-darkbutton/40'}"
                onclick={() => { $SettingsMenuIndex = 1; desktopBotTarget = { submenu: 0, modelTab: 'main' }; }}
            >
                <BotIcon size={13} />
                <span class="truncate">{language.mainModelCardTitle || language.model}</span>
            </button>
            <button
                class="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors text-left {$SettingsMenuIndex === 1 && desktopBotTarget.submenu === 0 && desktopBotTarget.modelTab === 'sub' ? 'bg-darkbutton text-textcolor font-bold shadow-xs' : 'text-textcolor2 hover:text-textcolor hover:bg-darkbutton/40'}"
                onclick={() => { $SettingsMenuIndex = 1; desktopBotTarget = { submenu: 0, modelTab: 'sub' }; }}
            >
                <SparkleIcon size={13} />
                <span class="truncate">{language.subModelCardTitle || language.submodel}</span>
            </button>
            <button
                title={language.providerCredentialsDesc}
                class="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors text-left {$SettingsMenuIndex === 1 && desktopBotTarget.submenu === 0 && desktopBotTarget.modelTab === 'provider' ? 'bg-darkbutton text-textcolor font-bold shadow-xs' : 'text-textcolor2 hover:text-textcolor hover:bg-darkbutton/40'}"
                onclick={() => { $SettingsMenuIndex = 1; desktopBotTarget = { submenu: 0, modelTab: 'provider' }; }}
            >
                <KeyIcon size={13} />
                <span class="truncate">{language.providerSettings || "API & Providers"}</span>
            </button>
            <button
                class="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors text-left {$SettingsMenuIndex === 1 && desktopBotTarget.submenu === 1 ? 'bg-darkbutton text-textcolor font-bold shadow-xs' : 'text-textcolor2 hover:text-textcolor hover:bg-darkbutton/40'}"
                onclick={() => { $SettingsMenuIndex = 1; desktopBotTarget = { submenu: 1 }; }}
            >
                <SlidersHorizontal size={13} />
                <span class="truncate">{language.parameters}</span>
            </button>
            <button
                class="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors text-left {$SettingsMenuIndex === 1 && desktopBotTarget.submenu === 2 ? 'bg-darkbutton text-textcolor font-bold shadow-xs' : 'text-textcolor2 hover:text-textcolor hover:bg-darkbutton/40'}"
                onclick={() => { $SettingsMenuIndex = 1; desktopBotTarget = { submenu: 2 }; }}
            >
                <MessageSquareIcon size={13} />
                <span class="truncate">{language.prompt}</span>
            </button>
            <button
                class="flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs transition-colors text-left {$SettingsMenuIndex === 1 && desktopBotTarget.submenu === 3 ? 'bg-darkbutton text-textcolor font-bold shadow-xs' : 'text-textcolor2 hover:text-textcolor hover:bg-darkbutton/40'}"
                onclick={() => { $SettingsMenuIndex = 1; desktopBotTarget = { submenu: 3 }; }}
            >
                <LayersIcon size={13} />
                <span class="truncate">{language.others}</span>
            </button>
        </div>

        <button class="flex gap-2 items-center hover:text-textcolor"
            class:text-textcolor={$SettingsMenuIndex === 12}
            class:text-textcolor2={$SettingsMenuIndex !== 12}
            onclick={() => {
                $SettingsMenuIndex = 12
        }}>
            <ContactIcon />
            <span>{language.persona}</span>
        </button>
        <button class="flex gap-2 items-center hover:text-textcolor"
            class:text-textcolor={$SettingsMenuIndex === 2}
            class:text-textcolor2={$SettingsMenuIndex !== 2}
            onclick={() => {
                $SettingsMenuIndex = 2
        }}>
            <Sailboat />
            <span>{language.otherBots}</span>
        </button>
        <button class="flex gap-2 items-center hover:text-textcolor"
            class:text-textcolor={$SettingsMenuIndex === 3}
            class:text-textcolor2={$SettingsMenuIndex !== 3}
            onclick={() => {
                $SettingsMenuIndex = 3
        }}>
            <MonitorIcon />
            <span>{language.display}</span>
        </button>
    {/if}
    <button class="flex gap-2 items-center hover:text-textcolor"
        class:text-textcolor={$SettingsMenuIndex === 10}
        class:text-textcolor2={$SettingsMenuIndex !== 10}
        onclick={() => {
            $SettingsMenuIndex = 10
    }}>
        <LanguagesIcon />
        <span>{language.language}</span>
    </button>
    {#if !$isLite}
        <button class="flex gap-2 items-center hover:text-textcolor"
            class:text-textcolor={$SettingsMenuIndex === 11}
            class:text-textcolor2={$SettingsMenuIndex !== 11}
            onclick={() => {
                $SettingsMenuIndex = 11
        }}>
            <AccessibilityIcon />
            <span>{language.accessibility}</span>
        </button>
        <button class="flex gap-2 items-center hover:text-textcolor"
            class:text-textcolor={$SettingsMenuIndex === 14}
            class:text-textcolor2={$SettingsMenuIndex !== 14}
            onclick={() => {
                $SettingsMenuIndex = 14
        }}>
            <PackageIcon />
            <span>{language.modules}</span>
        </button>
        <button class="flex gap-2 items-center hover:text-textcolor"
            class:text-textcolor={$SettingsMenuIndex === 4}
            class:text-textcolor2={$SettingsMenuIndex !== 4}
            onclick={() => {
            $SettingsMenuIndex = 4
        }}>
            <CodeIcon />
            <span>{language.plugin}</span>
        </button>
    {/if}
    <button class="flex gap-2 items-center hover:text-textcolor"
        class:text-textcolor={$SettingsMenuIndex === 0}
        class:text-textcolor2={$SettingsMenuIndex !== 0}
        onclick={() => {
            $SettingsMenuIndex = 0
    }}>
        <ArchiveRestoreIcon />
        <span>{language.data} & {language.backup}</span>
    </button>
    <button class="flex gap-2 items-center hover:text-textcolor"
        class:text-textcolor={$SettingsMenuIndex === 17}
        class:text-textcolor2={$SettingsMenuIndex !== 17}
        onclick={() => {
            $SettingsMenuIndex = 17
    }}>
        <HardDriveIcon />
        <span>저장소</span>
    </button>
    <button class="flex gap-2 items-center hover:text-textcolor"
            class:text-textcolor={$SettingsMenuIndex === 15}
            class:text-textcolor2={$SettingsMenuIndex !== 15}
            onclick={() => {
            $SettingsMenuIndex = 15
        }}>
            <KeyboardIcon />
            <span>{language.hotkey}</span>
        </button>
    {#if !$isLite}
        <button class="flex gap-2 items-center hover:text-textcolor"
            class:text-textcolor={$SettingsMenuIndex === 6}
            class:text-textcolor2={$SettingsMenuIndex !== 6}
            onclick={() => {
            $SettingsMenuIndex = 6
        }}>
            <ActivityIcon />
            <span>{language.advancedSettings}</span>
        </button>
        {#if isNodeServer || hasLocalExplorers}
            <button class="flex gap-2 items-center hover:text-textcolor"
                class:text-textcolor={dbExplorerOpen}
                class:text-textcolor2={!dbExplorerOpen}
                onclick={() => {
                    storageExplorerOpen = false
                    pluginStorageExplorerOpen = false
                    dbExplorerOpen = true
            }}>
                <DatabaseIcon />
                <span>{language.postgresDbExplorer}</span>
            </button>
            <button class="flex gap-2 items-center hover:text-textcolor"
                class:text-textcolor={storageExplorerOpen}
                class:text-textcolor2={!storageExplorerOpen}
                onclick={() => {
                    dbExplorerOpen = false
                    pluginStorageExplorerOpen = false
                    storageExplorerOpen = true
            }}>
                <HardDriveIcon />
                <span>{language.storageExplorer}</span>
            </button>
        {/if}
        <button class="flex gap-2 items-center hover:text-textcolor"
            class:text-textcolor={pluginStorageExplorerOpen}
            class:text-textcolor2={!pluginStorageExplorerOpen}
            onclick={() => {
                dbExplorerOpen = false
                storageExplorerOpen = false
                pluginStorageExplorerOpen = true
        }}>
            <CodeIcon />
            <span>{language.pluginStorageExplorer}</span>
        </button>
        <button class="flex gap-2 items-center hover:text-textcolor"
            class:text-textcolor={$SettingsMenuIndex === 77}
            class:text-textcolor2={$SettingsMenuIndex !== 77}
            onclick={() => {
            $SettingsMenuIndex = 77
        }}>
            <BoxIcon />
            <span>{language.supporterThanks}</span>
        </button>
        {#each additionalSettingsMenu as menu}
            <button class="flex gap-2 items-center hover:text-textcolor text-textcolor2"
                onclick={() => {
                    menu.callback()
            }}>
                <PluginDefinedIcon ico={menu} />
                <span>{menu.name}</span>
            </button>
        {/each}

        {#if enableRisuaiProTools}
            <button class="flex gap-2 items-center hover:text-textcolor"
                class:text-textcolor={$SettingsMenuIndex === 16}
                class:text-textcolor2={$SettingsMenuIndex !== 16}
                onclick={() => {
                easyPanelStore.open = true
            }}>
                <!-- From Lucide Icons, licensed under MIT/ISC License, modified to fit the design. see license from bundled lucide icons. -->
                <svg width={24} height={24}>
                    <defs>
                        <linearGradient id={`grad1`} x1='0' y1='0' x2='1' y2='0'>
                        <stop offset='0%' style="stop-color:#587bff"/>
                        <stop offset='100%' style="stop-color:#00a1ad"/>
                        </linearGradient>
                    </defs>
                        <SparkleIcon color="url(#grad1)" />
                </svg>
                <span>{language.easyPanel}</span>
            </button>
        {/if}
    {/if}
{/snippet}

{#snippet mobileMenuList()}
    <div class="flex flex-col gap-5 p-4 pb-[max(var(--risu-safe-area-inset-bottom),32px)]">
        <SettingsSearch onselect={handleSearchSelect} />

        {#if !$isLite}
            <!-- Group 1: AI & Chat -->
            <div class="flex flex-col gap-1.5">
                <span class="text-xs font-semibold text-textcolor2 uppercase tracking-wider px-2">AI & Chat</span>
                <div class="bg-darkbg rounded-2xl border border-darkborderc overflow-hidden divide-y divide-darkborderc/40 shadow-xs">
                    <!-- 1. AI Model Selection -->
                    <button
                        class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                        onclick={() => {
                            $mobileBotTargetStore = { submenu: 0, modelTab: 'main', title: language.mainModelCardTitle || language.model };
                            $SettingsMenuIndex = 1;
                        }}
                    >
                        <div class="flex items-center gap-3.5 min-w-0">
                            <div class="w-8 h-8 rounded-lg bg-blue-500/15 text-blue-400 flex items-center justify-center shrink-0">
                                <BotIcon size={18} />
                            </div>
                            <span class="text-base font-medium text-textcolor truncate">{language.mainModelCardTitle || language.model}</span>
                        </div>
                        <ChevronRight size={18} class="text-textcolor2/60 shrink-0" />
                    </button>

                    <!-- 2. Auxiliary Model Selection -->
                    <button
                        class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                        onclick={() => {
                            $mobileBotTargetStore = { submenu: 0, modelTab: 'sub', title: language.subModelCardTitle || language.submodel };
                            $SettingsMenuIndex = 1;
                        }}
                    >
                        <div class="flex items-center gap-3.5 min-w-0">
                            <div class="w-8 h-8 rounded-lg bg-blue-500/15 text-blue-400 flex items-center justify-center shrink-0">
                                <SparkleIcon size={18} />
                            </div>
                            <span class="text-base font-medium text-textcolor truncate">{language.subModelCardTitle || language.submodel}</span>
                        </div>
                        <ChevronRight size={18} class="text-textcolor2/60 shrink-0" />
                    </button>

                    <!-- 3. API Keys & Providers -->
                    <button
                        class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                        onclick={() => {
                            $mobileBotTargetStore = { submenu: 0, modelTab: 'provider', title: language.providerSettings || "API & Providers" };
                            $SettingsMenuIndex = 1;
                        }}
                    >
                        <div class="flex items-center gap-3.5 min-w-0">
                            <div class="w-8 h-8 rounded-lg bg-blue-500/15 text-blue-400 flex items-center justify-center shrink-0">
                                <KeyIcon size={18} />
                            </div>
                            <span class="text-base font-medium text-textcolor truncate">{language.providerSettings || "API & Providers"}</span>
                        </div>
                        <ChevronRight size={18} class="text-textcolor2/60 shrink-0" />
                    </button>

                    <!-- 4. Generation Parameters -->
                    <button
                        class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                        onclick={() => {
                            $mobileBotTargetStore = { submenu: 1, title: language.parameters };
                            $SettingsMenuIndex = 1;
                        }}
                    >
                        <div class="flex items-center gap-3.5 min-w-0">
                            <div class="w-8 h-8 rounded-lg bg-blue-500/15 text-blue-400 flex items-center justify-center shrink-0">
                                <SlidersHorizontal size={18} />
                            </div>
                            <span class="text-base font-medium text-textcolor truncate">{language.parameters}</span>
                        </div>
                        <ChevronRight size={18} class="text-textcolor2/60 shrink-0" />
                    </button>

                    <!-- 5. Prompts & Formats -->
                    <button
                        class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                        onclick={() => {
                            $mobileBotTargetStore = { submenu: 2, title: language.prompt };
                            $SettingsMenuIndex = 1;
                        }}
                    >
                        <div class="flex items-center gap-3.5 min-w-0">
                            <div class="w-8 h-8 rounded-lg bg-blue-500/15 text-blue-400 flex items-center justify-center shrink-0">
                                <MessageSquareIcon size={18} />
                            </div>
                            <span class="text-base font-medium text-textcolor truncate">{language.prompt}</span>
                        </div>
                        <ChevronRight size={18} class="text-textcolor2/60 shrink-0" />
                    </button>

                    <!-- 6. Others -->
                    <button
                        class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                        onclick={() => {
                            $mobileBotTargetStore = { submenu: 3, title: language.others };
                            $SettingsMenuIndex = 1;
                        }}
                    >
                        <div class="flex items-center gap-3.5 min-w-0">
                            <div class="w-8 h-8 rounded-lg bg-blue-500/15 text-blue-400 flex items-center justify-center shrink-0">
                                <LayersIcon size={18} />
                            </div>
                            <span class="text-base font-medium text-textcolor truncate">{language.others}</span>
                        </div>
                        <ChevronRight size={18} class="text-textcolor2/60 shrink-0" />
                    </button>

                    <!-- 6. Persona -->
                    <button
                        class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                        onclick={() => { $SettingsMenuIndex = 12; }}
                    >
                        <div class="flex items-center gap-3.5 min-w-0">
                            <div class="w-8 h-8 rounded-lg bg-blue-500/15 text-blue-400 flex items-center justify-center shrink-0">
                                <ContactIcon size={18} />
                            </div>
                            <span class="text-base font-medium text-textcolor truncate">{language.persona}</span>
                        </div>
                        <ChevronRight size={18} class="text-textcolor2/60 shrink-0" />
                    </button>

                    <!-- 7. Modules -->
                    <button
                        class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                        onclick={() => { $SettingsMenuIndex = 14; }}
                    >
                        <div class="flex items-center gap-3.5 min-w-0">
                            <div class="w-8 h-8 rounded-lg bg-blue-500/15 text-blue-400 flex items-center justify-center shrink-0">
                                <PackageIcon size={18} />
                            </div>
                            <span class="text-base font-medium text-textcolor truncate">{language.modules}</span>
                        </div>
                        <ChevronRight size={18} class="text-textcolor2/60 shrink-0" />
                    </button>

                    <!-- 8. Other Bots -->
                    <button
                        class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                        onclick={() => { $SettingsMenuIndex = 2; }}
                    >
                        <div class="flex items-center gap-3.5 min-w-0">
                            <div class="w-8 h-8 rounded-lg bg-blue-500/15 text-blue-400 flex items-center justify-center shrink-0">
                                <Sailboat size={18} />
                            </div>
                            <span class="text-base font-medium text-textcolor truncate">{language.otherBots}</span>
                        </div>
                        <ChevronRight size={18} class="text-textcolor2/60 shrink-0" />
                    </button>
                </div>
            </div>
        {/if}

        <!-- Group 2: Display & System -->
        <div class="flex flex-col gap-1.5">
            <span class="text-xs font-semibold text-textcolor2 uppercase tracking-wider px-2">Interface & System</span>
            <div class="bg-darkbg rounded-2xl border border-darkborderc overflow-hidden divide-y divide-darkborderc/40 shadow-xs">
                {#if !$isLite}
                    <button
                        class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                        onclick={() => { $SettingsMenuIndex = 3; }}
                    >
                        <div class="flex items-center gap-3.5 min-w-0">
                            <div class="w-8 h-8 rounded-lg bg-emerald-500/15 text-emerald-400 flex items-center justify-center shrink-0">
                                <MonitorIcon size={18} />
                            </div>
                            <span class="text-base font-medium text-textcolor truncate">{language.display}</span>
                        </div>
                        <ChevronRight size={18} class="text-textcolor2/60 shrink-0" />
                    </button>
                {/if}
                <button
                    class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                    onclick={() => { $SettingsMenuIndex = 10; }}
                >
                    <div class="flex items-center gap-3.5 min-w-0">
                        <div class="w-8 h-8 rounded-lg bg-emerald-500/15 text-emerald-400 flex items-center justify-center shrink-0">
                            <LanguagesIcon size={18} />
                        </div>
                        <span class="text-base font-medium text-textcolor truncate">{language.language}</span>
                    </div>
                    <ChevronRight size={18} class="text-textcolor2/60 shrink-0" />
                </button>
                {#if !$isLite}
                    <button
                        class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                        onclick={() => { $SettingsMenuIndex = 11; }}
                    >
                        <div class="flex items-center gap-3.5 min-w-0">
                            <div class="w-8 h-8 rounded-lg bg-emerald-500/15 text-emerald-400 flex items-center justify-center shrink-0">
                                <AccessibilityIcon size={18} />
                            </div>
                            <span class="text-base font-medium text-textcolor truncate">{language.accessibility}</span>
                        </div>
                        <ChevronRight size={18} class="text-textcolor2/60 shrink-0" />
                    </button>
                    <button
                        class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                        onclick={() => { $SettingsMenuIndex = 15; }}
                    >
                        <div class="flex items-center gap-3.5 min-w-0">
                            <div class="w-8 h-8 rounded-lg bg-emerald-500/15 text-emerald-400 flex items-center justify-center shrink-0">
                                <KeyboardIcon size={18} />
                            </div>
                            <span class="text-base font-medium text-textcolor truncate">{language.hotkey}</span>
                        </div>
                        <ChevronRight size={18} class="text-textcolor2/60 shrink-0" />
                    </button>
                {/if}
            </div>
        </div>

        <!-- Group 3: Account & Advanced -->
        <div class="flex flex-col gap-1.5">
            <span class="text-xs font-semibold text-textcolor2 uppercase tracking-wider px-2">Account & Data</span>
            <div class="bg-darkbg rounded-2xl border border-darkborderc overflow-hidden divide-y divide-darkborderc/40 shadow-xs">
                <button
                    class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                    onclick={() => { $SettingsMenuIndex = 0; }}
                >
                    <div class="flex items-center gap-3.5 min-w-0">
                        <div class="w-8 h-8 rounded-lg bg-purple-500/15 text-purple-400 flex items-center justify-center shrink-0">
                            <ArchiveRestoreIcon size={18} />
                        </div>
                        <span class="text-base font-medium text-textcolor truncate">{language.data} & {language.backup}</span>
                    </div>
                    <ChevronRight size={18} class="text-textcolor2/60 shrink-0" />
                </button>
                <button
                    class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                    onclick={() => { $SettingsMenuIndex = 17; }}
                >
                    <div class="flex items-center gap-3.5 min-w-0">
                        <div class="w-8 h-8 rounded-lg bg-purple-500/15 text-purple-400 flex items-center justify-center shrink-0">
                            <HardDriveIcon size={18} />
                        </div>
                        <span class="text-base font-medium text-textcolor truncate">저장소</span>
                    </div>
                    <ChevronRight size={18} class="text-textcolor2/60 shrink-0" />
                </button>
                {#if !$isLite}
                    <button
                        class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                        onclick={() => { $SettingsMenuIndex = 4; }}
                    >
                        <div class="flex items-center gap-3.5 min-w-0">
                            <div class="w-8 h-8 rounded-lg bg-purple-500/15 text-purple-400 flex items-center justify-center shrink-0">
                                <CodeIcon size={18} />
                            </div>
                            <span class="text-base font-medium text-textcolor truncate">{language.plugin}</span>
                        </div>
                        <ChevronRight size={18} class="text-textcolor2/60 shrink-0" />
                    </button>
                    <button
                        class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                        onclick={() => { $SettingsMenuIndex = 6; }}
                    >
                        <div class="flex items-center gap-3.5 min-w-0">
                            <div class="w-8 h-8 rounded-lg bg-purple-500/15 text-purple-400 flex items-center justify-center shrink-0">
                                <ActivityIcon size={18} />
                            </div>
                            <span class="text-base font-medium text-textcolor truncate">{language.advancedSettings}</span>
                        </div>
                        <ChevronRight size={18} class="text-textcolor2/60 shrink-0" />
                    </button>
                    {#if isNodeServer || hasLocalExplorers}
                        <button
                            class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                            onclick={() => { storageExplorerOpen = false; pluginStorageExplorerOpen = false; dbExplorerOpen = true; }}
                        >
                            <div class="flex items-center gap-3.5 min-w-0">
                                <div class="w-8 h-8 rounded-lg bg-purple-500/15 text-purple-400 flex items-center justify-center shrink-0">
                                    <DatabaseIcon size={18} />
                                </div>
                                <span class="text-base font-medium text-textcolor truncate">{language.postgresDbExplorer}</span>
                            </div>
                            <ChevronRight size={18} class="text-textcolor2/60 shrink-0" />
                        </button>
                        <button
                            class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                            onclick={() => { dbExplorerOpen = false; pluginStorageExplorerOpen = false; storageExplorerOpen = true; }}
                        >
                            <div class="flex items-center gap-3.5 min-w-0">
                                <div class="w-8 h-8 rounded-lg bg-purple-500/15 text-purple-400 flex items-center justify-center shrink-0">
                                    <HardDriveIcon size={18} />
                                </div>
                                <span class="text-base font-medium text-textcolor truncate">{language.storageExplorer}</span>
                            </div>
                            <ChevronRight size={18} class="text-textcolor2/60 shrink-0" />
                        </button>
                    {/if}
                    <button
                        class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                        onclick={() => { dbExplorerOpen = false; storageExplorerOpen = false; pluginStorageExplorerOpen = true; }}
                    >
                        <div class="flex items-center gap-3.5 min-w-0">
                            <div class="w-8 h-8 rounded-lg bg-purple-500/15 text-purple-400 flex items-center justify-center shrink-0">
                                <CodeIcon size={18} />
                            </div>
                            <span class="text-base font-medium text-textcolor truncate">{language.pluginStorageExplorer}</span>
                        </div>
                        <ChevronRight size={18} class="text-textcolor2/60 shrink-0" />
                    </button>
                    <button
                        class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                        onclick={() => { $SettingsMenuIndex = 77; }}
                    >
                        <div class="flex items-center gap-3.5 min-w-0">
                            <div class="w-8 h-8 rounded-lg bg-purple-500/15 text-purple-400 flex items-center justify-center shrink-0">
                                <BoxIcon size={18} />
                            </div>
                            <span class="text-base font-medium text-textcolor truncate">{language.supporterThanks}</span>
                        </div>
                        <ChevronRight size={18} class="text-textcolor2/60 shrink-0" />
                    </button>
                    {#each additionalSettingsMenu as menu}
                        <button
                            class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                            onclick={() => { menu.callback(); }}
                        >
                            <div class="flex items-center gap-3.5 min-w-0">
                                <div class="w-8 h-8 rounded-lg bg-purple-500/15 text-purple-400 flex items-center justify-center shrink-0">
                                    <PluginDefinedIcon ico={menu} />
                                </div>
                                <span class="text-base font-medium text-textcolor truncate">{menu.name}</span>
                            </div>
                            <ChevronRight size={18} class="text-textcolor2/60 shrink-0" />
                        </button>
                    {/each}
                    {#if enableRisuaiProTools}
                        <button
                            class="w-full flex items-center justify-between py-3.5 px-4 text-left transition-colors active:bg-textcolor/10 cursor-pointer"
                            onclick={() => { easyPanelStore.open = true; }}
                        >
                            <div class="flex items-center gap-3.5 min-w-0">
                                <div class="w-8 h-8 rounded-lg bg-purple-500/15 text-purple-400 flex items-center justify-center shrink-0">
                                    <SparkleIcon size={18} />
                                </div>
                                <span class="text-base font-medium text-textcolor truncate">{language.easyPanel}</span>
                            </div>
                            <ChevronRight size={18} class="text-textcolor2/60 shrink-0" />
                        </button>
                    {/if}
                {/if}
            </div>
        </div>
    </div>
{/snippet}

{#snippet pageContent()}
    {#if $SettingsMenuIndex === 0}
        <UserSettings />
    {:else if $SettingsMenuIndex === 1}
        <BotSettings
            targetSubmenu={searchNavigation?.menuIndex === 1 ? searchNavigation.subTab : (isMobile && $mobileBotTargetStore ? $mobileBotTargetStore.submenu : desktopBotTarget.submenu)}
            targetModelTab={searchNavigation?.menuIndex === 1 && searchNavigation.modelTab ? searchNavigation.modelTab : (isMobile && $mobileBotTargetStore?.modelTab ? $mobileBotTargetStore.modelTab : desktopBotTarget.modelTab)}
            hideTabs={!isMobile || !!$mobileBotTargetStore}
            goPromptTemplate={() => {
                $SettingsMenuIndex = 13
            }}
        />
    {:else if $SettingsMenuIndex === 2}
        <OtherBotSettings targetSubmenu={searchNavigation?.menuIndex === 2 ? searchNavigation.subTab : undefined} />
    {:else if $SettingsMenuIndex === 3}
        <DisplaySettings targetSubmenu={searchNavigation?.menuIndex === 3 ? searchNavigation.subTab : undefined} />
    {:else if $SettingsMenuIndex === 4}
        <PluginSettings />
    {:else if $SettingsMenuIndex === 6}
        <AdvancedSettings />
    {:else if $SettingsMenuIndex === 7}
        <Communities />
    {:else if $SettingsMenuIndex === 8}
        <GlobalLoreBookSettings bind:openLoreList />
    {:else if $SettingsMenuIndex === 9}
        <GlobalRegex/>
    {:else if $SettingsMenuIndex === 10}
        <LanguageSettings/>
    {:else if $SettingsMenuIndex === 11}
        <AccessibilitySettings/>
    {:else if $SettingsMenuIndex === 12}
        <PersonaSettings/>
    {:else if $SettingsMenuIndex === 14}
        <ModuleSettings/>
    {:else if $SettingsMenuIndex === 13}
        <PromptSettings onGoBack={() => {
            $SettingsMenuIndex = 1
        }}/>
    {:else if $SettingsMenuIndex === 15 && window.innerWidth >= 768}
        <HotkeySettings/>
    {:else if $SettingsMenuIndex === 17}
        <StorageSettings/>
    {:else if $SettingsMenuIndex === 77}
        <ThanksPage/>
    {/if}
{/snippet}

{#if isMobile}
    {#if $MobileGUI}
        <!-- MobileGUI embedded view in MobileBody -->
        <div class="flex-1 overflow-y-auto min-w-0 bg-bgcolor rs-setting-mobile-view w-full h-full">
            {#if $SettingsMenuIndex === -1}
                {@render mobileMenuList()}
            {:else}
                {#key $SettingsMenuIndex}
                    <div class="py-4 px-4 pb-[max(var(--risu-safe-area-inset-bottom),32px)] flex flex-col min-w-0">
                        {@render pageContent()}
                    </div>
                {/key}
            {/if}
        </div>
    {:else}
        <!-- Standalone Mobile Modal (Dynamic GUI) -->
        <div class="fixed inset-0 z-[900] bg-bgcolor flex flex-col w-full h-full text-textcolor overflow-hidden rs-setting-cont">
            <!-- Mobile Header (Safe Area Aware) -->
            <div class="relative w-full px-4 pt-[max(env(safe-area-inset-top),12px)] pb-3 border-b border-b-darkborderc bg-darkbg/95 backdrop-blur-md flex justify-between items-center shrink-0 z-20 rs-setting-mobile-header">
                <div
                    class="absolute inset-0 rs-setting-mobile-drag-region"
                    class:right-36={isTauriWindows}
                    use:windowDragRegion
                    aria-hidden="true"
                ></div>
                <div class="z-10 flex items-center gap-2 min-w-0 rs-setting-mobile-heading-group">
                    {#if $SettingsMenuIndex !== -1}
                        <button
                            class="hover:text-green-500 text-textcolor transition-colors cursor-pointer shrink-0 p-1 flex items-center justify-center"
                            onclick={() => {
                                $SettingsMenuIndex = -1;
                                $mobileBotTargetStore = null;
                            }}
                            aria-label="Back"
                        >
                            <CircleArrowLeft size={settingsCloseButtonSize || 24} />
                        </button>
                    {/if}
                    <h1 class="font-bold text-lg text-textcolor truncate m-0 rs-setting-mobile-title">
                        {$SettingsMenuIndex === -1 ? language.settings : currentMenuTitle}
                    </h1>
                </div>
                <button
                    class="relative z-10 hover:text-green-500 text-textcolor transition-colors cursor-pointer shrink-0 p-1 flex items-center justify-center"
                    onclick={() => {
                        settingsOpen.set(false);
                    }}
                    aria-label="Close"
                >
                    <CircleXIcon size={settingsCloseButtonSize || 24} />
                </button>
            </div>

            <!-- Mobile Content -->
            <div class="flex-1 overflow-y-auto min-w-0 bg-bgcolor rs-setting-mobile-view">
                {#if $SettingsMenuIndex === -1}
                    {@render mobileMenuList()}
                {:else}
                    {#key $SettingsMenuIndex}
                        <div class="py-4 px-4 pb-[max(var(--risu-safe-area-inset-bottom),32px)] flex flex-col min-w-0">
                            {@render pageContent()}
                        </div>
                    {/key}
                {/if}
            </div>
        </div>
    {/if}
{:else}
    <!-- Desktop Floating Modal -->
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <div
        class="fixed inset-0 z-[900] bg-black/60 backdrop-blur-[2px] flex items-center justify-center p-2 sm:p-4 md:p-6 rs-setting-backdrop"
        role="presentation"
        onclick={(e) => {
            if (e.target === e.currentTarget) {
                settingsOpen.set(false);
            }
        }}
    >
        {#if isTauri}
            <div
                class="fixed top-0 left-0 h-8 z-[915]"
                class:right-1={!isTauriWindows}
                class:right-36={isTauriWindows}
                use:windowDragRegion
                aria-hidden="true"
            ></div>
        {/if}

        <div class="relative w-[90vw] h-[90vh] bg-bgcolor rounded-2xl shadow-2xl border border-darkborderc overflow-hidden flex flex-row rs-setting-cont-2">
            {#if isTauri}
                <div
                    class="absolute top-0 left-0 right-14 h-6 z-10"
                    use:windowDragRegion
                    aria-hidden="true"
                ></div>
            {/if}

            <!-- Sidebar -->
            <div class="rs-settings-menu flex h-full flex-col p-4 pt-6 gap-2 overflow-y-auto relative rs-setting-cont-3 shrink-0 bg-darkbg border-r border-darkborderc w-64 md:w-72">
                {@render desktopMenuButtons()}
            </div>

            <!-- Content Area -->
            {#key $SettingsMenuIndex}
                <div class="grow py-6 px-6 bg-bgcolor flex flex-col text-textcolor overflow-y-auto relative rs-setting-cont-4 min-w-0">
                    {@render pageContent()}
                </div>
            {/key}

            <!-- Close Button -->
            <button
                class="absolute top-3 right-3 hover:text-green-500 text-textcolor p-1.5 transition-colors z-20 cursor-pointer"
                onclick={() => {
                    settingsOpen.set(false);
                }}
                aria-label="Close"
            >
                <CircleXIcon size={settingsCloseButtonSize || 24} />
            </button>
        </div>
    </div>
{/if}

{#if openLoreList || dbExplorerOpen || storageExplorerOpen || pluginStorageExplorerOpen}
    <div class="fixed inset-0 z-[910]">
        {#if openLoreList}
            <Lorepreset close={() => {openLoreList = false}} />
        {/if}
        {#if dbExplorerOpen}
            {#if isNodeServer}
                <PostgresDbExplorerSettings close={() => {dbExplorerOpen = false}} />
            {:else if hasLocalExplorers}
                <BrowserDbExplorerSettings close={() => {dbExplorerOpen = false}} />
            {/if}
        {/if}
        {#if storageExplorerOpen}
            {#if isNodeServer}
                <StorageExplorerSettings close={() => {storageExplorerOpen = false}} />
            {:else if hasLocalExplorers}
                <BrowserStorageExplorerSettings close={() => {storageExplorerOpen = false}} />
            {/if}
        {/if}
        {#if pluginStorageExplorerOpen}
            <PluginStorageExplorerSettings close={() => {pluginStorageExplorerOpen = false}} />
        {/if}
    </div>
{/if}

<style>
    :global(.rs-setting-mobile-view h2:first-of-type) {
        display: none !important;
    }
</style>
