import { getSqlStorage } from "../storage/sql/sqlStorageFactory";
import { get } from "svelte/store";
import {
  alertMd,
  alertSelect,
  alertToast,
  alertWait,
  doingAlert,
  alertRequestLogs,
} from "./alert";
import { changeToPreset as changeToPreset2 } from "../storage/presets/presetService";

import {
  alertStore,
  loadoutModalStore,
  MobileGUIStack,
  MobileSideBar,
  openPersonaList,
  openPresetList,
  OpenRealmStore,
  PlaygroundStore,
  QuickSettings,
  SafeModeStore,
  selectedCharID,
  settingsOpen,
} from "../core/stores.svelte";
import { language } from "src/lang";
import { updateTextThemeAndCSS } from "./colorscheme";
import { defaultHotkeys } from "./defaulthotkeys";
import type { Hotkey } from "@risuai/protocol/domain/hotkeys.ts";
import { RISU_SIDEBAR_DRAG_TYPE } from "./dragTypes";

export function initHotkey() {
  document.addEventListener("keydown", async (ev) => {
    if (
      !ev.ctrlKey &&
      !ev.altKey &&
      !ev.shiftKey &&
      isTypingTarget(document.activeElement)
    ) {
      return;
    }

    const sql = await getSqlStorage();
    const settings = await sql.setting.getMany([
      "hotkeys",
      "enableScrollToActiveChar",
    ]);

    const hotKeys = settings.hotkeys ?? defaultHotkeys;

    let hotkeyRan = false;
    for (const hotkey of hotKeys) {
      let hotKeyRanThisTime = true;

      if (!hotkeyMatches(hotkey, ev)) continue;

      switch (hotkey.action) {
        case "reroll": {
          clickQuery(".button-icon-reroll");
          break;
        }
        case "unreroll": {
          clickQuery(".button-icon-unreroll");
          break;
        }
        case "translate": {
          clickQuery(".button-icon-translate");
          break;
        }
        case "remove": {
          clickQuery(".button-icon-remove");
          break;
        }
        case "edit": {
          clickQuery(".button-icon-edit");
          setTimeout(() => {
            focusQuery(".message-edit-area");
          }, 100);
          break;
        }
        case "copy": {
          clickQuery(".button-icon-copy");
          break;
        }
        case "focusInput": {
          focusQuery(".text-input-area");
          break;
        }
        case "send": {
          clickQuery(".button-icon-send");
          break;
        }
        case "settings": {
          settingsOpen.set(!get(settingsOpen));
          break;
        }
        case "home": {
          selectedCharID.set(-1);
          break;
        }
        case "presets": {
          openPresetList.set(!get(openPresetList));
          break;
        }
        case "persona": {
          openPersonaList.set(!get(openPersonaList));
          break;
        }
        case "toggleCSS": {
          SafeModeStore.set(!get(SafeModeStore));
          updateTextThemeAndCSS();
          break;
        }
        case "prevChar": {
          const characterCount = await sql.character.count();
          const characters =
            characterCount > 0
              ? await sql.character.list({
                  offset: 0,
                  limit: characterCount,
                })
              : [];
          const sorted = characters
            .map((v, i) => {
              return { name: v.name, i };
            })
            .sort((a, b) => a.name.localeCompare(b.name));
          const currentIndex = sorted.findIndex(
            (v) => v.i === get(selectedCharID),
          );
          if (currentIndex === 0) return;

          if (currentIndex >= sorted.length - 1) return;

          selectedCharID.set(sorted[currentIndex - 1].i);
          PlaygroundStore.set(0);
          OpenRealmStore.set(false);
          break;
        }
        case "nextChar": {
          const characterCount = await sql.character.count();
          const characters =
            characterCount > 0
              ? await sql.character.list({
                  offset: 0,
                  limit: characterCount,
                })
              : [];
          const sorted = characters
            .map((v, i) => {
              return { name: v.name, i };
            })
            .sort((a, b) => a.name.localeCompare(b.name));
          const currentIndex = sorted.findIndex(
            (v) => v.i === get(selectedCharID),
          );
          if (currentIndex === 0) return;

          if (currentIndex >= sorted.length - 1) return;

          selectedCharID.set(sorted[currentIndex + 1].i);
          PlaygroundStore.set(0);
          OpenRealmStore.set(false);
          break;
        }
        case "quickMenu": {
          quickMenu();
          break;
        }
        case "previewRequest": {
          const process = await import("../process/index.svelte");
          if (get(process.doingChat) && get(selectedCharID) !== -1) {
            return false;
          }

          alertWait("Loading...");
          ev.preventDefault();
          ev.stopPropagation();
          await process.sendChat(-1, {
            previewPrompt: true,
          });

          let md = "";
          md += "### Prompt\n";
          md +=
            "```json\n" +
            JSON.stringify(JSON.parse(process.previewBody), null, 2).replaceAll(
              "```",
              "\\`\\`\\`",
            ) +
            "\n```\n";
          alertMd(md);
          return;
        }
        case "toggleLog": {
          alertRequestLogs();
          break;
        }
        case "quickSettings": {
          QuickSettings.open = !QuickSettings.open;
          QuickSettings.index = 0;
          break;
        }
        case "scrollToActiveChar": {
          if (settings.enableScrollToActiveChar !== false) {
            window.dispatchEvent(new CustomEvent("scrollToActiveCharacter"));
          }

          break;
        }
        case "loadout": {
          loadoutModalStore.open = !loadoutModalStore.open;
          break;
        }
        default: {
          hotKeyRanThisTime = false;
        }
      }

      if (hotKeyRanThisTime) {
        hotkeyRan = true;
        break;
      }
    }

    if (hotkeyRan) {
      ev.preventDefault();
      ev.stopPropagation();
      return;
    }

    if (ev.ctrlKey) {
      switch (ev.key) {
        case "1": {
          changeToPreset(0);
          ev.preventDefault();
          ev.stopPropagation();
          break;
        }
        case "2": {
          changeToPreset(1);
          ev.preventDefault();
          ev.stopPropagation();
          break;
        }
        case "3": {
          changeToPreset(2);
          ev.preventDefault();
          ev.stopPropagation();
          break;
        }
        case "4": {
          changeToPreset(3);
          ev.preventDefault();
          ev.stopPropagation();
          break;
        }
        case "5": {
          changeToPreset(4);
          ev.preventDefault();
          ev.stopPropagation();
          break;
        }
        case "6": {
          changeToPreset(5);
          ev.preventDefault();
          ev.stopPropagation();
          break;
        }
        case "7": {
          changeToPreset(6);
          ev.preventDefault();
          ev.stopPropagation();
          break;
        }
        case "8": {
          changeToPreset(7);
          ev.preventDefault();
          ev.stopPropagation();
          break;
        }
        case "9": {
          changeToPreset(8);
          ev.preventDefault();
          ev.stopPropagation();
          break;
        }
      }
    }

    if (ev.key === "Escape") {
      if (doingAlert()) alertToast("Alert Closed");

      if (get(settingsOpen)) settingsOpen.set(false);

      ev.preventDefault();
    }
    if (ev.key === "Enter") {
      const alertType = get(alertStore).type;
      if (
        alertType === "ask" ||
        alertType === "normal" ||
        alertType === "error"
      ) {
        alertStore.set({
          type: "none",
          msg: "yes",
        });
      }
    }
  });

  let touchs = 0;
  let touchStartTime = 0;
  //check for triple touch
  document.addEventListener("touchstart", (ev) => {
    touchs++;
    if (touchs > 2) {
      if (Date.now() - touchStartTime > 300) return;

      touchs = 0;
      if (doingAlert()) return;

      quickMenu();
    }
    if (touchs === 1) touchStartTime = Date.now();
  });
  document.addEventListener("touchend", (ev) => {
    touchs = 0;
  });

  let lastScrollTime = 0;
  const SCROLL_COOLDOWN = 500;

  document.addEventListener(
    "dragover",
    async (ev) => {
      if (ev.ctrlKey && !ev.shiftKey && !ev.altKey) {
        const types = ev.dataTransfer?.types || [];
        const isCharacterDrag = types.includes(RISU_SIDEBAR_DRAG_TYPE);

        if (isCharacterDrag) {
          const sql = await getSqlStorage();
          const enableScroll = await sql.setting.get(
            "enableScrollToActiveChar",
          );
          if (enableScroll !== false) {
            const now = Date.now();
            if (now - lastScrollTime > SCROLL_COOLDOWN) {
              lastScrollTime = now;
              window.dispatchEvent(new CustomEvent("scrollToActiveCharacter"));
            }
          }
        }
      }
    },
    true,
  );
}

