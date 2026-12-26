import { z } from "zod";
import { alertError, alertMd, waitAlert } from "../gui/alert";
import { startIosScrollRest } from "../gui/iosScrollRest";
import { isTauri, isCapacitor } from "../core/platform";
import * as m from "src/paraglide/messages";

const errorTargetFieldSchema = z.object({
  target: z.unknown(),
});

const standaloneNavigatorSchema = z.object({
  standalone: z.literal(true),
});

/**
 * Updates the error handling by adding custom handlers for errors and
 * unhandled promise rejections.
 * 오류와 처리되지 않은 Promise 거부 전용 커스텀 핸들러를 추가하여 오류
 * 처리를 갱신함.
 */
export function updateErrorHandling() {
  const errorHandler = (event: ErrorEvent) => {
    const error: unknown = event.error;
    console.error(error);
    if (!error) return;
    const targetParsed = errorTargetFieldSchema.safeParse(error);
    if (targetParsed.success && targetParsed.data.target instanceof Worker) {
      return;
    }
    void alertError(error);
  };
  const rejectHandler = (event: PromiseRejectionEvent) => {
    const reason: unknown = event.reason;
    console.error(reason);
    void alertError(reason);
  };
  window.addEventListener("error", errorHandler);
  window.addEventListener("unhandledrejection", rejectHandler);

  if (
    !isTauri &&
    !isCapacitor &&
    typeof navigator !== "undefined" &&
    /iP(?:hone|ad|od)/.test(navigator.userAgent) &&
    /Safari/i.test(navigator.userAgent) &&
    !/CriOS|FxiOS|EdgiOS/i.test(navigator.userAgent)
  ) {
    startIosScrollRest();
  }
}

/**
 * Shows the nightly-build disclaimer the first time on
 * nightly.risuai.xyz and never again afterwards.
 * nightly.risuai.xyz 에서 처음 방문할 때 나이트리 빌드 경고를 표시하고,
 * 이후에는 다시 표시하지 않음.
 */
export async function warnNightlyIfNeeded(): Promise<void> {
  if (
    localStorage.getItem("nightlyWarned") ||
    window.location.hostname !== "nightly.risuai.xyz"
  ) {
    return;
  }

  alertMd(m.nightlyWarning());
  await waitAlert();
  //for testing, leave empty
  localStorage.setItem("nightlyWarned", "");
}

/**
 * Asks the browser to persist storage when the app runs as an installed
 * PWA (standalone display mode).
 * 앱이 설치된 PWA(스탠드얼론 디스플레이 모드)로 실행될 때 브라우저에
 * 저장소 지속을 요청함.
 */
export async function persistStorageIfStandalone(): Promise<void> {
  try {
    const isInStandaloneMode =
      window.matchMedia("(display-mode: standalone)").matches ||
      standaloneNavigatorSchema.safeParse(window.navigator).success ||
      document.referrer.includes("android-app://");
    if (isInStandaloneMode) await navigator.storage.persist();
  } catch {
    // Storage persistence is best-effort; failures must not block startup.
  }
}