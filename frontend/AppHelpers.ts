import { get } from "svelte/store";
import {
  alertStore,
  assetManagerModalStore,
  bookmarkListOpen,
  CustomGUISettingMenuStore,
  customSideBarConfigDialogStore,
  easyPanelStore,
  irisStore,
  loadoutModalStore,
  messageSearchOpen,
  MobileGUI,
  MobileGUIStack,
  MobileSideBar,
  openPersonaList,
  openPresetList,
  popupStore,
  popUpEditorStore,
  selectedCharID,
  settingsOpen,
  SettingsMenuIndex,
  ShowRealmFrameStore,
} from "./ts/core/stores.svelte";
import { mobileSettingsReturnChar } from "./ts/character/stores.svelte";
import { nativeAppControl } from "./ts/android/nativeAppControl";
import { getSqlStorage } from "./ts/storage/sql/sqlStorageFactory";
import {
  RISU_APP_INTERNAL_DRAG_TYPE,
  RISU_CHAT_TAB_DRAG_TYPE,
  RISU_SIDEBAR_DRAG_TYPE,
} from "./ts/gui/dragTypes";

declare global {
  interface Window {
    /** Optional runtime flag injected when legal notices are configured. */
    /** 법적 고지가 구성된 경우 주입되는 선택적 런타임 플래그입니다. */
    __RISU_LEGAL_CONFIGURED__?: boolean;
  }
}

/** Callbacks needed to dismiss the grid during an Android back press. */
/** Android 뒤로 가기 중 그리드를 닫는 데 필요한 콜백입니다. */
export interface AndroidBackHandlerOptions {
  isGridOpen: () => boolean;
  closeGrid: () => void;
}

interface ExitConfirmationState {
  pending: boolean;
}

/**
 * Schedules low-priority work with requestIdleCallback when available.
 * requestIdleCallback을 사용할 수 있으면 저우선순위 작업을 예약합니다.
 */
export function scheduleIdleTask(callback: () => void): void {
  const requestIdle: typeof window.requestIdleCallback | undefined =
    window.requestIdleCallback;
  if (typeof requestIdle === "function") {
    requestIdle(
      () => {
        callback();
      },
      { timeout: 4000 },
    );
  } else {
    setTimeout(callback, 500);
  }
}

/**
 * Reports whether the runtime legal configuration flag is enabled.
 * 런타임 법적 고지 구성 플래그가 활성화되어 있는지 보고합니다.
 */
export function isLegalConfigured(): boolean {
  return window.__RISU_LEGAL_CONFIGURED__ === true;
}

/**
 * Computes the drop effect for internal and external dragged content.
 * 내부 및 외부 드래그 콘텐츠에 대한 드롭 효과를 계산합니다.
 */
export function getMainDropEffect(e: DragEvent): DataTransfer["dropEffect"] {
  const types = Array.from(e.dataTransfer?.types ?? []);
  if (types.includes(RISU_CHAT_TAB_DRAG_TYPE)) {
    return "move";
  }
  if (types.includes(RISU_SIDEBAR_DRAG_TYPE)) {
    return "none";
  }
  if (types.includes(RISU_APP_INTERNAL_DRAG_TYPE)) {
    return "none";
  }
  return types.includes("Files") ? "copy" : "none";
}

/**
 * Marks an outgoing drag as originating inside the RisuAI app.
 * 나가는 드래그가 RisuAI 앱 내부에서 시작되었음을 표시합니다.
 */
export function markAppInternalDrag(e: DragEvent): void {
  e.dataTransfer?.setData(RISU_APP_INTERNAL_DRAG_TYPE, "true");
}

/**
 * Imports a dropped `.risup` preset file.
 * 드롭된 `.risup` 프리셋 파일을 가져옵니다.
 */
async function importRisupFile(file: File): Promise<void> {
  const [m, { alertNormal }] = await Promise.all([
    import("./paraglide/messages"),
    import("./ts/gui/alert"),
  ]);
  const data = new Uint8Array(await file.arrayBuffer());
  const { importPreset } =
    await import("./ts/storage/presets/presetService");
  await importPreset({ name: file.name, data });
  alertNormal(m.successImport());
}

/**
 * Imports a dropped `.risum` module file into SQL storage.
 * 드롭된 `.risum` 모듈 파일을 SQL 저장소로 가져옵니다.
 */
