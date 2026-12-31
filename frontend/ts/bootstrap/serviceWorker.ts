import { setUsingSw } from "../core/globalApi.svelte";
import { isCapacitor, isTauri } from "../core/platform";
import { LoadingStatusState } from "../core/stores.svelte";
import { waitForCompatibleServiceWorkerController } from "./serviceWorkerProtocol";
import {
  parseServiceWorkerOpenChat,
  type OpenChatMessage,
} from "../boundaries/ui";

let swMessageHandlerInstalled = false;

async function unregisterTauriServiceWorker(): Promise<void> {
  try {
    const registration = await navigator.serviceWorker.getRegistration("/");
    await registration?.unregister();
  } catch {
    // Tauri does not use the web service worker. Cleanup failure must never
    // block native startup or trigger the web reload recovery path.
  }
}

/**
 * Opens the chat referenced by an `OPEN_CHAT` message, preferring the
 * character id carried by the payload when present.
 * `OPEN_CHAT` 메시지가 참조하는 채팅을 열고, 페이로드에 캐릭터 ID가 있으면
 * 이를 우선함.
 */
async function openChatFromMessage(message: OpenChatMessage): Promise<void> {
  const { findChatTarget, openChatTargetInTab } =
    await import("../chat/chatTabs.svelte");
  const target =
    message.characterId === undefined
      ? await findChatTarget(message.chatId)
      : { characterId: message.characterId, chatId: message.chatId };
  if (target) {
    await openChatTargetInTab(target.characterId, target.chatId);
  }
}

function installServiceWorkerMessageHandler(): void {
  if (swMessageHandlerInstalled) return;
  navigator.serviceWorker.addEventListener("message", (event: MessageEvent) => {
    const message = parseServiceWorkerOpenChat(event);
    if (!message) return;
    void openChatFromMessage(message).catch(() => {});
  });
  swMessageHandlerInstalled = true;
}

/**
 * Registers the service worker and initializes it.
 * 서비스 워커를 등록하고 초기화함.
 */
async function registerSw(): Promise<boolean> {
  const reg = await navigator.serviceWorker.register("/sw.js", {
    scope: "/",
  });
  try {
    await reg.update();
  } catch {
    // A failing update check must not block the compatible-worker wait.
  }
  if (!(await waitForCompatibleServiceWorkerController())) {
    location.reload();
    return false;
  }
  return true;
}

/**
 * Starts tracking the service worker (web only) and reports its
 * availability through `setUsingSw`. Resolves once registration settled;
 * never rejects.
 * 서비스 워커 추적(웹 전용)을 시작하고 `setUsingSw`를 통해 가용성을 보고함.
 * 등록이 마무리되면 해결되며, 거부되지 않음.
 */
export function startServiceWorker(): Promise<void> {
  LoadingStatusState.text = "Checking Service Worker...";

  if (isTauri) {
    setUsingSw(false);
    return unregisterTauriServiceWorker();
  }

  if (!isCapacitor) {
    installServiceWorkerMessageHandler();
    return registerSw()
      .then((available) => setUsingSw(available))
      .catch(() => setUsingSw(false));
  }
  return Promise.resolve(setUsingSw(false));
}