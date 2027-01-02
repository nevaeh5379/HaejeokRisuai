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
import * as m from "src/paraglide/messages";
import { updateTextThemeAndCSS } from "./colorscheme";
import { defaultHotkeys } from "./defaulthotkeys";
import type { Hotkey } from "@risuai/protocol/domain/hotkeys.ts";
import { RISU_SIDEBAR_DRAG_TYPE } from "./dragTypes";

/** SQL storage API surface used by hotkey actions. 핫키 액션이 사용하는 SQL 저장소 API 표면. */
type SqlStorageApi = Awaited<ReturnType<typeof getSqlStorage>>;

/** Outcome of dispatching a single hotkey action.핫키 액션 하나의 실행 결과. */
type HotkeyActionOutcome = "handled" | "unhandled" | "abort";

/** Shared inputs for hotkey action handlers. 핫키 액션 핸들러들의 공유 입력값. */
interface HotkeyContext {
  sql: SqlStorageApi;
  ev: KeyboardEvent;
  enableScrollToActiveChar: boolean | undefined;
}

/** Hotkey actions that simply click a DOM element. 단순히 DOM 요소를 클릭하는 핫키 액션들. */
const HOTKEY_CLICK_SELECTORS = new Map<string, string>([
  ["reroll", ".button-icon-reroll"],
  ["unreroll", ".button-icon-unreroll"],
  ["translate", ".button-icon-translate"],
  ["remove", ".button-icon-remove"],
  ["copy", ".button-icon-copy"],
  ["send", ".button-icon-send"],
]);

/** Ctrl+number shortcuts switching to a preset slot. 프리셋 슬롯으로 전환하는 Ctrl+숫자 단축키. */
const CTRL_NUMBER_PRESETS = new Map<string, number>([
  ["1", 0],
  ["2", 1],
  ["3", 2],
  ["4", 3],
  ["5", 4],
  ["6", 5],
  ["7", 6],
  ["8", 7],
  ["9", 8],
]);

/** Simple state-toggle hotkey actions, all reporting "handled". 모두 "handled"를 보고하는 단순 상태 토글 핫키 액션들. */
const HOTKEY_TOGGLE_HANDLERS = new Map<string, () => void>([
  ["settings", () => { settingsOpen.set(!get(settingsOpen)); }],
  ["home", () => { selectedCharID.set(-1); }],
  ["presets", () => { openPresetList.set(!get(openPresetList)); }],
  ["persona", () => { openPersonaList.set(!get(openPersonaList)); }],
  [
    "toggleCSS",
    () => {
      SafeModeStore.set(!get(SafeModeStore));
      void updateTextThemeAndCSS();
    },
  ],
  ["toggleLog", () => { void alertRequestLogs(); }],
  [
    "quickSettings",
    () => {
      QuickSettings.open = !QuickSettings.open;
      QuickSettings.index = 0;
    },
  ],
  ["loadout", () => { loadoutModalStore.open = !loadoutModalStore.open; }],
  ["quickMenu", () => { void quickMenu(); }],
]);

/** Hotkey actions with bespoke DOM side effects. 고유한 DOM 부수 효과가 있는 핫키 액션들. */
const HOTKEY_EXTRA_HANDLERS = new Map<string, () => void>([
  [
    "edit",
    () => {
      clickQuery(".button-icon-edit");
      setTimeout(() => {
        focusQuery(".message-edit-area");
      }, 100);
    },
  ],
  ["focusInput", () => { focusQuery(".text-input-area"); }],
]);

async function quickMenu() {
  const selStr = await alertSelect([
    m.presets(),
    m.persona(),
    m.hotkeyDesc_loadout(),
    m.cancel(),
  ]);
  const sel = parseInt(selStr);
  if (sel === 0) openPresetList.set(!get(openPresetList));

  if (sel === 1) openPersonaList.set(!get(openPersonaList));

  if (sel === 2) loadoutModalStore.open = !loadoutModalStore.open;
}