async function importRisumFile(file: File): Promise<void> {
  const [m, { alertError, alertNormal }] = await Promise.all([
    import("./paraglide/messages"),
    import("./ts/gui/alert"),
  ]);
  const data = new Uint8Array(await file.arrayBuffer());
  const { readModule } = await import("./ts/process/modules/modules");
  const module = await readModule(Buffer.from(data));
  if (!module) {
    await alertError(m.errors_noData());
    return;
  }
  const sql = await getSqlStorage();
  const created = await sql.module.create(module.name || "Untitled Module");
  const { id: moduleId, ...patch } = module;
  void moduleId;
  await created.update(patch);
  const currentOrder = (await sql.setting.get("moduleOrder")) ?? [];
  if (!currentOrder.includes(created.id)) {
    await sql.setting.set("moduleOrder", [...currentOrder, created.id]);
  }
  alertNormal(m.successImport());
}

/**
 * Imports a dropped character card file and refreshes character order.
 * 드롭된 캐릭터 카드 파일을 가져오고 캐릭터 순서를 갱신합니다.
 */
async function importDroppedCharacter(file: File): Promise<void> {
  const { importCharacterProcess } =
    await import("./ts/character/cards/import");
  await importCharacterProcess({
    name: file.name,
    data: file,
  });
  const { checkCharOrder } = await import("./ts/character/order");
  await checkCharOrder();
}

/**
 * Handles a file or internal drag dropped onto the main application view.
 * 메인 애플리케이션 뷰에 드롭된 파일 또는 내부 드래그를 처리합니다.
 */
export async function handleMainDrop(e: DragEvent): Promise<void> {
  const dataTransfer = e.dataTransfer;
  if (!dataTransfer) return;
  const types = Array.from(dataTransfer.types);
  if (
    types.includes(RISU_APP_INTERNAL_DRAG_TYPE) ||
    types.includes(RISU_SIDEBAR_DRAG_TYPE)
  ) {
    e.preventDefault();
    return;
  }
  const file = dataTransfer.files.item(0);
  if (!file) {
    e.preventDefault();
    return;
  }
  e.preventDefault();
  const name = file.name.toLowerCase();
  if (name.endsWith(".risup")) {
    await importRisupFile(file);
    return;
  }
  if (name.endsWith(".risum")) {
    await importRisumFile(file);
    return;
  }
  await importDroppedCharacter(file);
}

/**
 * Dismisses the highest-priority modal dialog if one is open.
 * 열려 있는 최우선 모달 대화상자를 닫습니다.
 */
function dismissModalState(): boolean {
  if (get(alertStore).type !== "none") {
    alertStore.set({ type: "none", msg: "" });
    return true;
  }
  if (assetManagerModalStore.open) {
    assetManagerModalStore.open = false;
    return true;
  }
  if (customSideBarConfigDialogStore.open) {
    customSideBarConfigDialogStore.open = false;
    return true;
  }
  if (irisStore.open) {
    irisStore.open = false;
    return true;
  }
  if (loadoutModalStore.open) {
    loadoutModalStore.open = false;
    return true;
  }
  if (popUpEditorStore.open) {
    popUpEditorStore.open = false;
    return true;
  }
  if (easyPanelStore.open) {
    easyPanelStore.open = false;
    return true;
  }
  return false;
}

/**
 * Dismisses secondary overlay panels and lists if any are open.
 * 열려 있는 보조 오버레이 패널과 목록을 닫습니다.
 */
function dismissPanelState(): boolean {
  if (popupStore.children) {
    popupStore.children = null;
    return true;
  }
  if (get(messageSearchOpen)) {
    messageSearchOpen.set(false);
    return true;
  }
  if (get(bookmarkListOpen)) {
    bookmarkListOpen.set(false);
    return true;
  }
  if (get(openPersonaList)) {
    openPersonaList.set(false);
    return true;
  }
  if (get(openPresetList)) {
    openPresetList.set(false);
    return true;
  }
  if (get(ShowRealmFrameStore)) {
    ShowRealmFrameStore.set("");
    return true;
  }
  return false;
}

/**
 * Dismisses navigation layers such as the grid, settings, and sidebar.
 * 그리드, 설정, 사이드바 같은 탐색 레이어를 닫습니다.
 */
