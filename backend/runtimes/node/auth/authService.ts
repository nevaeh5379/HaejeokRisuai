import * as crypto from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import {
  authJwtHeaderSchema,
  authJwtPayloadSchema,
  type AuthJwtHeader,
  type AuthJwtPayload,
  type JwkPublicKeyCore,
  type LoginPublicKey,
} from "../../../../shared/protocol/domain/auth.ts";
import type { AuthEvaluation } from "../serverTypes.ts";
import { normalizeAuthHeader } from "../http/headerValues.ts";
import { decodeBase64UrlJsonSegment } from "../boundaries/json.ts";

/**
 * Builds a deterministically ordered JWK copy so hashing is independent of
 * object key insertion order (including Zod-reconstructed objects) while
 * staying byte-compatible with existing stored hashes.
 * 객체 키 삽입 순서(Zod가 재구성한 객체 포함)와 무관하게 동일한 해시를
 * 생성하고 기존 저장 해시와 바이트 호환을 유지하도록 정규화된 JWK 사본을 만든다.
 *
 * @param publicKey - Validated login public key. 검증된 로그인 공개키.
 * @returns Canonically ordered public key object. 정규 순서 공개키 객체.
 */
function canonicalPublicKey(publicKey: LoginPublicKey): LoginPublicKey {
  return {
    ...(publicKey.key_ops !== undefined ? { key_ops: publicKey.key_ops } : {}),
    ...(publicKey.ext !== undefined ? { ext: publicKey.ext } : {}),
    kty: publicKey.kty,
    x: publicKey.x,
    y: publicKey.y,
    crv: publicKey.crv,
    ...(publicKey.alg !== undefined ? { alg: publicKey.alg } : {}),
    ...(publicKey.use !== undefined ? { use: publicKey.use } : {}),
    ...(publicKey.kid !== undefined ? { kid: publicKey.kid } : {}),
  };
}

/**
 * Hashes a validated client JWK public key with SHA-256.
 * 검증된 클라이언트 JWK 공개키를 SHA-256으로 해시한다.
 *
 * @param publicKey - Validated login public key. 검증된 로그인 공개키.
 * @returns Hex SHA-256 digest. 16진수 SHA-256 다이제스트.
 */
export function hashJSON(publicKey: LoginPublicKey): string {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(canonicalPublicKey(publicKey)))
    .digest("hex");
}

type TrustedPublicKey = JwkPublicKeyCore;

const knownPublicKeyHashesSchema = z.array(z.string());

interface JwtParts {
  readonly headerText: string;
  readonly payloadText: string;
  readonly signature: Buffer;
}

interface DecodedJwt {
  readonly headerText: string;
  readonly payloadText: string;
  readonly header: AuthJwtHeader;
  readonly payload: AuthJwtPayload & {
    readonly publicKey: TrustedPublicKey;
  };
  readonly signature: Buffer;
}

/** Authentication state shared by HTTP and WebSocket entry points. HTTP와 WebSocket 진입점이 공유하는 인증 상태. */
export interface AuthService {
  readonly authCodePath: string;
  getPassword(): string;
  commitPassword(value: string): void;
  rememberPublicKey(publicKey: LoginPublicKey): Promise<void>;
  evaluateRequest(request: Request): Promise<AuthEvaluation>;
  evaluateProxyRequest(request: Request): Promise<AuthEvaluation>;
  isAuthorizedHeaders(headers: Headers): Promise<boolean>;
  getAuthenticatedIndexScope(request: Request): Promise<string>;
}

/** Extracts the auth token from headers or query parameters. 헤더 또는 쿼리 파라미터에서 인증 토큰을 추출한다. */
function requestToken(request: Request): string {
  const url = new URL(request.url);
  return normalizeAuthHeader(
    request.headers.get("risu-auth") ||
      url.searchParams.get("auth") ||
      url.searchParams.get("risu-auth"),
  );
}

function splitJwt(token: string): JwtParts | null {
  const [headerText, payloadText, signatureText] = token.split(".");
  if (!headerText || !payloadText || !signatureText) return null;
  return {
    headerText,
    payloadText,
    signature: Buffer.from(signatureText, "base64url"),
  };
}

function readPublicKey(value: LoginPublicKey): TrustedPublicKey {
  return {
    kty: value.kty,
    crv: value.crv,
    x: value.x,
    y: value.y,
  };
}

function decodeJwt(token: string): DecodedJwt | null {
  const parts = splitJwt(token);
  if (!parts) return null;
  const header = decodeBase64UrlJsonSegment(
    parts.headerText,
    authJwtHeaderSchema,
  );
  const payload = decodeBase64UrlJsonSegment(
    parts.payloadText,
    authJwtPayloadSchema,
  );
  if (!header?.success || !payload?.success) return null;
  const publicKey = readPublicKey(payload.data.pub);
  return {
    headerText: parts.headerText,
    payloadText: parts.payloadText,
    header: header.data,
    payload: {
      ...payload.data,
      publicKey,
    },
    signature: parts.signature,
  };
}

function exactBytes(source: Buffer): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(source.byteLength);
  result.set(source);
  return result;
}

async function verifyJwtParts(jwt: DecodedJwt): Promise<boolean> {
  if (jwt.header.alg !== "ES256") return false;
  const publicKey = jwt.payload.publicKey;
  return crypto.subtle.verify(
    { name: "ECDSA", hash: { name: "SHA-256" } },
    await crypto.subtle.importKey(
      "jwk",
      publicKey,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    ),
    exactBytes(jwt.signature),
    exactBytes(Buffer.from(`${jwt.headerText}.${jwt.payloadText}`)),
  );
}

