import * as crypto from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import type { AuthEvaluation } from "../serverTypes.ts";
import { normalizeAuthHeader } from "../http/headerValues.ts";

const trustedPublicKeySchema = z.strictObject({
  kty: z.string().min(1),
  crv: z.string().min(1),
  x: z.string().min(1),
  y: z.string().min(1),
});
type TrustedPublicKey = z.infer<typeof trustedPublicKeySchema>;

const jwtHeaderSchema = z.strictObject({
  alg: z.string().nullable().optional(),
});
type JwtHeader = z.infer<typeof jwtHeaderSchema>;

const rawPublicKeySchema = z.strictObject({
  kty: z.string().min(1),
  crv: z.string().min(1),
  x: z.string().min(1),
  y: z.string().min(1),
});
type RawPublicKey = z.infer<typeof rawPublicKeySchema>;

const jwtPayloadSchema = z.strictObject({
  exp: z.number().nullable().optional(),
  pub: rawPublicKeySchema,
});

const knownPublicKeyHashesSchema = z.array(z.string());

interface JwtParts {
  readonly headerText: string;
  readonly payloadText: string;
  readonly signature: Buffer;
}

interface DecodedJwt {
  readonly headerText: string;
  readonly payloadText: string;
  readonly header: JwtHeader;
  readonly payload: {
    readonly exp: number | null;
    readonly pub: RawPublicKey;
    readonly publicKey: TrustedPublicKey;
  };
  readonly signature: Buffer;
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

function decodeJsonSegment(text: string): unknown {
  const parsed: unknown = JSON.parse(
    Buffer.from(text, "base64url").toString("utf-8"),
  );
  return parsed;
}

function readPublicKey(value: unknown): TrustedPublicKey | null {
  const parsed = trustedPublicKeySchema.safeParse(value);
  if (!parsed.success) return null;
  return {
    kty: parsed.data.kty,
    crv: parsed.data.crv,
    x: parsed.data.x,
    y: parsed.data.y,
  };
}

function readExpiry(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) return null;
  return value;
}

function decodeJwt(token: string): DecodedJwt | null {
  const parts = splitJwt(token);
  if (!parts) return null;
  const header = jwtHeaderSchema.safeParse(decodeJsonSegment(parts.headerText));
  const payload = jwtPayloadSchema.safeParse(
    decodeJsonSegment(parts.payloadText),
  );
  if (!header.success || !payload.success) return null;
  const publicKey = readPublicKey(payload.data.pub);
  if (!publicKey) return null;
  return {
    headerText: parts.headerText,
    payloadText: parts.payloadText,
    header: header.data,
    payload: {
      exp: readExpiry(payload.data.exp),
      pub: payload.data.pub,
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
  const exp = jwt.payload.exp;
  if (exp === null) {
    return { ok: false, status: 400, error: "Invalid Signature" };
  }
  if (exp < Math.floor(Date.now() / 1000)) {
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
  authHeader: unknown,
  state: AuthState,
): Promise<boolean> {
  const normalized = normalizeAuthHeader(authHeader);
  if (!normalized) return false;
  const jwt = decodeJwt(normalized);
  if (!jwt || jwt.payload.exp === null) return false;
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