async function quickMenu() {
  const selStr = await alertSelect([
    language.presets,
    language.persona,
    language.hotkeyDesc.loadout,
    language.cancel,
  ]);
  const sel = parseInt(selStr);
  if (sel === 0) openPresetList.set(!get(openPresetList));

  if (sel === 1) openPersonaList.set(!get(openPersonaList));

  if (sel === 2) loadoutModalStore.open = !loadoutModalStore.open;
}

export function hotkeyMatches(hotkey: Hotkey, ev: KeyboardEvent): boolean {
  if (!hotkey) return false;

  hotkey.ctrl = hotkey.ctrl ?? false;
  hotkey.alt = hotkey.alt ?? false;
  hotkey.shift = hotkey.shift ?? false;

  if (hotkey.ctrl !== ev.ctrlKey) return false;
  if (hotkey.alt !== ev.altKey) return false;
  if (hotkey.shift !== ev.shiftKey) return false;
  if (hotkey.key.toLowerCase() !== ev.key.toLowerCase()) return false;
  if (!hotkey.ctrl && !hotkey.alt && !hotkey.shift) {
    return !isTypingTarget(document.activeElement);
  }

  return true;
}

/**
 * Whether `el` accepts text input.
 */
function isTypingTarget(el: Element | null): boolean {
  if (!el) return false;

  if (["INPUT", "TEXTAREA"].includes(el.tagName)) return true;

  if (el instanceof HTMLElement && el.isContentEditable) return true;

  return "editContext" in el && el.editContext != null;
}

