import { activeSelection, clearActiveSelection, selectCharacter } from "./storage/sql/activeSelection.svelte";
import { getSqlStorage } from "./storage/sql/sqlStorageFactory";
import { storageVersion } from "./storage/sql/storageEvents.svelte";
import { mobileSettingsReturnChar } from "./character/stores.svelte";
import { writable } from "svelte/store";

type AlertData = {
  type:
    | "error"
    | "normal"
    | "none"
    | "ask"
    | "wait"
    | "selectChar"
    | "input"
    | "toast"
    | "wait2"
    | "markdown"
    | "select"
    | "tos"
    | "risu-tos"
    | "cardexport"
    | "requestdata"
    | "addchar"
    | "hypaV2"
    | "selectModule"
    | "chatOptions"
    | "pukmakkurit"
    | "branches"
    | "progress"
    | "pluginconfirm"
    | "requestlogs";
  msg: string;
  submsg?: string;
  datalist?: [string, string][];
  stackTrace?: string;
  defaultValue?: string;
  mascot?: "help" | "backup";
  progressSteps?: string[];
  progressStep?: number;
  progressStepRatio?: number;
  progressBars?: Array<{
    label: string;
    progress: number;
    detail?: string;
  }>;
};

type PluginSafetyError = {
  message: string;
  userAlertKey:
    | "eval"
    | "globalAccess"
    | "thisOutsideClass"
    | "errorInVerification"
    | "storageAccess";
};

export function isMobileGUIActive(betaEnabled = false): boolean {
  return Boolean(
    import.meta.env.VITE_RISU_LITE === "TRUE" ||
    (betaEnabled && window.innerWidth <= 800),
  );
}

export function syncMobileGUI(betaEnabled = false) {
  const active = isMobileGUIActive(betaEnabled);
  if (active) {
    void import("./hotkey").then(({ initMobileGesture }) => {
      initMobileGesture();
    });
  }

  MobileGUI.set(active);
  return active;
}

function updateSize() {
  SizeStore.set({
    w: window.innerWidth,
    h: window.innerHeight,
  });
  DynamicGUI.set(window.innerWidth <= 1024);
  void getSqlStorage()
    .then(async (sql) => {
      const betaMobileGUI =
        (await sql.setting.get("betaMobileGUI")) ?? false;
      syncMobileGUI(betaMobileGUI);
    })
    .catch(() => {
      syncMobileGUI(false);
    });
}

export const SizeStore = writable({
  w: 0,
  h: 0,
});

export const appShellReady = writable(false);
export const startupPhase = writable<
  "core-loading" | "shell-ready" | "chat-ready"
>("core-loading");
export { saving } from "./storage/sql/saveActivity.svelte";
export const AccountWarning = writable("");
export const DynamicGUI = writable(false);
export const sideBarClosing = writable(false);
export const sideBarStore = writable(window.innerWidth > 1024);
export const selectedCharID = writable<number>(-1);
export const CurrentTriggerIdStore = writable<string | null>(null);
export const ViewBoxsize = writable({ width: 12 * 16, height: 12 * 16 }); // Default width and height in pixels
export const settingsOpen = writable(false);
export const botMakerMode = writable(false);
export const moduleBackgroundEmbedding = writable("");
export const openPresetList = writable(false);
export const openPersonaList = writable(false);
export const bookmarkListOpen = writable(false);
export const MobileGUI = writable(false);
export const MobileGUIStack = writable(1);
export const MobileSideBar = writable(0);
export const SettingsMenuIndex = writable(-1);
export const ScrollToMessageStore = $state({ value: -1 });
export const OpenRealmStore = writable(false);
export const ShowRealmFrameStore = writable("");
export const PlaygroundStore = writable(0);
export const HideIconStore = writable(false);
export const CustomCSSStore = writable("");
export const SafeModeStore = writable(false);
export const MobileSearch = writable("");
export const messageSearchOpen = writable(false);
export const CustomGUISettingMenuStore = writable(false);
export const alertStore = writable({
  type: "none",
  msg: "n",
} as AlertData);
export const hypaV3ModalOpen = writable(false);
export const hypaV3ProgressStore = writable({
  open: false,
  miniMsg: "",
  msg: "",
  subMsg: "",
});
CustomCSSStore.subscribe((css) => {
  console.log(css);
  const q = document.querySelector("#customcss");
  if (q) q.innerHTML = css;
  else {
    const s = document.createElement("style");
    s.id = "customcss";
    s.innerHTML = css;
    document.body.appendChild(s);
  }
});

updateSize();
window.addEventListener("resize", updateSize);
export const LoadingStatusState = $state({
  text: "",
});

export const QuickSettings = $state({
  open: false,
  index: 0,
});

export const pluginAlertModalStore = $state({
  open: false,
  errors: [] as PluginSafetyError[],
});

export const disableHighlight = writable(true);

export type MenuDef = {
  name: string;
  icon: string;
  iconType: "html" | "img" | "none";
  callback: any;
  id: string;
};

export type ChatPanelDef = {
  id: string;
  pluginName: string;
  html: string;
  className?: string;
};

