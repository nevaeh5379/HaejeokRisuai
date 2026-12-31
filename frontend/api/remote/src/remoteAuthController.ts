import { toBoundaryError } from "@risuai/protocol/boundaries/error.ts";
import { z } from "zod";
import {
  parseSchema,
  readErrorBody,
  readRequiredJsonBody,
} from "./jsonBody";
import type { NodeApiClient, NodeApiRequestInit } from "./nodeApiClient";
import {
  digestRemotePassword,
  type RemoteAuthIdentity,
} from "./remoteAuthIdentity";

export type RemoteAuthPasswordReason = "set-password" | "password";

/**
 * Upper bound for a single auth-check attempt. The check is a small status
 * GET; anything slower is a stalled transport (typically a mobile network
 * that just came back from the background), not a slow server.
 *
 * (KO) 인증 체크 1회 시도 상한. 체크는 작은 상태 GET이므로, 이를 초과하면
 * 서버가 느린 것이 아니라 전송이 막힌 것(보통 백그라운드를 끝낸 직후의
 * 모바일 네트워크)으로 간주한다.
 */
const AUTH_CHECK_TIMEOUT_MS = 15_000;

const authStatusResponseSchema = z.strictObject({
  status: z.string(),
});

/**
 * Result of one `GET /api/test_auth` attempt, normalized so the retry loop
 * stays small.
 *
 * (KO) 재시도 루프를 작게 유지하기 위해 1회 `GET /api/test_auth` 시도를
 * 정규화한 결과.
 */
type AuthCheckOutcome =
  | { kind: "transport-error"; error: Error }
  | { kind: "http-error"; status: number }
  | { kind: "invalid-json" }
  | { kind: "needs-password"; status: "unset" | "incorrect" }
  | { kind: "checked" };

export interface RemoteAuthControllerOptions {
  createAuth: () => Promise<string>;
  requestPassword: (reason: RemoteAuthPasswordReason) => Promise<string>;
  reportError?: (
    message: string,
    waitForDismissal: boolean,
  ) => Promise<void> | void;
  revalidateMs?: number;
}

export class RemoteAuthController {
  authChecked = false;
  authValidatedAt = 0;
  private validationPromise: Promise<void> | null = null;
  private cachedAuthToken = "";
  private cachedAuthTokenExpiresAt = 0;
  private authTokenPromise: Promise<string> | null = null;
  private readonly revalidateMs: number;

  constructor(
    private readonly apiClient: NodeApiClient,
    private readonly identity: RemoteAuthIdentity,
    private readonly options: RemoteAuthControllerOptions,
  ) {
    this.revalidateMs = options.revalidateMs ?? 60_000;
  }

  async ensureFresh(): Promise<void> {
    const stale = Date.now() - this.authValidatedAt >= this.revalidateMs;
    if (!this.authChecked || stale) await this.checkAuth(stale);
  }

  async getCachedAuth(): Promise<string> {
    await this.ensureFresh();
    const now = Math.floor(Date.now() / 1000);
    if (this.cachedAuthToken && this.cachedAuthTokenExpiresAt - now >= 60) {
      return this.cachedAuthToken;
    }

    if (!this.authTokenPromise) {
      this.authTokenPromise = this.options
        .createAuth()
        .then((token) => {
          this.cachedAuthToken = token;
          this.cachedAuthTokenExpiresAt =
            Math.floor(Date.now() / 1000) + 4 * 60;
          return token;
        })
        .finally(() => {
          this.authTokenPromise = null;
        });
    }

    return await this.authTokenPromise;
  }

