import { getActiveStorageRuntime } from "../../storage/runtime/activeStorageRuntime";
import { getNodeClientSessionId } from "../../network/nodeClientSession";
import { getNodeServerProxyAuth } from "../../storage/files/nodeStorage";

type GenerationLifecycleState = "started" | "finished" | "failed" | "aborted";

const activeLifecycles = new Map<string, string>();
const failedLifecycles = new Set<string>();

export function getActiveNodeGenerationLifecycleId(
  chatId: string,
): string | undefined {
  return activeLifecycles.get(chatId);
}

/**
 * Reads a UUID from the Web Crypto API when available.
 * Web Crypto API를 사용할 수 있으면 UUID를 읽습니다.
 *
 * @returns Random UUID, or undefined when unsupported. 무작위 UUID 또는 지원되지 않으면 undefined입니다.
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
 * 실시간 API에 생성 생명주기 상태를 전송합니다.
 *
 * @param chatId - Chat identifier. 채팅 식별자입니다.
 * @param lifecycleId - Generation lifecycle identifier. 생성 생명주기 식별자입니다.
 * @param state - Lifecycle state to publish. 전송할 생명주기 상태입니다.
 * @param options - Optional error message and abort signal. 선택적 오류 메시지와 중단 신호입니다.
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

export async function beginNodeGenerationLifecycle(
  chatId: string,
  signal?: AbortSignal,
): Promise<string | null> {
  if (!chatId || !getRealtimeApiClient()) return null;
  const lifecycleId = createLifecycleId();
  activeLifecycles.set(chatId, lifecycleId);
  await publishState(chatId, lifecycleId, "started", undefined, signal);
  return lifecycleId;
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
  void publishState(chatId, lifecycleId, "failed", message);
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

  if (failedLifecycles.delete(lifecycleId)) return;
  await publishState(chatId, lifecycleId, aborted ? "aborted" : "finished");
}
