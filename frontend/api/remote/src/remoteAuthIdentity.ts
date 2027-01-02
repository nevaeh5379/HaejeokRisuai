import {
  storedJwkPublicKeySchema,
  type AuthJwtHeader,
  type AuthJwtPayload,
  type LoginPublicKey,
} from "@risuai/protocol/domain/auth.ts";
import { z } from "zod";
import { errorBodyMessage, readErrorBody } from "./jsonBody";
import { getKeypairStore, saveKeypairStore, type StoredKeyPair } from "./keypairStore";
import type { NodeApiClient } from "./nodeApiClient";

export interface RemoteAuthKeyPair {
  privateKey: Uint8Array;
  publicKey: LoginPublicKey;
}

const storedPublicKeySchema = storedJwkPublicKeySchema.extend({
  x: z.string().min(1),
  y: z.string().min(1),
});

export type RemoteKeyPairLoader = (
  name: string,
) => Promise<RemoteAuthKeyPair | null>;
export type RemoteKeyPairSaver = (
  name: string,
  keyPair: RemoteAuthKeyPair,
) => Promise<boolean | void>;

/**
 * Converts a stored key-pair record into a {@link RemoteAuthKeyPair},
 * returning `null` when the stored shape is not a usable P-256 key.
 *
 * 저장된 키 쌍 레코드를 {@link RemoteAuthKeyPair}로 변환하며, 저장된
 * 구조가 사용 가능한 P-256 키가 아니면 `null`을 반환함.
 */
export function parseStoredSigningPair(
  value: StoredKeyPair | null,
): RemoteAuthKeyPair | null {
  if (value === null || !(value.privateKey instanceof Uint8Array)) return null;
  const parsedPublicKey = storedPublicKeySchema.safeParse(value.publicKey);
  if (!parsedPublicKey.success) return null;
  const { x, y } = parsedPublicKey.data;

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
 * 저장된 키 쌍을 불러와 {@link RemoteAuthKeyPair}로 좁혀 변환함.
 */
async function loadStoredSigningPair(
  name: string,
): Promise<RemoteAuthKeyPair | null> {
  return parseStoredSigningPair(await getKeypairStore(name));
}

export function base64UrlEncode(source: Uint8Array | ArrayBuffer): string {
  const bytes = source instanceof ArrayBuffer ? new Uint8Array(source) : source;
  return btoa(String.fromCharCode(...bytes))
    .replace(/=+$/, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

import { onBoundaryError } from "@risuai/protocol/boundaries/error.ts";

export function remoteAuthKeyStoreName(origin: string): string {
  // Invalidate the former non-extractable CryptoKey cache. The next login
  // registers a new key; no conversion of old keys is needed.
  return `node:noble-p256-v1:${base64UrlEncode(new TextEncoder().encode(origin))}`;
}

function encodeJson(value: object): string {
  return base64UrlEncode(new TextEncoder().encode(JSON.stringify(value)));
}

export class RemoteAuthIdentity {
  private keyPairPromise: Promise<RemoteAuthKeyPair> | null = null;

  constructor(
    private readonly apiClient: NodeApiClient,
    private readonly loadKeyPair: RemoteKeyPairLoader = loadStoredSigningPair,
    private readonly saveKeyPair: RemoteKeyPairSaver = saveKeypairStore,
  ) {}

  async getKeyPair(): Promise<RemoteAuthKeyPair> {
    if (!this.keyPairPromise) {
      this.keyPairPromise = this.loadOrCreateKeyPair().catch(
        onBoundaryError((error) => {
          this.keyPairPromise = null;
          throw error;
        }),
      );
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
    const header: AuthJwtHeader = { alg: "ES256", typ: "JWT" };
    const payload: AuthJwtPayload = {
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
    const errorMessage = errorBodyMessage(
      await readErrorBody(response),
      `Password crypto failed (${response.status})`,
    );
    throw new Error(errorMessage);
  }
  return await response.text();
}
