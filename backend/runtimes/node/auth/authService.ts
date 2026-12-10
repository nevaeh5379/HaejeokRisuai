import * as crypto from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import type { AuthEvaluation } from "../serverTypes.ts";
import { normalizeAuthHeader } from "../http/headerValues.ts";

/** Authentication state shared by HTTP and WebSocket entry points. HTTP와 웹소켓 진입점이 공유하는 인증 상태입니다. */
export interface AuthService {
  readonly authCodePath: string;
  getPassword(): string;
  commitPassword(value: string): void;
  rememberPublicKey(publicKey: unknown): Promise<void>;
  evaluateRequest(request: Request): Promise<AuthEvaluation>;
  evaluateProxyRequest(request: Request): Promise<AuthEvaluation>;
  isAuthorizedHeaders(headers: Headers): Promise<boolean>;
  getAuthenticatedIndexScope(request: Request): Promise<string>;
}

/**
 * Hashes a JSON value with SHA-256.
 * JSON 값을 SHA-256으로 해시합니다.
 *
 * @param json - Value to hash. 해시할 값입니다.
 * @returns Hex digest. 16진수 다이제스트입니다.
 */
export async function hashJSON(json: unknown): Promise<string> {
  const hash = crypto.createHash("sha256");
  hash.update(JSON.stringify(json));
  return hash.digest("hex");
}

/**
 * Extracts the auth token from headers, falling back to the query parameter
 * used by EventSource and WebSocket clients.
 * 헤더에서 인증 토큰을 추출하고, EventSource·웹소켓 클라이언트가 쓰는 쿼리
 * 매개변수로 대체합니다.
 */
function requestToken(request: Request): string {
  const url = new URL(request.url);
  return normalizeAuthHeader(
    request.headers.get("risu-auth") ||
      url.searchParams.get("auth") ||
      url.searchParams.get("risu-auth"),
  );
}

/**
 * Creates the authentication service and loads persisted credentials.
 * 인증 서비스를 만들고 영속화된 자격 증명을 읽습니다.
 *
 * @param savePath - Server data directory. 서버 데이터 디렉터리입니다.
 * @returns Authentication facade. 인증 파사드입니다.
 */