/**
 * Moves the selected character index by one step in alphabetical order.
 * 알파벳 순서로 선택된 캐릭터 인덱스를 한 단계 이동함.
 *
 * @param ctx - Shared hotkey context. 공유 핫키 컨텍스트.
 * @param direction - `-1` for previous, `+1` for next. 이전이면 `-1`, 다음이면 `+1`.
 * @returns Dispatch outcome for the outer handler. 외부 핸들러를 위한 실행 결과.
 */
async function moveCharacterSelection(
  ctx: HotkeyContext,
  direction: -1 | 1,
): Promise<HotkeyActionOutcome> {
  // Nothing is selected on the home screen; skip the storage queries entirely.
  // 홈 화면 등에서는 선택된 캐릭터가 없으므로 저장소 조회를 생략함.
  if (get(selectedCharID) === -1) return "abort";

  const characterCount = await ctx.sql.character.count();
  const characters =
    characterCount > 0
      ? await ctx.sql.character.list({ offset: 0, limit: characterCount })
      : [];
  const sorted = characters
    .map((v, i) => ({ name: v.name, i, trashTime: v.trashTime }))
    .filter((v) => !v.trashTime)
    .sort((a, b) => a.name.localeCompare(b.name));
  const selectedId = get(selectedCharID);
  // The user may have left the character screen while the queries were in flight.
  // 쿼리 대기 중 사용자가 캐릭터 화면을 벗어났을 수 있음.
  if (selectedId === -1) return "abort";

  const currentIndex = sorted.findIndex((v) => v.i === selectedId);
  // A non-negative selection that is absent from the list means the stored index
  // and the character list disagree, which is a bug rather than a normal state.
  // 음수가 아닌 선택 인덱스가 목록에 없는 것은 저장 인덱스와 목록이 어긋난 버그 상태임.
  if (currentIndex === -1) {
    throw new Error(
      `Selected character index ${selectedId} is missing from the character list`,
    );
  }

  const nextIndex = currentIndex + direction;
  if (nextIndex < 0 || nextIndex >= sorted.length) return "abort";

  selectedCharID.set(sorted[nextIndex].i);
  PlaygroundStore.set(0);
  OpenRealmStore.set(false);
  return "handled";
}

/**
 * Runs the preview-request hotkey: sends a dummy chat and shows its prompt.
 * 미리보기 요청 핫키를 실행: 더미 채팅을 보내고 그 프롬프트를 표시함.
 *
 * @param ctx - Shared hotkey context. 공유 핫키 컨텍스트.
 * @returns Always `"abort"` so the outer handler stops processing. 외부 핸들러 처리를 멈추기 위해 항상 `"abort"`.
 */
async function handlePreviewRequest(
  ctx: HotkeyContext,
): Promise<HotkeyActionOutcome> {
  const process = await import("../process/index.svelte");
  if (get(process.doingChat) && get(selectedCharID) !== -1) {
    return "abort";
  }

  void alertWait("Loading...");
  ctx.ev.preventDefault();
  ctx.ev.stopPropagation();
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
  void alertMd(md);
  return "abort";
}

/**
 * Handles one non-click hotkey action and reports its outcome.
 * 하나의 클릭 이외 핫키 액션을 처리하고 그 결과를 보고함.
 *
 * @param hotkey - Matched hotkey definition. 일치한 핫키 정의.
 * @param ctx - Shared hotkey context. 공유 핫키 컨텍스트.
 * @returns Dispatch outcome. 실행 결과.
 */
