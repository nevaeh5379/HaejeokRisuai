import { getNodeServerProxyAuth } from "../storage/files/nodeStorage";
import { getNodeClientSessionId } from "../network/nodeClientSession";
import { isCapacitor, isNodeServer } from "../core/platform";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";

const SUBSCRIBED_ENDPOINT_KEY = "risuPushSubscribedEndpoint";

function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const normalized = (base64 + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(normalized);
  const output = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) output[i] = raw.charCodeAt(i);
  return output;
}

async function pushAuthHeaders(): Promise<Record<string, string>> {
  return {
    "content-type": "application/json",
    "risu-auth": await getNodeServerProxyAuth(),
    "x-risu-client-id": getNodeClientSessionId(),
  };
}

function supportsWebPush(): boolean {
  return (
    isNodeServer &&
    !isCapacitor &&
    typeof navigator !== "undefined" &&
    "serviceWorker" in navigator &&
    typeof PushManager !== "undefined" &&
    typeof Notification !== "undefined"
  );
}

async function currentSubscription() {
  const registration = await navigator.serviceWorker.getRegistration("/");
  return (await registration?.pushManager.getSubscription()) ?? null;
}

async function unsubscribeStale(endpoint: string): Promise<void> {
  try {
    await fetch("/api/push/subscriptions", {
      method: "DELETE",
      headers: await pushAuthHeaders(),
      body: JSON.stringify({ endpoint }),
    });
  } catch {
    // Best-effort cleanup: the server garbage-collects stale endpoints anyway.
  }
}

/**
 * Ensures a Web Push subscription exists, fetching the VAPID key and
 * subscribing when necessary. Returns `null` when the key is unavailable.
 * Web Push 구독이 없으면 VAPID 키를 가져와 구독함. 키를 사용할 수 없으면 `null`을 반환함.
 */
async function ensurePushSubscription(
  registration: ServiceWorkerRegistration,
): Promise<PushSubscription | null> {
  const existing = await currentSubscription();
  if (existing) return existing;
  const keyResponse = await fetch("/api/push/vapid-public-key", {
    headers: await pushAuthHeaders(),
  });
  if (!keyResponse.ok) return null;
  const keyData: unknown = await keyResponse.json();
  if (typeof keyData !== "object" || keyData === null) return null;
  const publicKey = objectProperty(keyData, "publicKey");
  if (typeof publicKey !== "string" || !publicKey) return null;
  return registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(publicKey),
  });
}

/**
 * Registers a Web Push subscription for chat-response notifications. The
 * permission prompt must run inside a user gesture, so this is called from
 * the send path. Safe to call repeatedly: an existing valid subscription is
 * re-uploaded (keys can rotate) instead of re-prompting.
 * 채팅 응답 알림을 위한 Web Push 구독을 등록함. 권한 프롬프트는 사용자 제스처
 * 안에서 실행되어야 하므로 전송 경로에서 호출됨. 기존 유효 구독은 재프롬프트
 * 대신 재업로드함.
 */
export async function subscribeChatResponsePush(): Promise<boolean> {
  if (!supportsWebPush() || Notification.permission !== "granted") return false;
  try {
    const registration = await navigator.serviceWorker.ready;
    const subscription = await ensurePushSubscription(registration);
    if (!subscription) return false;
    const json = subscription.toJSON();
    const endpoint = subscription.endpoint;
    try {
      localStorage.setItem(SUBSCRIBED_ENDPOINT_KEY, endpoint);
    } catch {
      // Local storage may be unavailable (private mode); the server record still works.
    }
    const response = await fetch("/api/push/subscriptions", {
      method: "POST",
      headers: await pushAuthHeaders(),
      body: JSON.stringify(json),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Removes the server-side subscription record and the browser subscription
 * itself. Best effort: the server also garbage-collects dead endpoints.
 * 서버 측 구독 레코드와 브라우저 구독을 제거함. 죽은 엔드포인트는 서버에서도 정리함.
 */
export async function unsubscribeChatResponsePush(): Promise<void> {
  if (!supportsWebPush()) return;
  try {
    const subscription = await currentSubscription();
    if (!subscription) return;
    await unsubscribeStale(subscription.endpoint);
    await subscription.unsubscribe();
    try {
      localStorage.removeItem(SUBSCRIBED_ENDPOINT_KEY);
    } catch {
      // Local storage may be unavailable; the server-side removal already succeeded.
    }
  } catch {
    // Best-effort unsubscribe: failures must not break the caller.
  }
}

/**
 * Re-syncs the subscription with the server after a boot. Covers server-side
 * data loss (the subscription file is on disk) and endpoint rotation.
 * 부팅 후 구독을 서버와 다시 동기화함. 서버 측 데이터 유실과 엔드포인트 회전을 처리함.
 */
export async function syncChatResponsePush(): Promise<void> {
  if (!supportsWebPush() || Notification.permission !== "granted") return;
  try {
    const subscription = await currentSubscription();
    if (!subscription) return;
    const json = subscription.toJSON();
    await fetch("/api/push/subscriptions", {
      method: "POST",
      headers: await pushAuthHeaders(),
      body: JSON.stringify(json),
    });
  } catch {
    // Best-effort re-sync; the next boot or send will retry.
  }
}