function clickQuery(query: string) {
  const ele = document.querySelector(query) as HTMLElement;
  console.log(ele);
  if (ele) ele.click();
}

function focusQuery(query: string) {
  const ele = document.querySelector(query) as HTMLElement;
  if (ele) ele.focus();
}

let mobileGestureInitialized = false;

export function initMobileGesture() {
  if (mobileGestureInitialized) return;
  mobileGestureInitialized = true;

  const pressingPointers = new Map<
    number,
    { x: number; y: number; time: number }
  >();

  document.addEventListener(
    "touchstart",
    (ev) => {
      for (const touch of ev.changedTouches) {
        const ele = touch.target as HTMLElement | null;
        if (
          ele?.closest(
            "button, input, select, textarea, [role='slider'], [role='tab'], .no-gesture, pre, code, [data-no-swipe]",
          )
        ) {
          continue;
        }

        pressingPointers.set(touch.identifier, {
          x: touch.clientX,
          y: touch.clientY,
          time: Date.now(),
        });
      }
    },
    {
      passive: true,
    },
  );
  document.addEventListener(
    "touchend",
    (ev) => {
      for (const touch of ev.changedTouches) {
        const d = pressingPointers.get(touch.identifier);
        pressingPointers.delete(touch.identifier);
        if (!d) continue;

        const moveX = touch.clientX - d.x;
        const moveY = touch.clientY - d.y;
        const duration = Date.now() - d.time;

        // Ignore long presses or slow drags
        if (duration > 600) continue;

        // Must be a predominantly horizontal swipe
        const isHorizontalSwipe =
          Math.abs(moveX) >= 65 && Math.abs(moveY) < Math.abs(moveX) * 0.55;

        if (!isHorizontalSwipe) continue;

        const currentCharId = get(selectedCharID);
        const currentSideBar = get(MobileSideBar);

        if (currentCharId === -1)
        // Home tabs navigation (0: Realm, 1: Characters, 2: Settings)
        {
          if (moveX > 0) MobileGUIStack.update((v) => Math.max(0, v - 1));
          else MobileGUIStack.update((v) => Math.min(2, v + 1));
        } else if (currentSideBar > 0)
        // Inside sidebar sub-panels navigation
        {
          if (moveX > 0) MobileSideBar.update((v) => Math.max(0, v - 1));
          else MobileSideBar.update((v) => Math.min(3, v + 1));
        } else {
          // Inside chat screen: edge swipe gestures
          const screenWidth = window.innerWidth;
          if (d.x < 45 && moveX > 60)
          // Left edge swipe to go back to character list
          {
            selectedCharID.set(-1);
          } else if (d.x > screenWidth - 45 && moveX < -60)
          // Right edge swipe to open sidebar panel
          {
            MobileSideBar.set(1);
          }
        }
      }
    },
    {
      passive: true,
    },
  );
  document.addEventListener(
    "touchcancel",
    (ev) => {
      for (const touch of ev.changedTouches) {
        pressingPointers.delete(touch.identifier);
      }
    },
    { passive: true },
  );
}

async function changeToPreset(num: number) {
  if (!doingAlert()) {
    const sql = await getSqlStorage();
    const total = await sql.preset.count();
    const summaries =
      total > 0
        ? await sql.preset.list({ offset: 0, limit: total }, "name")
        : [];
    const summary = summaries[num];
    if (summary) {
      alertToast(`Changed to Preset: ${summary.name ?? ""}`);
      void changeToPreset2(num);
    }
  }
}