function dismissNavigationState(options: AndroidBackHandlerOptions): boolean {
  if (options.isGridOpen()) {
    options.closeGrid();
    return true;
  }
  if (get(settingsOpen)) {
    if (get(SettingsMenuIndex) > -1) SettingsMenuIndex.set(-1);
    else settingsOpen.set(false);
    return true;
  }
  if (get(CustomGUISettingMenuStore)) {
    CustomGUISettingMenuStore.set(false);
    return true;
  }
  if (get(MobileSideBar) > 0) {
    MobileSideBar.set(0);
    return true;
  }
  return false;
}

/**
 * Restores the mobile settings return target or closes the selected character.
 * 모바일 설정 복귀 대상을 복원하거나 선택된 캐릭터를 닫습니다.
 */
function dismissMobileContentState(): boolean {
  const mobileSettings = mobileSettingsReturnChar.value;
  if (
    get(MobileGUI) &&
    get(MobileGUIStack) === 2 &&
    mobileSettings !== null
  ) {
    mobileSettingsReturnChar.value = null;
    SettingsMenuIndex.set(-1);
    selectedCharID.set(mobileSettings.charId);
    MobileSideBar.set(mobileSettings.sideBar ?? 0);
    return true;
  }
  if (get(selectedCharID) >= 0) {
    selectedCharID.set(-1);
    return true;
  }
  return false;
}

/**
 * Steps back inside the active mobile GUI navigation stack.
 * 활성 모바일 GUI 탐색 스택 안에서 뒤로 이동합니다.
 */
function dismissOpenMobileGui(): boolean {
  if (get(MobileGUIStack) === 2 && get(SettingsMenuIndex) > -1) {
    SettingsMenuIndex.set(-1);
    return true;
  }
  if (get(MobileGUIStack) !== 1) {
    MobileGUIStack.set(1);
    return true;
  }
  return false;
}

/**
 * Closes mobile navigation layers while the mobile GUI is inactive.
 * 모바일 GUI가 비활성 상태일 때 모바일 탐색 레이어를 닫습니다.
 */
function dismissClosedMobileGui(): boolean {
  if (get(MobileGUIStack) === 2 && get(SettingsMenuIndex) > -1) {
    SettingsMenuIndex.set(-1);
    return true;
  }
  if (get(MobileGUIStack) !== 0) {
    MobileGUIStack.set(0);
    return true;
  }
  return false;
}

/**
 * Applies Android back navigation rules to the mobile GUI stack.
 * Android 뒤로 가기 규칙을 모바일 GUI 스택에 적용합니다.
 */
function dismissMobileGuiState(): boolean {
  if (get(MobileGUI)) return dismissOpenMobileGui();
  return dismissClosedMobileGui();
}

/**
 * Confirms and exits the app, preventing overlapping confirmation dialogs.
 * 중복 확인 대화상자를 방지하면서 앱 종료를 확인하고 실행합니다.
 */
async function requestExitConfirmation(
  state: ExitConfirmationState,
): Promise<void> {
  if (state.pending) return;
  state.pending = true;
  try {
    const [{ alertConfirm }, m] = await Promise.all([
      import("./ts/gui/alert"),
      import("./paraglide/messages"),
    ]);
    if (await alertConfirm(m.exitAppConfirm())) {
      await nativeAppControl.exitApp();
    }
  } finally {
    state.pending = false;
  }
}

/**
 * Runs the ordered Android back navigation sequence.
 * 순서대로 Android 뒤로 가기 탐색 시퀀스를 실행합니다.
 */
async function runAndroidBack(
  options: AndroidBackHandlerOptions,
  state: ExitConfirmationState,
): Promise<void> {
  if (dismissModalState()) return;
  if (dismissPanelState()) return;
  if (dismissNavigationState(options)) return;
  if (dismissMobileContentState()) return;
  if (dismissMobileGuiState()) return;
  await requestExitConfirmation(state);
}

/**
 * Creates a void-returning Android back listener with isolated pending state.
 * 대기 상태가 격리된 void 반환형 Android 뒤로 가기 리스너를 생성합니다.
 */
export function createAndroidBackHandler(
  options: AndroidBackHandlerOptions,
): () => void {
  const state: ExitConfirmationState = { pending: false };
  return () => {
    void runAndroidBack(options, state);
  };
}
