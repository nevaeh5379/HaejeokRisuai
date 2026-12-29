import sendSound from "../../etc/send.mp3";
import {
  completeNativeChatRequest,
  requestNativeChatNotificationPermission,
  showNativeChatNotification,
  usesNativeChatLifecycle,
} from "../android/androidChatLifecycle";
import { subscribeChatResponsePush } from "../network/pushSubscriptions";
import {
  chatTabsStore,
  findChatTarget,
  openChatTargetInTab,
} from "./chatTabs.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import { refreshAndroidNativeSurfaces } from "../android/androidNativeSurfaces";

export interface ChatResponseNotificationOptions {
  chatId?: string;
  characterId?: string;
  characterName?: string;
  chatName?: string;
  result?: string;
  dedupeKey?: string;
  completeNativeLifecycle?: boolean;
}

const notifiedKeys = new Set<string>();
const MAX_DEDUPE_KEYS = 256;

function rememberNotification(key?: string): boolean {
  if (!key) return true;
  if (notifiedKeys.has(key)) return false;
  notifiedKeys.add(key);
  if (notifiedKeys.size > MAX_DEDUPE_KEYS) {
    const first = notifiedKeys.values().next();
    if (!first.done) notifiedKeys.delete(first.value);
  }

  return true;
}

function compactText(value: string, maxLength: number): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, Math.max(0, maxLength - 1))}…`;
}

function latestResponseFromMessages(
  messages: readonly { role?: string; data?: unknown }[] | undefined,
): string {
  for (let index = (messages?.length ?? 0) - 1; index >= 0; index--) {
    const message = messages?.[index];
    if (message?.role === "char") {
      return typeof message.data === "string" ? message.data : "";
    }
  }
  return "";
}

async function findLatestResponse(chatId?: string): Promise<string> {
  if (!chatId) return "";
  try {
    const sql = await getSqlStorage();
    const ids = await sql.message.list(chatId);
    if (ids.length === 0) return "";
    const messages = await sql.message.readMany(ids, ["role", "data"]);
    return latestResponseFromMessages(messages);
  } catch {
    return "";
  }
}

let permissionRequestedThisSession = false;

/** @internal Test-only: resets the per-session permission prompt latch. */
export function resetChatNotificationPermissionForTests(): void {
  permissionRequestedThisSession = false;
}

/**
 * Browsers only show the notification permission prompt while handling a
 * user gesture. Response-time requests happen after the page is already
 * backgrounded, so the prompt is silently dropped. Ask at send time instead,
 * when the user is still interacting with the app.
 */
export async function ensureChatNotificationPermission(): Promise<void> {
  if (permissionRequestedThisSession) return;
  const sql = await getSqlStorage();
  if (!(await sql.setting.get("notification"))) {
    return;
  }
  permissionRequestedThisSession = true;
  if (usesNativeChatLifecycle()) {
    await requestNativeChatNotificationPermission();
    return;
  }
  if (typeof Notification === "undefined") return;
  if (Notification.permission !== "default") {
    // Already granted: make sure the server can reach us while backgrounded.
    await subscribeChatResponsePush();
    return;
  }
  try {
    const permission = await Notification.requestPermission();
    if (permission === "granted") await subscribeChatResponsePush();
  } catch {
    // Permission prompt failures are non-fatal; the next send retries.
  }
}

/**
 * Extracts the generation id carried by a dedupe key (`model-job:` or
 * `local:` prefixes), or `null` when the key carries none.
 * 중복 제거 키(`model-job:` 또는 `local:` 접두사)가 담은 생성 ID를 추출하고,
 * 키에 ID가 없으면 `null`을 반환함.
 *
 * @param dedupeKey - Dedupe key of the notification. 알림의 중복 제거 키.
 * @returns Generation id or `null`. 생성 ID 또는 `null`.
 */
function resolveGenerationId(dedupeKey?: string): string | null {
  if (dedupeKey?.startsWith("model-job:")) {
    return dedupeKey.slice("model-job:".length);
  }
  if (dedupeKey?.startsWith("local:")) {
    return dedupeKey.slice("local:".length);
  }
  return null;
}

/**
 * Plays the configured message sound, swallowing playback failures.
 * 설정된 메시지 소리를 재생하고 재생 실패는 무시함.
 */
function playMessageSound(): void {
  try {
    const audio = new Audio(sendSound);
    audio.play().catch(() => {});
  } catch {
    // Audio construction can fail on restricted browsers; stay silent.
  }
}

interface ResponseSurfaces {
  title: string;
  body: string;
  characterId?: string;
  chatId?: string;
  completeNativeLifecycle?: boolean;
}

/**
 * Delivers the finished response through the native lifecycle when active,
 * otherwise through a web notification.
 * 활성인 경우 네이티브 라이프사이클을 통해 응답을 전달하고, 그렇지 않으면
 * 웹 알림으로 전달함.
 *
 * @param surfaces - Title, body and routing ids. 제목, 본문 및 라우팅 ID.
 */
async function surfaceChatResponse(surfaces: ResponseSurfaces): Promise<void> {
  const { title, body, characterId, chatId } = surfaces;
  if (usesNativeChatLifecycle()) {
    if (surfaces.completeNativeLifecycle) {
      await completeNativeChatRequest({
        title,
        body,
        notify: true,
        characterId,
        chatId,
      });
    } else {
      await showNativeChatNotification({ title, body, characterId, chatId });
    }

    void refreshAndroidNativeSurfaces();
    return;
  }
  if (typeof Notification === "undefined") return;
  if (Notification.permission !== "granted") return;

  try {
    const notification = new Notification(title, { body });
    notification.onclick = () => {
      window.focus();
      notification.close();
      if (characterId && chatId) void openChatTargetInTab(characterId, chatId);
    };
  } catch {
    // Some browsers refuse to construct notifications; the in-app UI still
    // shows the completion.
  }
}

interface NotificationSettings {
  notification: boolean;
  playMessage: boolean;
}

/**
 * Reads the notification/play-message settings from SQL storage.
 * SQL 저장소에서 알림/메시지 재생 설정을 읽음.
 */
async function loadNotificationSettings(): Promise<NotificationSettings> {
  const sql = await getSqlStorage();
  const values = await sql.setting.getMany(["notification", "playMessage"]);
  return {
    notification: values.notification ?? false,
    playMessage: values.playMessage ?? false,
  };
}

/**
 * Resolves the character/chat route of a notification from the explicit
 * options first and the resolved chat target second.
 * 알림의 캐릭터/채팅 경로를 명시적 옵션을 먼저, 해석된 채팅 대상을 뒤에
 * 결정함.
 */
function resolveNotificationRoute(
  options: ChatResponseNotificationOptions,
  target: { characterId?: string; chatId?: string } | null,
): { characterId?: string; chatId?: string } {
  return {
    characterId: options.characterId || target?.characterId,
    chatId: options.chatId || target?.chatId,
  };
}

/**
 * Builds the notification title and compacted body for a finished response.
 * 완료된 응답에 대한 알림 제목과 요약 본문을 작성함.
 */
async function buildNotificationContent(
  options: ChatResponseNotificationOptions,
  target: { characterName?: string; chatName?: string } | null,
  chatId?: string,
): Promise<{ title: string; body: string }> {
  const characterName =
    options.characterName || target?.characterName || "RisuAI";
  const chatName = options.chatName || target?.chatName || "Chat";
  const result = options.result || (await findLatestResponse(chatId));
  const body = compactText(result, 320) || "Response ready";
  return { title: `${characterName} · ${chatName}`, body };
}

export async function notifyChatResponse(
  options: ChatResponseNotificationOptions,
): Promise<void> {
  const target = options.chatId
    ? await findChatTarget(options.chatId)
    : null;
  const { characterId, chatId } = resolveNotificationRoute(options, target);

  if (chatId) chatTabsStore.markUnread(chatId);
  const settings = await loadNotificationSettings();
  const allowed =
    (settings.notification || settings.playMessage) &&
    rememberNotification(options.dedupeKey);
  if (!allowed) return;

  const generationId = resolveGenerationId(options.dedupeKey);

  // The service worker may have already raised the OS notification for this
  // completion while the page was backgrounded; staying silent here prevents
  // a duplicate alarm when the user returns to the tab.
  if (await swAlreadyNotifiedChatResponse(generationId)) return;

  if (settings.playMessage && typeof Audio !== "undefined") {
    playMessageSound();
  }

  if (!settings.notification) return;

  const { title, body } = await buildNotificationContent(
    options,
    target,
    chatId,
  );

  // Tell the service worker this completion was already surfaced in-page so
  // a racing server push does not double-notify.
  markChatResponseHandledInSw(generationId);

  await surfaceChatResponse({
    title,
    body,
    characterId,
    chatId,
    completeNativeLifecycle: options.completeNativeLifecycle,
  });
}

function markChatResponseHandledInSw(generationId: string | null): void {
  if (!generationId || typeof navigator === "undefined") return;
  try {
    navigator.serviceWorker.controller?.postMessage({
      type: "CHAT_RESPONSE_HANDLED",
      generationId,
    });
  } catch {
    // A missing/broken controller must never break the in-page notification.
  }
}

function swAlreadyNotifiedChatResponse(
  generationId: string | null,
): Promise<boolean> {
  if (!generationId || typeof navigator === "undefined") {
    return Promise.resolve(false);
  }
  const controller = navigator.serviceWorker.controller;
  if (!controller) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      cleanup();
      resolve(false);
    }, 500);
    const cleanup = () => {
      clearTimeout(timer);
      channel.port1.onmessage = null;
      channel.port1.close();
    };
    channel.port1.onmessage = (event) => {
      cleanup();
      const data: unknown = event.data;
      resolve(
        data !== null &&
          typeof data === "object" &&
          "shown" in data &&
          data.shown === true,
      );
    };
    try {
      controller.postMessage(
        { type: "QUERY_CHAT_RESPONSE_SHOWN", generationId },
        [channel.port2],
      );
    } catch {
      cleanup();
      resolve(false);
    }
  });
}
