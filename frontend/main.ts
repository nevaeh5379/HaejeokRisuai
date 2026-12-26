import "./ts/util/polyfill";
import { mount } from "svelte";
import { Buffer } from "node:buffer";
import {
  isTauri,
  isTauriMacOS,
  isTauriWindows,
  waitForTauriRuntimeReady,
} from "./ts/core/platform";
import {
  parseTauriSidebarMenuLaunch,
  readTauriSidebarMenuPopupPayload,
} from "./ts/desktop/tauriSidebarMenu";
import {
  applyWindowsTransparencyToDocument,
  initializeWindowsTransparency,
} from "./ts/desktop/windowsTransparency";
import { initializeLinuxWindowIntegration } from "./ts/desktop/linuxWindowIntegration";
import {
  androidDiagnosticCheckpoint,
  initializeAndroidDiagnostics,
} from "./ts/android/androidCrashDiagnostics";

initializeAndroidDiagnostics();

if (typeof window !== "undefined") {
  window.Buffer = Buffer;
  if (isTauriMacOS) {
    document.documentElement.classList.add("tauri-macos-vibrancy");
  }

  if (isTauriWindows) applyWindowsTransparencyToDocument();
}

window.addEventListener("vite:preloadError", (event) => {
  console.error("Chunk load error detected:", event);
  alert(
    "The server has been updated or the network connection has been lost. Please refresh the page.",
  );
});

async function start() {
  await androidDiagnosticCheckpoint("js:entry");
  if (isTauri && !(await waitForTauriRuntimeReady())) {
    throw new Error("Tauri runtime initialization timed out");
  }

  await Promise.all([
    initializeWindowsTransparency(),
    initializeLinuxWindowIntegration(),
  ]);

  const sidebarMenuLaunch = isTauriMacOS
    ? parseTauriSidebarMenuLaunch(location.search)
    : null;
  if (sidebarMenuLaunch) {
    document.documentElement.classList.add("tauri-sidebar-menu-popup");
    document.getElementById("preloading")?.remove();
    const payload = readTauriSidebarMenuPopupPayload(
      sidebarMenuLaunch.popupWindowLabel,
    );
    if (!payload) {
      const { getCurrentWebviewWindow } =
        await import("@tauri-apps/api/webviewWindow");
      await getCurrentWebviewWindow().close();
      return null;
    }
    const { default: SidebarMenuPopup } =
      await import("./lib/SideBars/SidebarMenuPopup.svelte");
    const target = document.getElementById("app");
    if (!target) throw new Error("Missing #app mount target");
    return mount(SidebarMenuPopup, {
      target,
      props: { launch: sidebarMenuLaunch, payload },
    });
  }

  const [{ default: App }, { ensureInitialLocale }] = await Promise.all([
    import("./App.svelte"),
    import("./lang"),
  ]);
  await ensureInitialLocale();
  await androidDiagnosticCheckpoint("js:mount");
  const target = document.getElementById("app");
  if (!target) throw new Error("Missing #app mount target");
  const app = mount(App, {
    target,
  });
  void Promise.all([import("./ts/bootstrap"), import("./ts/gui/hotkey")]).then(
    ([{ loadData }, { initHotkey }]) => {
      initHotkey();
      return loadData();
    },
  );
  document.getElementById("preloading")?.remove();
  return app;
}

const app = start();
export default app;
