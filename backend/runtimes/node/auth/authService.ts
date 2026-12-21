import * as crypto from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import type { JsonValue } from "../../../../shared/protocol/json.ts";
import {
  parseJsonObject,
  parseJsonValue,
} from "../../../../shared/protocol/jsonValue.ts";
import type { AuthEvaluation } from "../serverTypes.ts";
import { normalizeAuthHeader } from "../http/headerValues.ts";

const trustedPublicKeySchema = z.object({
  kty: z.string().min(1),
  crv: z.string().min(1),
  x: z.string().min(1),
  y: z.string().min(1),
});

const jwtHeaderSchema = z.object({
  alg: z.unknown().optional(),
});

const jwtPayloadSchema = z.object({
  exp: z.unknown().optional(),
  pub: z.unknown().optional(),
});

interface JwtParts {
  readonly headerText: string;
  readonly payloadText: string;
  readonly signature: Buffer;
}

interface DecodedJwt {
  readonly headerText: string;
  readonly payloadText: string;
  readonly header: { readonly alg: unknown };
  readonly payload: {
    readonly exp: unknown;
    readonly pub: JsonValue | null;
  };
  readonly signature: Buffer;
}

interface TrustedPublicKey {
  readonly kty: string;
  readonly crv: string;
  readonly x: string;
  readonly y: string;
}

/** Authentication state shared by HTTP and WebSocket entry points. HTTP와 WebSocket 진입점이 공유하는 인증 상태. */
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
 * JSON 값을 SHA-256으로 해시한다.
 *
 * @param json - Value to hash. 해시할 값.
 * @returns Hex digest. 16진수 다이제스트.
 */
export function hashJSON(json: unknown): string {
  const hash = crypto.createHash("sha256");
  hash.update(JSON.stringify(json));
  return hash.digest("hex");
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

function decodeJsonObject(text: string): Record<string, JsonValue> | null {
  return parseJsonObject(
    JSON.parse(Buffer.from(text, "base64url").toString("utf-8")),
  );
}

function readPublicKey(value: unknown): TrustedPublicKey | null {
  const parsed = trustedPublicKeySchema.safeParse(parseJsonObject(value));
  if (!parsed.success) return null;
  return {
    kty: parsed.data.kty,
    crv: parsed.data.crv,
    x: parsed.data.x,
    y: parsed.data.y,
  };
}

function readExpiry(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) return null;
  return value;
}

function decodeJwt(token: string): DecodedJwt | null {
  const parts = splitJwt(token);
  if (!parts) return null;
  const header = jwtHeaderSchema.safeParse(decodeJsonObject(parts.headerText));
  const payload = jwtPayloadSchema.safeParse(
    decodeJsonObject(parts.payloadText),
  );
  if (!header.success || !payload.success) return null;
  const pub = parseJsonObject(payload.data.pub);
  if (!pub || !readPublicKey(pub)) return null;
  return {
    headerText: parts.headerText,
    payloadText: parts.payloadText,
    header: { alg: header.data.alg },
    payload: {
      exp: readExpiry(payload.data.exp),
      pub,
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
  const publicKey = readPublicKey(jwt.payload.pub);
  if (!publicKey) return false;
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
  if (typeof jwt.payload.exp !== "number") {
    return { ok: false, status: 400, error: "Invalid Signature" };
  }
  if (jwt.payload.exp < Math.floor(Date.now() / 1000)) {
    console.log("Token expired");
    return { ok: false, status: 400, error: "Token Expired" };
  }
  if (!jwt.payload.pub) {
    return { ok: false, status: 400, error: "Unknown Public Key" };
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

function readStringArray(value: JsonValue | null): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const parsed = typeof item === "string" ? item : "";
    return parsed ? [parsed] : [];
  });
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
  authHeader: unknown,
  state: AuthState,
): Promise<boolean> {
  const normalized = normalizeAuthHeader(authHeader);
  if (!normalized) return false;
  const jwt = decodeJwt(normalized);
  if (!jwt || typeof jwt.payload.exp !== "number") return false;
  if (jwt.payload.exp < Math.floor(Date.now() / 1000)) return false;
  if (!jwt.payload.pub) return false;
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
  if (!jwt?.payload.pub) {
    throw new TypeError("Authentication token has no public key");
  }
  return Promise.resolve(hashJSON(jwt.payload.pub));
}

function rememberPublicKey(state: AuthState, publicKey: unknown): Promise<void> {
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
      ? readStringArray(
          parseJsonValue(
            JSON.parse(
              readFileSync(
                path.join(savePath, "__known_public_key_hashes.json"),
                "utf-8",
              ),
            ),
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
