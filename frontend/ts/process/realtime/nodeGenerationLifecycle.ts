import { getActiveStorageRuntime } from "../../storage/runtime/activeStorageRuntime";
import { getNodeClientSessionId } from "../../network/nodeClientSession";
import { getNodeServerProxyAuth } from "../../storage/files/nodeStorage";

type GenerationLifecycleState = "started" | "finished" | "failed" | "aborted";

const activeLifecycles = new Map<string, string>();
const failedLifecycles = new Set<string>();
const pendingStartPublishes = new Map<string, Promise<void>>();

/**
 * Waits for an in-flight `started` lifecycle publish for the given id to settle
 * so terminal states (`finished`, `failed`, `aborted`) are always delivered after it.
 * 종료 상태(`finished`, `failed`, `aborted`)가 항상 `started` 이후에 전달되도록
 * 진행 중인 `started` 발행이 마무리될 때까지 기다림.
 *
 * @param lifecycleId - Generation lifecycle identifier. 생성 생명주기 식별자.
 */
async function waitForPendingStart(lifecycleId: string): Promise<void> {
  const pending = pendingStartPublishes.get(lifecycleId);
  if (!pending) return;
  await pending;
}

export function getActiveNodeGenerationLifecycleId(
  chatId: string,
): string | undefined {
  return activeLifecycles.get(chatId);
}

/**
 * Reads a UUID from the Web Crypto API when available.
 * Web Crypto API를 사용할 수 있으면 UUID를 읽음.
 *
 * @returns Random UUID, or undefined when unsupported. 무작위 UUID, 지원되지 않으면 undefined.
 */
function readRandomUuid(): string | undefined {
  const cryptoApi: { randomUUID?: () => string } = globalThis.crypto;
  return cryptoApi.randomUUID?.();
}

function createLifecycleId(): string {
  return (
    readRandomUuid() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
}

function getRealtimeApiClient() {
  try {
    return getActiveStorageRuntime().nodeApiClient;
  } catch {
    return null;
  }
}

/**
 * Publishes a generation lifecycle state to the realtime API.
 * 실시간 API에 생성 생명주기 상태를 전송함.
 *
 * @param chatId - Chat identifier. 채팅 식별자.
 * @param lifecycleId - Generation lifecycle identifier. 생성 생명주기 식별자.
 * @param state - Lifecycle state to publish. 전송할 생명주기 상태.
 * @param options - Optional error message and abort signal. 선택적 오류 메시지와 중단 신호.
 */
async function publishState(
  chatId: string,
  lifecycleId: string,
  state: GenerationLifecycleState,
  ...options: [error?: string, signal?: AbortSignal]
): Promise<void> {
  const [error, signal] = options;
  const apiClient = getRealtimeApiClient();
  if (!apiClient || !chatId || !lifecycleId) return;
  try {
    await apiClient.request("/api/realtime/generation-state", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "risu-auth": await getNodeServerProxyAuth(),
        "x-risu-client-id": getNodeClientSessionId(),
      },
      body: JSON.stringify({ chatId, lifecycleId, state, error }),
      cache: "no-store",
      signal,
    });
  } catch (caught) {
    console.warn("[NodeGenerationLifecycle] state publish failed", caught);
  }
}

export function beginNodeGenerationLifecycle(
  chatId: string,
  signal?: AbortSignal,
): Promise<string | null> {
  if (!chatId || !getRealtimeApiClient()) return Promise.resolve(null);
  const lifecycleId = createLifecycleId();
  activeLifecycles.set(chatId, lifecycleId);
  // Publish `started` in the background so chat preparation does not block on
  // a realtime HTTP round-trip; terminal events wait on `pendingStartPublishes`.
  // 실시간 HTTP 왕복이 채팅 준비를 막지 않도록 `started`는 백그라운드로 발행하고,
  // 종료 이벤트는 `pendingStartPublishes`를 기다려 순서를 보장함.
  const publishPromise = publishState(
    chatId,
    lifecycleId,
    "started",
    undefined,
    signal,
  ).finally(() => {
    if (pendingStartPublishes.get(lifecycleId) === publishPromise) {
      pendingStartPublishes.delete(lifecycleId);
    }
  });
  pendingStartPublishes.set(lifecycleId, publishPromise);
  return Promise.resolve(lifecycleId);
}

export function reportNodeGenerationFailure(
  chatId: string | undefined,
  error: unknown,
): void {
  if (!chatId) return;
  const lifecycleId = activeLifecycles.get(chatId);
  if (!lifecycleId || failedLifecycles.has(lifecycleId)) return;
  failedLifecycles.add(lifecycleId);
  const message = error instanceof Error ? error.message : String(error);
  void waitForPendingStart(lifecycleId).then(() =>
    publishState(chatId, lifecycleId, "failed", message),
  );
}

export async function endNodeGenerationLifecycle(
  chatId: string,
  lifecycleId: string | null,
  aborted = false,
): Promise<void> {
  if (!chatId || !lifecycleId) return;
  if (activeLifecycles.get(chatId) === lifecycleId) {
    activeLifecycles.delete(chatId);
  }

  await waitForPendingStart(lifecycleId);
  if (failedLifecycles.delete(lifecycleId)) return;
  await publishState(chatId, lifecycleId, aborted ? "aborted" : "finished");
}
