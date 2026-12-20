import { parseJsonObject } from "@risuai/protocol/jsonValue.ts";
import { readJsonBody } from "./jsonBody";
import { getKeypairStore, saveKeypairStore, type StoredKeyPair } from "./keypairStore";
import type { NodeApiClient } from "./nodeApiClient";

export interface RemoteAuthKeyPair {
  privateKey: Uint8Array;
  publicKey: JsonWebKey;
}

export type RemoteKeyPairLoader = (
  name: string,
) => Promise<RemoteAuthKeyPair | null>;
export type RemoteKeyPairSaver = (
  name: string,
  keyPair: RemoteAuthKeyPair,
) => Promise<unknown>;

/**
 * Converts a stored key-pair record into a {@link RemoteAuthKeyPair},
 * returning `null` when the stored shape is not a usable P-256 key.
 *
 * (KO) 저장된 키 쌍 레코드를 {@link RemoteAuthKeyPair}로 변환하며, 저장된
 * 구조가 사용 가능한 P-256 키가 아니면 `null`을 반환합니다.
 */
function toRemoteAuthKeyPair(
  value: StoredKeyPair | null,
): RemoteAuthKeyPair | null {
  if (value === null || !(value.privateKey instanceof Uint8Array)) return null;
  const publicKey = parseJsonObject(value.publicKey);
  if (publicKey === null) return null;
  const { x, y } = publicKey;
  if (typeof x !== "string" || typeof y !== "string" || !x || !y) return null;

  return {
    privateKey: value.privateKey,
    publicKey: {
      key_ops: ["verify"],
      ext: true,
      kty: "EC",
      x,
      y,
      crv: "P-256",
    },
  };
}

/**
 * Loads a stored key pair and narrows it to a {@link RemoteAuthKeyPair}.
 *
 * (KO) 저장된 키 쌍을 불러와 {@link RemoteAuthKeyPair}로 좁혀 변환합니다.
 */
async function loadRemoteAuthKeyPair(
  name: string,
): Promise<RemoteAuthKeyPair | null> {
  return toRemoteAuthKeyPair(await getKeypairStore(name));
}

export function base64UrlEncode(source: Uint8Array | ArrayBuffer): string {
  const bytes = source instanceof ArrayBuffer ? new Uint8Array(source) : source;
  return btoa(String.fromCharCode(...bytes))
    .replace(/=+$/, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

export function remoteAuthKeyStoreName(origin: string): string {
  // Invalidate the former non-extractable CryptoKey cache. The next login
  // registers a new key; no conversion of old keys is needed.
  return `node:noble-p256-v1:${base64UrlEncode(new TextEncoder().encode(origin))}`;
}

function encodeJson(value: unknown): string {
  return base64UrlEncode(new TextEncoder().encode(JSON.stringify(value)));
}

export class RemoteAuthIdentity {
  private keyPairPromise: Promise<RemoteAuthKeyPair> | null = null;

  constructor(
    private readonly apiClient: NodeApiClient,
    private readonly loadKeyPair: RemoteKeyPairLoader = loadRemoteAuthKeyPair,
    private readonly saveKeyPair: RemoteKeyPairSaver = saveKeypairStore,
  ) {}

  async getKeyPair(): Promise<RemoteAuthKeyPair> {
    if (!this.keyPairPromise) {
      this.keyPairPromise = this.loadOrCreateKeyPair().catch((error) => {
        this.keyPairPromise = null;
        throw error;
      });
    }

    return await this.keyPairPromise;
  }

  private async loadOrCreateKeyPair(): Promise<RemoteAuthKeyPair> {
    const name = remoteAuthKeyStoreName(this.apiClient.baseUrl);
    const stored = await this.loadKeyPair(name);
    if (stored) return stored;

    const { p256 } = await import("./remoteAuthCrypto");
    const privateKey = p256.utils.randomSecretKey();
    const publicKeyBytes = p256.getPublicKey(privateKey, false);
    const keyPair: RemoteAuthKeyPair = {
      privateKey,
      publicKey: {
        key_ops: ["verify"],
        ext: true,
        kty: "EC",
        x: base64UrlEncode(publicKeyBytes.subarray(1, 33)),
        y: base64UrlEncode(publicKeyBytes.subarray(33, 65)),
        crv: "P-256",
      },
    };
    await this.saveKeyPair(name, keyPair);
    return keyPair;
  }

  async createAuth(
    nowSeconds = Math.floor(Date.now() / 1000),
  ): Promise<string> {
    const keyPair = await this.getKeyPair();
    const header = { alg: "ES256", typ: "JWT" };
    const payload = {
      iat: nowSeconds,
      exp: nowSeconds + 5 * 60,
      pub: keyPair.publicKey,
    };
    const unsigned = `${encodeJson(header)}.${encodeJson(payload)}`;
    const { p256 } = await import("./remoteAuthCrypto");
    const signature = p256.sign(
      new TextEncoder().encode(unsigned),
      keyPair.privateKey,
      { prehash: true, format: "compact" },
    );
    return `${unsigned}.${base64UrlEncode(signature)}`;
  }
}

export async function digestRemotePassword(
  message: string,
  apiClient: NodeApiClient,
): Promise<string> {
  const response = await apiClient.request("/api/crypto", {
    body: JSON.stringify({ data: message }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  if (!response.ok) {
    let errorMessage = `Password crypto failed (${response.status})`;
    try {
      const body = parseJsonObject(await readJsonBody(response));
      const error = body?.error;
      if (typeof error === "string" && error) errorMessage = error;
    } catch {
      // The error body is optional; the status-based message is the fallback.
      // 에러 본문은 선택 사항이며, 상태 기반 메시지가 대체 값이다.
    }
    throw new Error(errorMessage);
  }
  return await response.text();
}
