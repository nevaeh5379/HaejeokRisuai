import { mkdtempSync, rmSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createAuthRoutes } from "../../backend/runtimes/node/api/auth/routes.ts";
import { createAuthService } from "../../backend/runtimes/node/auth/authService.ts";
import { NodeApiClient } from "../../frontend/api/remote/src/nodeApiClient.ts";
import {
  RemoteAuthIdentity,
  base64UrlEncode,
  type RemoteAuthKeyPair,
} from "../../frontend/api/remote/src/remoteAuthIdentity.ts";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "risu-auth-jwt-test-"));
  tempDirs.push(dir);
  return dir;
}

function createMemoryIdentity(): RemoteAuthIdentity {
  const store = new Map<string, RemoteAuthKeyPair>();
  const apiClient = new NodeApiClient({ baseUrl: "http://127.0.0.1:6001" });
  return new RemoteAuthIdentity(
    apiClient,
    (name) => Promise.resolve(store.get(name) ?? null),
    (name, keyPair) => {
      store.set(name, keyPair);
      return Promise.resolve(true);
    },
  );
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("auth JWT shared contract (frontend RemoteAuthIdentity <-> backend AuthService)", () => {
  it("verifies a client-issued ES256 JWT (with typ and iat) after registering its public key", async () => {
    const auth = createAuthService(createTempDir());
    const identity = createMemoryIdentity();
    const keyPair = await identity.getKeyPair();
    const token = await identity.createAuth();

    const unregistered = await auth.evaluateRequest(
      new Request("http://127.0.0.1:6001/api/test_auth", {
        headers: { "risu-auth": token },
      }),
    );
    expect(unregistered).toEqual({
      ok: false,
      status: 400,
      error: "Unknown Public Key",
    });

    await auth.rememberPublicKey(keyPair.publicKey);

    const request = new Request("http://127.0.0.1:6001/api/test_auth", {
      headers: { "risu-auth": token },
    });
    expect(await auth.evaluateRequest(request)).toEqual({ ok: true });
    expect(await auth.isAuthorizedHeaders(request.headers)).toBe(true);
    const scope = await auth.getAuthenticatedIndexScope(request);
    expect(scope.length).toBeGreaterThan(0);
  });

  it("accepts query parameter auth tokens and rejects expired, tampered, or unsupported-alg tokens", async () => {
    const auth = createAuthService(createTempDir());
    const identity = createMemoryIdentity();
    const keyPair = await identity.getKeyPair();
    await auth.rememberPublicKey(keyPair.publicKey);

    const validToken = await identity.createAuth();
    expect(
      await auth.evaluateRequest(
        new Request(
          `http://127.0.0.1:6001/api/stream?risu-auth=${encodeURIComponent(validToken)}`,
        ),
      ),
    ).toEqual({ ok: true });

    const expiredToken = await identity.createAuth(
      Math.floor(Date.now() / 1000) - 600,
    );
    expect(
      await auth.evaluateRequest(
        new Request("http://127.0.0.1:6001/api/test_auth", {
          headers: { "risu-auth": expiredToken },
        }),
      ),
    ).toEqual({ ok: false, status: 400, error: "Token Expired" });

    const [headerText, payloadText, signatureText] = validToken.split(".");
    const tamperedSig =
      (signatureText[0] === "A" ? "B" : "A") + signatureText.slice(1);
    expect(
      await auth.evaluateRequest(
        new Request("http://127.0.0.1:6001/api/test_auth", {
          headers: {
            "risu-auth": `${headerText}.${payloadText}.${tamperedSig}`,
          },
        }),
      ),
    ).toEqual({ ok: false, status: 400, error: "Invalid Signature" });

    const unsupportedHeader = base64UrlEncode(
      new TextEncoder().encode(JSON.stringify({ alg: "RS256", typ: "JWT" })),
    );
    expect(
      await auth.evaluateRequest(
        new Request("http://127.0.0.1:6001/api/test_auth", {
          headers: {
            "risu-auth": `${unsupportedHeader}.${payloadText}.${signatureText}`,
          },
        }),
      ),
    ).toEqual({ ok: false, status: 400, error: "Unsupported Algorithm" });
  });

  it("completes /set_password -> /login -> /test_auth end-to-end using the shared auth contract", async () => {
    const auth = createAuthService(createTempDir());
    const routes = createAuthRoutes({
      isAuthorized: async (req) => (await auth.evaluateRequest(req)).ok,
      getPassword: () => auth.getPassword(),
      commitPassword: (value) => auth.commitPassword(value),
      rememberPublicKey: (publicKey) => auth.rememberPublicKey(publicKey),
    });
    const identity = createMemoryIdentity();
    const keyPair = await identity.getKeyPair();

    const setRes = await routes.request("/set_password", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "secret-digest" }),
    });
    expect(setRes.status).toBe(200);

    const loginRes = await routes.request("/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        password: "secret-digest",
        publicKey: keyPair.publicKey,
      }),
    });
    expect(loginRes.status).toBe(200);

    const token = await identity.createAuth();
    const checkRes = await routes.request("/test_auth", {
      headers: { "risu-auth": token },
    });
    expect(checkRes.status).toBe(200);
    expect(await checkRes.json()).toEqual({ status: "success" });
  });
});
