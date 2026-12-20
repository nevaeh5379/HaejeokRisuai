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

function createLifecycleId(): string {
  return (
    globalThis.crypto?.randomUUID?.() ??
    `${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
}

function getRealtimeApiClient() {
  try {
    return getActiveStorageRuntime().nodeApiClient;
  } catch {
    return null;
  }
}

async function publishState(
  chatId: string,
  lifecycleId: string,
  state: GenerationLifecycleState,
  error?: string,
  signal?: AbortSignal,
): Promise<void> {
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
