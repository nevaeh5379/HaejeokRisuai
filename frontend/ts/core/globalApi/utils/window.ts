import { open } from "@tauri-apps/plugin-shell";
import { isTauri } from "../../platform";

/**
 * Opens a URL in the appropriate environment.
 * 실행 환경에 맞는 방식으로 URL을 엶.
 *
 * @param url - URL to open. 열 URL.
 */
export function openURL(url: string) {
  if (isTauri) void open(url);
  else window.open(url, "_blank");
}

/**
 * Toggles fullscreen mode on the document element.
 * 문서 요소의 전체 화면 모드를 전환함.
 */
export function toggleFullscreen() {
  const fullscreenElement = document.fullscreenElement;
  if (fullscreenElement) void document.exitFullscreen();
  else {
    void document.documentElement.requestFullscreen({
      navigationUI: "hide",
    });
  }
}