  /**
   * Sends an API request bounded by `AUTH_CHECK_TIMEOUT_MS`, clearing the
   * abort timer once the request settles.
   * 요청이 종료되면 중단 타이머를 해제하면서 `AUTH_CHECK_TIMEOUT_MS`로
   * 제한된 API 요청을 전송함.
   *
   * @param path - Server API path starting with `/`. `/`로 시작하는 서버 API 경로.
   * @param init - Request initialization options. 요청 초기화 옵션.
   * @returns The HTTP response. HTTP 응답.
   */
  private async requestWithTimeout(
    path: string,
    init?: NodeApiRequestInit,
  ): Promise<Response> {
    const timeoutController = new AbortController();
    const timer = setTimeout(
      () => timeoutController.abort(),
      AUTH_CHECK_TIMEOUT_MS,
    );
    try {
      return await this.apiClient.request(path, {
        ...init,
        signal: timeoutController.signal,
        requestTimeoutMs: AUTH_CHECK_TIMEOUT_MS,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  async authorizeKey(passwordDigest: string): Promise<void> {
    const keyPair = await this.identity.getKeyPair();
    const publicKey = keyPair.publicKey;
    const response = await this.requestWithTimeout("/api/login", {
      method: "POST",
      body: JSON.stringify({ password: passwordDigest, publicKey }),
      headers: { "content-type": "application/json" },
    });
    if (!response.ok) {
      let message = `Login failed (${response.status})`;
      const body = await readErrorBody(response);
      const error = body?.error;
      if (error) message = error;
      await this.options.reportError?.(message, true);
      throw new Error(message);
    }
    this.authChecked = true;
    this.authValidatedAt = Date.now();
    this.cachedAuthToken = "";
  }

  async connectWithPassword(password: string): Promise<void> {
    await this.apiClient.getCapabilities();
    const response = await this.requestWithTimeout("/api/test_auth", {
      headers: { "risu-auth": await this.options.createAuth() },
    });
    if (!response.ok) {
      throw new Error(`Authentication check failed (${response.status}).`);
    }

    const data = parseSchema(
      authStatusResponseSchema,
      await readRequiredJsonBody(response),
      "The storage server returned an invalid auth status.",
    );
    const status = data.status;
    if (status === "success") {
      this.authChecked = true;
      this.authValidatedAt = Date.now();
      return;
    }
    if (status !== "unset" && status !== "incorrect") {
      throw new Error("The storage server returned an invalid auth status.");
    }

    const digest = await digestRemotePassword(password, this.apiClient);
    if (status === "unset") {
      const setResponse = await this.requestWithTimeout("/api/set_password", {
        method: "POST",
        body: JSON.stringify({ password: digest }),
        headers: { "content-type": "application/json" },
      });
      if (!setResponse.ok) {
        throw new Error(
          `Setting the storage server password failed (${setResponse.status}).`,
        );
      }
    }
    await this.authorizeKey(digest);
  }

  async checkAuth(force = false): Promise<void> {
    if (this.authChecked && !force) return;
    if (this.validationPromise) return await this.validationPromise;
    this.validationPromise = this.runAuthCheck();
    try {
      await this.validationPromise;
    } finally {
      this.validationPromise = null;
    }
  }

  private async attemptAuthCheck(): Promise<AuthCheckOutcome> {
    let response: Response;
    try {
      response = await this.requestWithTimeout("/api/test_auth", {
        method: "GET",
        cache: "no-store",
        headers: { "risu-auth": await this.options.createAuth() },
      });
    } catch (error) {
      return { kind: "transport-error", error: toBoundaryError(error) };
    }
    // A non-2xx response means the transport reached *something* that
    // answered authoritatively (the storage server, or a proxy speaking for
    // it). Unlike a thrown fetch error or a malformed 200 body, it must not
    // be soft-failed away during revalidation: the credentials may genuinely
    // be rejected, and running protected storage operations with unvalidated
    // credentials is worse than surfacing the error.
    if (!response.ok) return { kind: "http-error", status: response.status };

    let status: string;
    try {
      const data = parseSchema(
        authStatusResponseSchema,
        await readRequiredJsonBody(response),
        "The storage server returned an invalid auth status.",
      );
      status = data.status;
    } catch {
      // A 200 whose body is not JSON never comes from the storage server:
      // an intermediate device answered instead.
      return { kind: "invalid-json" };
    }

    if (status === "unset" || status === "incorrect") {
      // The server answered authoritatively, so this is not a transport
      // failure — do not retry the check.
      return { kind: "needs-password", status };
    }

    return { kind: "checked" };
  }

  private async completePasswordAuth(
    status: "unset" | "incorrect",
  ): Promise<void> {
    const reason: RemoteAuthPasswordReason =
      status === "unset" ? "set-password" : "password";
    const digest = await digestRemotePassword(
      await this.options.requestPassword(reason),
      this.apiClient,
    );
    if (status === "unset") {
      const setResponse = await this.apiClient.request("/api/set_password", {
        method: "POST",
        body: JSON.stringify({ password: digest }),
        headers: { "content-type": "application/json" },
      });
      if (!setResponse.ok) {
        throw new Error(
          `Setting the Node server password failed (${setResponse.status})`,
        );
      }
    }
    await this.authorizeKey(digest);
  }

  private async runAuthCheck(): Promise<void> {
    // Revalidation runs when the app returns to the foreground. Mobile
    // networks come back half-dead after backgrounding (stale keep-alive
    // sockets, Wi-Fi power-save, captive portals), so a single flaky
    // transport answer must not be treated as a server failure.
    const revalidating = this.authChecked;
    let failureMessage = "";
    let lastError: Error | null = null;
    let authoritativeFailure = false;

    for (let attempt = 0; attempt < 2; attempt++) {
      const outcome = await this.attemptAuthCheck();
      if (outcome.kind === "transport-error") {
        lastError = outcome.error;
        failureMessage = "Failed to connect to backend server.";
        continue;
      }
      if (outcome.kind === "http-error") {
        // Authoritative answer: retry once (transient 5xx exists), but if it
        // persists the failure must propagate instead of being soft-failed.
        failureMessage = `Backend server responded with status ${outcome.status}. Please make sure the backend server is running.`;
        authoritativeFailure = true;
        continue;
      }
      if (outcome.kind === "invalid-json") {
        failureMessage = "Invalid JSON response from backend server.";
        continue;
      }
      if (outcome.kind === "needs-password") {
        await this.completePasswordAuth(outcome.status);
        return;
      }
      this.authChecked = true;
      this.authValidatedAt = Date.now();
      return;
    }

    if (revalidating && !authoritativeFailure) {
      // The key was already validated and auth tokens are signed locally, so
      // a transport-level failure (typically right after the app returns
      // from the background) must not break every storage operation. Keep
      // the last validated state; the next operation retries within the
      // revalidation window. Authoritative HTTP failures are excluded: the
      // server (or a proxy) answered, so the error must surface.
      this.authValidatedAt = Date.now();
      return;
    }

    await this.options.reportError?.(failureMessage, false);
    throw lastError instanceof Error ? lastError : new Error(failureMessage);
  }
}