function dispatchHotkeyAction(
  hotkey: Hotkey,
  ctx: HotkeyContext,
): HotkeyActionOutcome | Promise<HotkeyActionOutcome> {
  const selector = HOTKEY_CLICK_SELECTORS.get(hotkey.action);
  if (selector) {
    clickQuery(selector);
    return "handled";
  }
  const toggle = HOTKEY_TOGGLE_HANDLERS.get(hotkey.action);
  if (toggle) {
    toggle();
    return "handled";
  }
  const extra = HOTKEY_EXTRA_HANDLERS.get(hotkey.action);
  if (extra) {
    extra();
    return "handled";
  }

  switch (hotkey.action) {
    case "prevChar":
      return moveCharacterSelection(ctx, -1);
    case "nextChar":
      return moveCharacterSelection(ctx, 1);
    case "previewRequest":
      return handlePreviewRequest(ctx);
    case "scrollToActiveChar":
      if (ctx.enableScrollToActiveChar !== false) {
        window.dispatchEvent(new CustomEvent("scrollToActiveCharacter"));
      }
      return "handled";
    default:
      return "unhandled";
  }
}

/**
 * Handles the Escape/Enter keys while an alert or settings panel is open.
 * 알림 또는 설정 패널이 열려 있는 동안 Escape/Enter 키를 처리함.
 *
 * @param ev - Keydown event. keydown 이벤트.
 */
function handleEscapeAndEnter(ev: KeyboardEvent): void {
  if (ev.key === "Escape") {
    if (doingAlert()) void alertToast("Alert Closed");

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
}

/**
 * Handles Ctrl+number shortcuts that switch to a preset slot.
 * 프리셋 슬롯으로 전환하는 Ctrl+숫자 단축키를 처리함.
 *
 * @param ev - Keydown event. keydown 이벤트.
 */
function handleCtrlNumberShortcut(ev: KeyboardEvent): void {
  if (!ev.ctrlKey) return;
  const presetIndex = CTRL_NUMBER_PRESETS.get(ev.key);
  if (presetIndex === undefined) return;
  void changeToPreset(presetIndex);
  ev.preventDefault();
  ev.stopPropagation();
}

/**
 * Processes a keydown event against the persisted hotkey list.
 * 저장된 핫키 목록에 대해 keydown 이벤트를 처리함.
 *
 * @param ev - Keydown event. keydown 이벤트.
 */
async function handleKeyDown(ev: KeyboardEvent): Promise<void> {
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

  for (const hotkey of hotKeys) {
    if (!hotkeyMatches(hotkey, ev)) continue;

    const outcome = await dispatchHotkeyAction(hotkey, {
      sql,
      ev,
      enableScrollToActiveChar: settings.enableScrollToActiveChar,
    });
    if (outcome === "abort") return;

    if (outcome === "handled") {
      ev.preventDefault();
      ev.stopPropagation();
      return;
    }
  }

  handleCtrlNumberShortcut(ev);
  handleEscapeAndEnter(ev);
}

export function initHotkey() {
  document.addEventListener("keydown", (ev) => {
    void handleKeyDown(ev);
  });

  let touchs = 0;
  let touchStartTime = 0;
  //check for triple touch
  document.addEventListener("touchstart", () => {
    touchs++;
    if (touchs > 2) {
      if (Date.now() - touchStartTime > 300) return;

      touchs = 0;
      if (doingAlert()) return;

      void quickMenu();
    }
    if (touchs === 1) touchStartTime = Date.now();
  });
  document.addEventListener("touchend", () => {
    touchs = 0;
  });

  let lastScrollTime = 0;
  const SCROLL_COOLDOWN = 500;
  const handleDragOver = async (ev: DragEvent) => {
    if (!ev.ctrlKey || ev.shiftKey || ev.altKey) return;
    const types = ev.dataTransfer?.types || [];
    if (!types.includes(RISU_SIDEBAR_DRAG_TYPE)) return;

    const sql = await getSqlStorage();
    const enableScroll = await sql.setting.get("enableScrollToActiveChar");
    if (enableScroll === false) return;

    const now = Date.now();
    if (now - lastScrollTime <= SCROLL_COOLDOWN) return;
    lastScrollTime = now;
    window.dispatchEvent(new CustomEvent("scrollToActiveCharacter"));
  };
  document.addEventListener(
    "dragover",
    (ev) => {
      void handleDragOver(ev);
    },
    true,
  );
}

/**
 * Checks whether the modifier keys of the hotkey match the event.
 * 핫키의 수식 키들이 이벤트와 일치하는지 확인함.
 *
 * @param hotkey - Hotkey definition. 핫키 정의.
 * @param ev - Keyboard event. 키보드 이벤트.
 * @returns Whether all modifiers match. 모든 수식 키가 일치하면 `true`.
 */
function hotkeyModifiersMatch(hotkey: Hotkey, ev: KeyboardEvent): boolean {
  return (
    hotkey.ctrl === ev.ctrlKey &&
    hotkey.alt === ev.altKey &&
    hotkey.shift === ev.shiftKey
  );
}

export function hotkeyMatches(hotkey: Hotkey, ev: KeyboardEvent): boolean {
  hotkey.ctrl = hotkey.ctrl ?? false;
  hotkey.alt = hotkey.alt ?? false;
  hotkey.shift = hotkey.shift ?? false;

  if (!hotkeyModifiersMatch(hotkey, ev)) return false;
  if (hotkey.key.toLowerCase() !== ev.key.toLowerCase()) return false;
  if (!hotkey.ctrl && !hotkey.alt && !hotkey.shift) {
    return !isTypingTarget(document.activeElement);
  }

  return true;
}

/**
 * Whether `el` accepts text input.
 * `el`이 텍스트 입력을 받는지 여부.
 */
function isTypingTarget(el: Element | null): boolean {
  if (!el) return false;

  if (["INPUT", "TEXTAREA"].includes(el.tagName)) return true;

  if (el instanceof HTMLElement && el.isContentEditable) return true;

  return "editContext" in el && el.editContext != null;
}

function clickQuery(query: string) {
  const ele = document.querySelector<HTMLElement>(query);
  console.log(ele);
  if (ele) ele.click();
}

function focusQuery(query: string) {
  const ele = document.querySelector<HTMLElement>(query);
  if (ele) ele.focus();
}

let mobileGestureInitialized = false;

/** Elements where swipe gestures must not start. 스와이프 제스처를 시작하면 안 되는 요소들. */
const GESTURE_BLOCK_SELECTOR =
  "button, input, select, textarea, [role='slider'], [role='tab'], .no-gesture, pre, code, [data-no-swipe]";

/** Tracked pointer press used for swipe detection. 스와이프 감지에 사용되는 추적 포인터 누름. */
interface PressedPointer {
  x: number;
  y: number;
  time: number;
}

/**
 * Checks whether a touch target sits inside a gesture-blocked element.
 * 터치 대상이 제스처 차단 요소 내부에 있는지 확인함.
 *
 * @param target - Raw touch target. 원본 터치 대상.
 * @returns Whether the gesture should be ignored. 제스처를 무시해야 하면 `true`.
 */
function isGestureBlockedTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element && target.closest(GESTURE_BLOCK_SELECTOR) !== null
  );
}