export const additionalSettingsMenu = $state([] as MenuDef[]);
export const additionalFloatingActionButtons = $state([] as MenuDef[]);
export const additionalHamburgerMenu = $state([] as MenuDef[]);
export const additionalChatMenu = $state([] as MenuDef[]);
export const chatPanelStore = $state([] as ChatPanelDef[]);
export const bodyIntercepterStore = $state(
  [] as {
    id: string;
    callback: (body: any, type: string) => Promise<any>;
  }[],
);
export const easyPanelStore = $state({
  open: false,
});
export const popupStore = $state({
  children: null as null | import("svelte").Snippet,
  mouseX: 0,
  mouseY: 0,
  openId: 0,
});
export const popUpEditorStore = $state({
  open: false,
  value: "",
  mode: "default" as const,
  language: "markdown" as string,
});

export const loadoutModalStore = $state({
  open: false,
});

export const irisStore = $state({
  open: false,
});

export const customSideBarConfigDialogStore = $state({
  open: false,
});

export const assetManagerModalStore = $state({
  open: false,
  selectedAssetIndex: -1,
  filterType: "all" as "all" | "image" | "audio" | "video" | "font" | "other",
});

//Set might be more ideal, however since Svelte doesn't support reactive Sets, using array for now
export const hotReloading = $state<string[]>([]);

export interface MobileBotTarget {
  submenu: number;
  modelTab?: "main" | "sub" | "provider";
  title?: string;
}

export const mobileBotTargetStore = writable<MobileBotTarget | null>(null);

export function openMobileSettingsPage(
  menuIndex: number,
  fromCharId?: number,
  sidebar?: number,
  botTarget?: MobileBotTarget | null,
) {
  if (fromCharId !== undefined && fromCharId >= 0) {
    mobileSettingsReturnChar.value = {
      charId: fromCharId,
      sideBar: sidebar ?? 0,
    };
  }

  selectedCharID.set(-1);
  MobileSideBar.set(0);
  MobileGUIStack.set(2);
  mobileBotTargetStore.set(botTarget ?? null);
  SettingsMenuIndex.set(menuIndex);
}

// SQL 데이터베이스 설정 상태 (Node 서버 환경에서 사용)
// - configured: DB vendor가 설정되어 활성화됨
export const sqlConfiguredStore = writable<boolean | null>(null);

$effect.root(() => {
  selectedCharID.subscribe((index) => {
    if (index < 0) {
      clearActiveSelection();
      return;
    }
    void (async () => {
      try {
        const sql = await getSqlStorage();
        const [character] = await sql.character.list({
          offset: index,
          limit: 1,
        });
        if (!character) return;
        selectCharacter(character.chaId);
        const [settings, charFields] = await Promise.all([
          sql.setting.getMany([
            "hypaV3",
            "hypaV3Presets",
            "hypaV3PresetId",
          ]),
          sql.character.read(character.chaId, "supaMemory"),
        ]);
        if (
          !charFields.supaMemory &&
          settings.hypaV3 &&
          settings.hypaV3Presets?.[settings.hypaV3PresetId ?? 0]?.settings
            ?.alwaysToggleOn
        ) {
          const chaId = activeSelection.chaId;
          if (chaId) {
            await sql.character.update(chaId, { supaMemory: true });
          }
        }
      } catch {
        return;
      }
    })();
  });
  $effect(() => {
    const chaId = activeSelection.chaId;
    const chatId = activeSelection.chatId;
    void storageVersion.character;
    void storageVersion.chat;
    void storageVersion.preset;
    void storageVersion.setting;
    void storageVersion.module;
    void (async () => {
      try {
        const sql = await getSqlStorage();
        const [enabledModules, preset, chatFields, charFields] =
          await Promise.all([
            sql.setting.get("enabledModules"),
            (async () => {
              const active = await sql.preset.active.get();
              const targetId =
                active?.id ?? (await sql.preset.list({ offset: 0, limit: 1 }))[0]?.id ?? null;
              if (!targetId) return null;
              const fields = await sql.preset.read(targetId, "moduleIntergration");
              return { ...fields, id: targetId };
            })(),
            chatId ? sql.chat.read(chatId, "modules") : Promise.resolve(null),
            chaId
              ? sql.character.read(chaId, "modules", "hideChatIcon")
              : Promise.resolve(null),
          ]);
        const enabledModuleCount = enabledModules?.length ?? 0;
        const chatModules = chatFields?.modules ?? [];
        const charModules = charFields?.modules ?? [];
        const presetIntegration = preset?.moduleIntergration ?? "";
        const presetRefs = presetIntegration
          ? presetIntegration
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
          : [];
        const contextRefs = [...chatModules, ...charModules, ...presetRefs];
        void charFields?.hideChatIcon;
        if (enabledModuleCount > 0 || contextRefs.length > 0) {
          const { moduleUpdate } = await import("./process/modules");
          moduleUpdate();
        }
      } catch {
        return;
      }
    })();
  });
});

export const onboardingModalStore = $state({
  open: false,
  target: null as import("./process/request/requestContracts").ChatExecutionTarget | null,
});