async function evaluateDecodedJwt(
  jwt: DecodedJwt,
  knownPublicKeysHashes: readonly string[],
): Promise<AuthEvaluation> {
  if (jwt.payload.exp < Math.floor(Date.now() / 1000)) {
    console.log("Token expired");
    return { ok: false, status: 400, error: "Token Expired" };
  }
  const pubKeyHash = hashJSON(jwt.payload.pub);
  if (!knownPublicKeysHashes.includes(pubKeyHash)) {
    console.log("Unknown public key");
    return { ok: false, status: 400, error: "Unknown Public Key" };
  }
  if (jwt.header.alg !== "ES256") {
    console.log("Unsupported algorithm");
    return { ok: false, status: 400, error: "Unsupported Algorithm" };
  }
  const isValid = await verifyJwtParts(jwt);
  if (!isValid) {
    console.log("Invalid signature");
    return { ok: false, status: 400, error: "Invalid Signature" };
  }
  return { ok: true };
}

function readKnownPublicKeyHashes(text: string): string[] {
  const parsed = knownPublicKeyHashesSchema.safeParse(JSON.parse(text));
  if (!parsed.success) return [];
  return parsed.data.filter((hash) => hash.length > 0);
}

interface AuthState {
  password: string;
  readonly knownPublicKeysHashes: string[];
  readonly passwordPath: string;
  readonly knownPublicKeysPath: string;
}

function isAuthorizedPassword(state: AuthState, headers: Headers): boolean {
  const authHeader = normalizeAuthHeader(headers.get("risu-auth"));
  return authHeader.trim() !== "" && authHeader.trim() === state.password.trim();
}

async function verifyJwt(
  authHeader: string | null,
  state: AuthState,
): Promise<boolean> {
  const normalized = normalizeAuthHeader(authHeader);
  if (!normalized) return false;
  const jwt = decodeJwt(normalized);
  if (!jwt) return false;
  if (jwt.payload.exp < Math.floor(Date.now() / 1000)) return false;
  if (!state.knownPublicKeysHashes.includes(hashJSON(jwt.payload.pub))) {
    return false;
  }
  try {
    return await verifyJwtParts(jwt);
  } catch {
    return false;
  }
}

async function evaluateRequest(
  request: Request,
  state: AuthState,
): Promise<AuthEvaluation> {
  try {
    const authHeader = requestToken(request);
    if (!authHeader) {
      console.log("No auth header");
      return { ok: false, status: 400, error: "No auth header" };
    }
    const jwt = decodeJwt(authHeader);
    if (!jwt) {
      return { ok: false, status: 400, error: "Invalid Signature" };
    }
    return await evaluateDecodedJwt(jwt, state.knownPublicKeysHashes);
  } catch (error) {
    console.log(error);
    return { ok: false, status: 500, error: "Internal Server Error" };
  }
}

async function evaluateProxyRequest(
  request: Request,
  state: AuthState,
): Promise<AuthEvaluation> {
  if (isAuthorizedPassword(state, request.headers)) return { ok: true };
  return evaluateRequest(request, state);
}

function getAuthenticatedIndexScope(request: Request): Promise<string> {
  const authHeader = normalizeAuthHeader(request.headers.get("risu-auth"));
  const jwt = decodeJwt(authHeader);
  if (!jwt) {
    throw new TypeError("Authentication token has no public key");
  }
  return Promise.resolve(hashJSON(jwt.payload.pub));
}

function rememberPublicKey(
  state: AuthState,
  publicKey: LoginPublicKey,
): Promise<void> {
  state.knownPublicKeysHashes.push(hashJSON(publicKey));
  writeFileSync(
    state.knownPublicKeysPath,
    JSON.stringify(state.knownPublicKeysHashes),
    "utf-8",
  );
  return Promise.resolve();
}

/**
 * Creates the authentication service and loads persisted credentials.
 * 인증 서비스를 생성하고 영속화된 자격 증명을 불러온다.
 *
 * @param savePath - Server data directory. 서버 데이터 디렉터리.
 * @returns Authentication facade. 인증 파사드.
 */
export function createAuthService(savePath: string): AuthService {
  const state: AuthState = {
    password: existsSync(path.join(savePath, "__password"))
      ? readFileSync(path.join(savePath, "__password"), "utf-8")
      : "",
    knownPublicKeysHashes: existsSync(
      path.join(savePath, "__known_public_key_hashes.json"),
    )
      ? readKnownPublicKeyHashes(
          readFileSync(
            path.join(savePath, "__known_public_key_hashes.json"),
            "utf-8",
          ),
        )
      : [],
    passwordPath: path.join(savePath, "__password"),
    knownPublicKeysPath: path.join(
      savePath,
      "__known_public_key_hashes.json",
    ),
  };
  return {
    authCodePath: path.join(savePath, "__authcode"),
    getPassword: () => state.password,
    commitPassword: (value) => {
      state.password = value;
      writeFileSync(state.passwordPath, value, "utf-8");
    },
    rememberPublicKey: (publicKey) => rememberPublicKey(state, publicKey),
    evaluateRequest: (request) => evaluateRequest(request, state),
    evaluateProxyRequest: (request) => evaluateProxyRequest(request, state),
    isAuthorizedHeaders: async (headers) =>
      isAuthorizedPassword(state, headers) ||
      verifyJwt(headers.get("risu-auth"), state),
    getAuthenticatedIndexScope: (request) =>
      getAuthenticatedIndexScope(request),
  };
}