/**
 * Navigates between home tabs (Realm, Characters, Settings).
 * 홈 탭(Realm, Characters, Settings) 간에 이동함.
 *
 * @param moveX - Horizontal movement delta. 수평 이동 delta.
 */
function navigateHomeTabs(moveX: number): void {
  // Home tabs navigation (0: Realm, 1: Characters, 2: Settings)
  if (moveX > 0) MobileGUIStack.update((v) => Math.max(0, v - 1));
  else MobileGUIStack.update((v) => Math.min(2, v + 1));
}

/**
 * Navigates between sidebar sub-panels.
 * 사이드바 하위 패널 간에 이동함.
 *
 * @param moveX - Horizontal movement delta. 수평 이동 delta.
 */
function navigateSidebar(moveX: number): void {
  // Inside sidebar sub-panels navigation
  if (moveX > 0) MobileSideBar.update((v) => Math.max(0, v - 1));
  else MobileSideBar.update((v) => Math.min(3, v + 1));
}

/**
 * Navigates chat-screen edge swipes (back / open sidebar).
 * 채팅 화면 가장자리 스와이프(뒤로 / 사이드바 열기)를 내비게이션함.
 *
 * @param moveX - Horizontal movement delta. 수평 이동 delta.
 * @param startX - Pointer start x coordinate. 포인터 시작 x 좌표.
 */