export function createAuthService(savePath: string): AuthService {
  const passwordPath = path.join(savePath, "__password");
  const knownPublicKeysPath = path.join(
    savePath,
    "__known_public_key_hashes.json",
  );
  const authCodePath = path.join(savePath, "__authcode");

  let password = existsSync(passwordPath)
    ? readFileSync(passwordPath, "utf-8")
    : "";
  let knownPublicKeysHashes: string[] = [];
  if (existsSync(knownPublicKeysPath)) {
    knownPublicKeysHashes = JSON.parse(
      readFileSync(knownPublicKeysPath, "utf-8"),
    );
  }

  function isAuthorizedPassword(headers: Headers): boolean {
    const authHeader = normalizeAuthHeader(headers.get("risu-auth"));
    return !!authHeader && authHeader.trim() === password.trim();
  }

  async function verifyJwt(authHeader: unknown): Promise<boolean> {
    try {
      const normalized = normalizeAuthHeader(authHeader);
      if (!normalized) return false;

      const [jsonHeaderB64, jsonPayloadB64, signatureB64] =
        normalized.split(".");
      if (!jsonHeaderB64 || !jsonPayloadB64 || !signatureB64) return false;

      const jsonHeader = JSON.parse(
        Buffer.from(jsonHeaderB64, "base64url").toString("utf-8"),
      );
      const jsonPayload = JSON.parse(
        Buffer.from(jsonPayloadB64, "base64url").toString("utf-8"),
      );
      const signature = Buffer.from(signatureB64, "base64url");

      const now = Math.floor(Date.now() / 1000);
      if (jsonPayload.exp < now) return false;

      const pubKeyHash = await hashJSON(jsonPayload.pub);
      if (!knownPublicKeysHashes.includes(pubKeyHash)) return false;
      if (jsonHeader.alg !== "ES256") return false;

      return await crypto.subtle.verify(
        { name: "ECDSA", hash: { name: "SHA-256" } },
        await crypto.subtle.importKey(
          "jwk",
          jsonPayload.pub,
          { name: "ECDSA", namedCurve: "P-256" },
          false,
          ["verify"],
        ),
        signature,
        Buffer.from(`${jsonHeaderB64}.${jsonPayloadB64}`),
      );
    } catch {
      return false;
    }
  }

  async function isAuthorizedHeaders(headers: Headers): Promise<boolean> {
    if (isAuthorizedPassword(headers)) return true;
    return await verifyJwt(headers.get("risu-auth"));
  }

  async function evaluateRequest(request: Request): Promise<AuthEvaluation> {
    try {
      const authHeader = requestToken(request);
      if (!authHeader) {
        console.log("No auth header");
        return { ok: false, status: 400, error: "No auth header" };
      }

      const [jsonHeaderB64, jsonPayloadB64, signatureB64] =
        authHeader.split(".");
      const jsonHeader = JSON.parse(
        Buffer.from(jsonHeaderB64, "base64url").toString("utf-8"),
      );
      const jsonPayload = JSON.parse(
        Buffer.from(jsonPayloadB64, "base64url").toString("utf-8"),
      );
      const signature = Buffer.from(signatureB64, "base64url");

      const now = Math.floor(Date.now() / 1000);
      if (jsonPayload.exp < now) {
        console.log("Token expired");
        return { ok: false, status: 400, error: "Token Expired" };
      }

      const pubKeyHash = await hashJSON(jsonPayload.pub);
      if (!knownPublicKeysHashes.includes(pubKeyHash)) {
        console.log("Unknown public key");
        return { ok: false, status: 400, error: "Unknown Public Key" };
      }

      if (jsonHeader.alg !== "ES256") {
        console.log("Unsupported algorithm");
        return { ok: false, status: 400, error: "Unsupported Algorithm" };
      }

      const isValid = await crypto.subtle.verify(
        { name: "ECDSA", hash: { name: "SHA-256" } },
        await crypto.subtle.importKey(
          "jwk",
          jsonPayload.pub,
          { name: "ECDSA", namedCurve: "P-256" },
          false,
          ["verify"],
        ),
        signature,
        Buffer.from(`${jsonHeaderB64}.${jsonPayloadB64}`),
      );

      if (!isValid) {
        console.log("Invalid signature");
        return { ok: false, status: 400, error: "Invalid Signature" };
      }
      return { ok: true };
    } catch (error) {
      console.log(error);
      return { ok: false, status: 500, error: "Internal Server Error" };
    }
  }

  async function evaluateProxyRequest(
    request: Request,
  ): Promise<AuthEvaluation> {
    if (isAuthorizedPassword(request.headers)) return { ok: true };
    return await evaluateRequest(request);
  }

  async function getAuthenticatedIndexScope(request: Request): Promise<string> {
    const authHeader = normalizeAuthHeader(request.headers.get("risu-auth"));
    const parts = authHeader.split(".");
    if (parts.length !== 3) throw new TypeError("Invalid authentication token");
    const payload = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf-8"),
    );
    if (!payload?.pub) {
      throw new TypeError("Authentication token has no public key");
    }
    return await hashJSON(payload.pub);
  }

  return {
    authCodePath,
    getPassword: () => password,
    commitPassword: (value) => {
      password = value;
      writeFileSync(passwordPath, value, "utf-8");
    },
    rememberPublicKey: async (publicKey) => {
      knownPublicKeysHashes.push(await hashJSON(publicKey));
      writeFileSync(
        knownPublicKeysPath,
        JSON.stringify(knownPublicKeysHashes),
        "utf-8",
      );
    },
    evaluateRequest,
    evaluateProxyRequest,
    isAuthorizedHeaders,
    getAuthenticatedIndexScope,
  };
}
