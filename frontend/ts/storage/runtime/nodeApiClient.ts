import type { StorageProfile } from "./storageProfile";
import {
  NodeApiClient,
  type NodeApiFetch,
  createSameOriginNodeApiClient,
} from "@risuai/storage-remote/nodeApiClient";
import { z } from "zod";

export * from "@risuai/storage-remote/nodeApiClient";

type StreamedNativeMethod = "POST" | "GET" | "PUT" | "DELETE" | "PATCH";

const STREAMED_NATIVE_METHODS: readonly StreamedNativeMethod[] = [
  "POST",
  "GET",
  "PUT",
  "DELETE",
  "PATCH",
];

type StreamedNativeFetch = (
  url: string,
  options: {
    body?: string | Uint8Array | ArrayBuffer;
    headers?: Record<string, string>;
    method?: "POST" | "GET" | "PUT" | "DELETE" | "PATCH";
    signal?: AbortSignal;
    logFetch?: boolean;
    requestTimeoutMs?: number;
  },
) => Promise<Response>;

function parseStreamedNativeMethod(method: string): StreamedNativeMethod | null {
  for (const candidate of STREAMED_NATIVE_METHODS) {
    if (candidate === method) return candidate;
  }
  return null;
}

/**
 * Resolves the request body for one streamed native transport call.
 * 스트리밍 네이티브 전송 호출 하나의 요청 본문을 결정함.
 */
async function resolveNativeRequestBody(
  init: Parameters<NodeApiFetch>[1],
  method: StreamedNativeMethod,
): Promise<Uint8Array | undefined> {
  if (init?.body != null) {
    return new Uint8Array(await new Response(init.body).arrayBuffer());
  }
  if (method === "GET" || method === "DELETE") return undefined;
  // fetchNative requires a body for native mutation methods even when the
  // HTTP endpoint intentionally has no payload (for example job creation
  // and finalize actions). Preserve fetch semantics with a zero-byte body.
  return new Uint8Array();
}

/**
 * Adapts the fetch-shaped Node API client to the chunked native transport.
 * CapacitorHttp returns JSON through one bridge message, which is unreliable
 * for real-world module documents containing large CBS/HTML/CSS payloads.
 */
export function createCapacitorNodeApiFetch(
  streamedFetch: StreamedNativeFetch,
): NodeApiFetch {
  return async (input, init) => {
    const method = parseStreamedNativeMethod(
      (init?.method ?? "GET").toUpperCase(),
    );
    if (!method) {
      const rawMethod = (init?.method ?? "GET").toUpperCase();
      throw new TypeError(`Unsupported native Node API method: ${rawMethod}`);
    }

    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const body = await resolveNativeRequestBody(init, method);

    return streamedFetch(input, {
      body,
      headers,
      method,
      signal: init?.signal ?? undefined,
      // Native transports have no per-request fetch timeout; forward the
      // hint so the plugin applies its own connect/read timeout.
      requestTimeoutMs: init?.requestTimeoutMs,
      logFetch: false,
    });
  };
}

const globalOriginSchema = z.strictObject({
  location: z.strictObject({
    origin: z.string(),
  }),
});

/**
 * Reads the current global location origin.
 * 현재 전역 위치의 origin을 읽음.
 */
function readGlobalOrigin(): string | undefined {
  const parsed = globalOriginSchema.safeParse(globalThis);
  return parsed.success ? parsed.data.location.origin : undefined;
}

/**
 * Adapts Tauri HTTP fetch responses to the DOM response shape while forwarding
 * `requestTimeoutMs` as both `connectTimeout` and a combined abort signal.
 * `requestTimeoutMs`를 `connectTimeout`과 결합된 중단 시그널로 전달하면서
 * Tauri HTTP fetch 응답을 DOM 응답 형태로 변환함.
 */
async function callTauriFetch(
  tauriFetch: (
    input: string,
    init?: RequestInit & { connectTimeout?: number },
  ) => Promise<Response>,
  input: string,
  init?: Parameters<NodeApiFetch>[1],
): Promise<Response> {
  if (!init) return await tauriFetch(input);
  const { requestTimeoutMs, signal, ...rest } = init;
  if (!requestTimeoutMs || requestTimeoutMs <= 0) {
    return await tauriFetch(input, { ...rest, signal });
  }

  const controller = new AbortController();
  const forwardAbort = () => controller.abort(signal?.reason);
  if (signal?.aborted) {
    controller.abort(signal.reason);
  } else if (signal) {
    signal.addEventListener("abort", forwardAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
  try {
    return await tauriFetch(input, {
      ...rest,
      signal: controller.signal,
      connectTimeout: requestTimeoutMs,
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", forwardAbort);
  }
}

export async function createRemoteNodeApiClient(
  profile: Extract<StorageProfile, { mode: "remote" }>,
  platform: "web" | "tauri" | "capacitor" | "node",
): Promise<NodeApiClient> {
  if (platform === "tauri") {
    const { fetch: tauriFetch } = await import("@tauri-apps/plugin-http");
    return new NodeApiClient(profile, (input, init) =>
      callTauriFetch(tauriFetch, input, init),
    );
  }
  if (platform === "capacitor") {
    const { fetchNative } = await import("../../core/globalApi.svelte");
    return new NodeApiClient(profile, createCapacitorNodeApiFetch(fetchNative));
  }
  if (platform === "node" && profile.baseUrl === readGlobalOrigin()) {
    return createSameOriginNodeApiClient();
  }

  // Web clients intentionally use the browser transport so mixed-content and
  // certificate failures remain visible to the user.
  return new NodeApiClient(profile);
}