function navigateChatEdge(moveX: number, startX: number): void {
  // Inside chat screen: edge swipe gestures
  const screenWidth = window.innerWidth;
  if (startX < 45 && moveX > 60) {
    // Left edge swipe to go back to character list
    selectedCharID.set(-1);
  } else if (startX > screenWidth - 45 && moveX < -60) {
    // Right edge swipe to open sidebar panel
    MobileSideBar.set(1);
  }
}

/**
 * Applies home-tab, sidebar, or edge-swipe navigation for a swipe.
 * 스와이프에 대한 홈 탭, 사이드바, 또는 가장자리 스와이프 내비게이션을 적용함.
 *
 * @param moveX - Horizontal movement delta. 수평 이동 delta.
 * @param startX - Pointer start x coordinate. 포인터 시작 x 좌표.
 */
function applySwipeNavigation(moveX: number, startX: number): void {
  const currentCharId = get(selectedCharID);
  const currentSideBar = get(MobileSideBar);

  if (currentCharId === -1) navigateHomeTabs(moveX);
  else if (currentSideBar > 0) navigateSidebar(moveX);
  else navigateChatEdge(moveX, startX);
}

/**
 * Validates a pointer swipe and applies navigation when it qualifies.
 * 포인터 스와이프를 검증하고 조건을 만족하면 내비게이션을 적용함.
 *
 * @param press - Tracked pointer press. 추적된 포인터 누름.
 * @param touch - Touch that ended the gesture. 제스처를 끝낸 터치.
 */
function handleSwipeGesture(press: PressedPointer, touch: Touch): void {
  const moveX = touch.clientX - press.x;
  const moveY = touch.clientY - press.y;
  const duration = Date.now() - press.time;

  // Ignore long presses or slow drags
  if (duration > 600) return;

  // Must be a predominantly horizontal swipe
  const isHorizontalSwipe =
    Math.abs(moveX) >= 65 && Math.abs(moveY) < Math.abs(moveX) * 0.55;

  if (!isHorizontalSwipe) return;

  applySwipeNavigation(moveX, press.x);
}

export function initMobileGesture() {
  if (mobileGestureInitialized) return;
  mobileGestureInitialized = true;

  const pressingPointers = new Map<number, PressedPointer>();

  document.addEventListener(
    "touchstart",
    (ev) => {
      for (const touch of ev.changedTouches) {
        if (isGestureBlockedTarget(touch.target)) continue;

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
        const press = pressingPointers.get(touch.identifier);
        pressingPointers.delete(touch.identifier);
        if (!press) continue;

        handleSwipeGesture(press, touch);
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

/**
 * Reads the preset summary at an index, tolerating out-of-range indices.
 * 범위를 벗어난 인덱스도 허용하여 지정 인덱스의 프리셋 요약을 읽음.
 *
 * @param summaries - Preset summaries list. 프리셋 요약 목록.
 * @param num - Requested index. 요청된 인덱스.
 * @returns Summary at the index, or `undefined` when out of range. 인덱스의 요약이며 범위 밖이면 `undefined`.
 */
function presetSummaryAt(
  summaries: { name: string }[],
  num: number,
): { name: string } | undefined {
  if (num < 0 || num >= summaries.length) return undefined;
  return summaries[num];
}

async function changeToPreset(num: number) {
  if (!doingAlert()) {
    const sql = await getSqlStorage();
    const total = await sql.preset.count();
    const summaries =
      total > 0
        ? await sql.preset.list({ offset: 0, limit: total }, "name")
        : [];
    const summary = presetSummaryAt(summaries, num);
    if (summary) {
      void alertToast(`Changed to Preset: ${summary.name}`);
      void changeToPreset2(num);
    }
  }
}