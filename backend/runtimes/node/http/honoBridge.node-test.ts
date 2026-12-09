"use strict";

import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createHash } from "node:crypto";
import express from "express";
import { Hono } from "hono";
import { createHonoBridge } from "./honoBridge.ts";
import { createHonoRateLimiter } from "./honoRateLimit.ts";
import { createNodeServerApp } from "./app.ts";
import { mapServerError } from "./serverError.ts";

/**
 * Starts an express server on an ephemeral port for bridge tests.
 * 브리지 테스트용 임시 포트 express 서버를 시작합니다.
 *
 * @param mount - Express app carrying the middleware under test. 테스트 대상
 *   미들웨어를 담은 express 앱입니다.
 * @returns Base URL and a close function. 기본 URL과 종료 함수입니다.
 */
async function startServer(mount: express.Express) {
  const server = http.createServer(mount);
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", resolve),
  );
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/**
 * A stubbed db-config dependency bundle, so the chain test exercises routing
 * and validation without touching any storage.
 * 스텁으로 대체된 db-config 의존성 번들입니다. 체인 테스트가 저장소에
 * 접속하지 않고 라우팅과 검증을 수행합니다.
 */
function createStubDbConfigDependencies() {
  const stubConfig = {
    vendor: "postgres" as const,
    enabled: false,
    configured: false,
    managedByEnvironment: false,
    revision: null,
    initialized: false,
    storedVendor: null,
    params: {},
    runtime: {
      status: "unconfigured" as const,
      vendor: "postgres" as const,
      error: null,
      attemptStartedAt: null,
      readyAt: null,
    },
  };
  return {
    stubConfig,
    dependencies: {
      limiter: async (_c: unknown, next: () => Promise<void>) => next(),
      requireAuth: async (_c: unknown, next: () => Promise<void>) => next(),
      isSecureConfigRequest: () => true,
      isManagedByEnvironment: () => false,
      isStorageConfigured: () => false,
      hasActiveLocalBackupImport: () => false,
      getRuntime: () => stubConfig.runtime,
      getConfig: async () => stubConfig,
      replaceConfiguration: async () => stubConfig,
      retryConnection: async () => { },
      testConnection: async () => ({ success: true }),
      describeError: (error: unknown) => String(error),
      createFailure: (error: unknown) => ({
        code: "stub_failure",
        message: String(error),
        hint: null,
        operation: "stub",
        failedAt: new Date().toISOString(),
      }),
    },
  };
}

test("bridge keeps the full path and query for hono routes", async () => {
  const echoApp = new Hono();
  echoApp.get("/api/test/echo", (c) =>
    c.json({ path: new URL(c.req.url).pathname, query: c.req.query("q") }),
  );
  const mount = express();
  mount.use("/api/test", createHonoBridge(echoApp));
  const server = await startServer(mount);
  try {
    const response = await fetch(`${server.baseUrl}/api/test/echo?q=hello`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      path: "/api/test/echo",
      query: "hello",
    });
  } finally {
    await server.close();
  }
});

test("bridge re-serializes the express-parsed JSON body", async () => {
  const echoApp = new Hono();
  echoApp.post("/api/test/echo", async (c) =>
    c.json({ body: await c.req.json() }),
  );
  const mount = express();
  mount.use(express.json());
  mount.use("/api/test", createHonoBridge(echoApp));
  const server = await startServer(mount);
  try {
    const response = await fetch(`${server.baseUrl}/api/test/echo`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ nested: { value: 42 } }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      body: { nested: { value: 42 } },
    });
  } finally {
    await server.close();
  }
});

test("rate limiter answers 429 once the window max is exceeded", async () => {
  const limitedApp = new Hono();
  limitedApp.use(
    "*",
    createHonoRateLimiter({
      windowMs: 60_000,
      max: 2,
      message: { error: "Too many requests. Please retry shortly." },
    }),
  );
  // The bridge forwards the full original path, so the route carries the
  // mount prefix the same way createNodeServerApp mounts its sub-apps.
  // 브리지는 전체 원본 경로를 전달하므로, 라우트는 createNodeServerApp이 서브
  // 앱을 마운트하는 방식과 동일하게 마운트 접두사를 갖는다.
  limitedApp.get("/api/limited", (c) => c.json({ ok: true }));
  const mount = express();
  mount.use("/api", createHonoBridge(limitedApp));
  const server = await startServer(mount);
  try {
    const first = await fetch(`${server.baseUrl}/api/limited`);
    assert.equal(first.status, 200);
    assert.ok(first.headers.get("RateLimit-Limit"));
    const second = await fetch(`${server.baseUrl}/api/limited`);
    assert.equal(second.status, 200);
    const third = await fetch(`${server.baseUrl}/api/limited`);
    assert.equal(third.status, 429);
    assert.deepEqual(await third.json(), {
      error: "Too many requests. Please retry shortly.",
    });
  } finally {
    await server.close();
  }
});

/**
 * Stubbed auth dependencies backed by in-memory state, so the chain test
 * exercises routing and validation without touching any storage.
 * 인메모리 상태 기반의 스텁 인증 의존성입니다. 체인 테스트가 저장소에
 * 접속하지 않고 라우팅과 검증을 수행합니다.
 */
function createStubAuthDependencies() {
  const state = { password: "", remembered: [] as unknown[] };
  return {
    state,
    dependencies: {
      isAuthorized: async () => true,
      getPassword: () => state.password,
      commitPassword: (value: string) => {
        state.password = value;
      },
      rememberPublicKey: async (publicKey: unknown) => {
        state.remembered.push(publicKey);
      },
    },
  };
}

/**
 * Stubbed OAuth2 dependencies backed by in-memory state. The stub routes are
 * never exercised against the network; the error-mapping test makes
 * `getRequestUrl` throw deterministically.
 * 인메모리 상태 기반의 스텁 OAuth2 의존성입니다. 스텁 라우트는 네트워크로
 * 실행되지 않으며, 에러 매핑 테스트는 `getRequestUrl`이 결정적으로
 * 예외를 던지도록 만듭니다.
 */
function createStubOAuthDependencies() {
  const state = {
    client_id: "",
    client_secret: "",
    config: null,
    code_verifier: "",
  };
  return {
    state,
    dependencies: {
      getOAuthData: () => state,
      getRequestUrl: () => new URL("/api/oauth_callback", "http://localhost"),
      commitAccessToken: () => { },
    },
  };
}

/**
 * Stubbed utility dependencies: the compute utilities are real in-memory
 * modules, so only middleware and scope accessors are stubbed.
 * 스텁 유틸리티 의존성: 연산 유틸리티는 실제 인메모리 모듈이라 미들웨어와
 * 스코프 접근기만 스텁합니다.
 */
function createStubUtilityDependencies() {
  return {
    dependencies: {
      limiter: async (_c: unknown, next: () => Promise<void>) => next(),
      requireAuth: async (_c: unknown, next: () => Promise<void>) => next(),
      getIndexScope: async () => "test-scope",
      getQueryCacheStats: () => ({ hits: 0 }),
      clearQueryCache: () => 0,
    },
  };
}

/**
 * Stubbed dependencies for the batch-A groups (system, realtime, push,
 * postgres-config), so every chain test can compose the full app.
 * Batch A 그룹들(시스템, 실시간, 푸시, postgres-config)의 스텁 의존성으로,
 * 모든 체인 테스트가 전체 앱을 조립할 수 있게 합니다.
 */
function createStubBatchADependencies() {
  return {
    system: {
      getRuntime: () => ({
        status: "unconfigured" as const,
        vendor: "postgres" as const,
        error: null,
        attemptStartedAt: null,
        readyAt: null,
      }),
      getVendor: () => "postgres",
    },
    realtime: {
      limiter: async (_c: unknown, next: () => Promise<void>) => next(),
      requireAuth: async (_c: unknown, next: () => Promise<void>) => next(),
      updateGenerationState: () => ({ valid: true }),
      cancelGeneration: () => false,
      listRunningJobs: () => [],
      deleteJob: async () => undefined,
      connectEvents: () => undefined,
    },
    push: {
      limiter: async (_c: unknown, next: () => Promise<void>) => next(),
      requireAuth: async (_c: unknown, next: () => Promise<void>) => next(),
      ensureVapidKeys: async () => ({ publicKey: "test-vapid-key" }),
      updateSubscription: () => ({ success: true }),
      removeSubscription: () => ({ success: true }),
      close: async () => undefined,
    },
    postgresConfig: {
      limiter: async (_c: unknown, next: () => Promise<void>) => next(),
      requireAuth: async (_c: unknown, next: () => Promise<void>) => next(),
      isManagedByEnvironment: () => false,
      isSecureConfigRequest: () => true,
      hasActiveLocalBackupImport: () => false,
      getConfigResponse: async () => ({
        enabled: false,
        configured: false,
        managedByEnvironment: false,
        vendor: "postgres",
        connectionDisplay: "",
        poolMax: 10,
        revision: null,
        initialized: false,
        runtime: null,
      }),
      getRuntime: () => null,
      getConnectionString: () => "",
      getPoolMax: () => 10,
      normalizePoolMax: (value: unknown) =>
        typeof value === "number" ? value : 10,
      validateConnectionString: () => undefined,
      replaceConfiguration: async () => ({}),
      createFailure: () => ({ message: "stub failure" }),
    },
    charxExport: {
      limiter: async (_c: unknown, next: () => Promise<void>) => next(),
      requireAuth: async (_c: unknown, next: () => Promise<void>) => next(),
      jobs: new Map(),
      pruneJobs: () => undefined,
      maxJobs: 8,
      jobTtlMs: 60_000,
      normalizeEntryName: (value: unknown) => String(value ?? ""),
      handleExport: async () => true,
    },
    localBackup: {
      limiter: async (_c: unknown, next: () => Promise<void>) => next(),
      requireAuth: async (_c: unknown, next: () => Promise<void>) => next(),
      createImportJob: () => ({ id: "import-job-1" }),
      importProgress: () => ({ status: "running" }),
      importWait: async () => ({ status: "done" }),
      authorizeDirectUpload: () => true,
      importStream: async () => ({ success: true }),
      appendUploadChunk: async () => ({ success: true }),
      finalizeUpload: async () => ({ success: true }),
      cancelImportJob: async () => undefined,
      reportImportError: () => false,
      createExportJob: () => ({ id: "export-job-1" }),
      exportProgress: () => ({ status: "running" }),
      exportWaitAndRemove: async () => ({ status: "done" }),
      streamExport: async () => undefined,
      reportExportError: () => false,
      createDbStreamSession: async () => ({ sessionId: "db-stream-1" }),
      appendDbStreamRecords: async () => ({ appended: 2 }),
      finalizeDbStreamSession: async () => ({
        status: "completed",
        revision: 3,
      }),
      cleanupDbStreamSession: async () => undefined,
      reportDbStreamError: () => false,
    },
    storageSync: {
      limiter: async (_c: unknown, next: () => Promise<void>) => next(),
      requireAuth: async (_c: unknown, next: () => Promise<void>) => next(),
      getSummary: async () => ({ revision: 1 }),
      createSession: (input: unknown) => ({
        id: "session-1",
        ...(input as object),
      }),
      getSyncSession: async (sessionId: string) =>
        sessionId === "missing"
          ? null
          : { id: sessionId, status: "active" },
      getRawSession: (sessionId: string) =>
        sessionId === "missing"
          ? undefined
          : { id: sessionId, status: "active" },
      cancelSession: () => undefined,
      planAssets: async () => ({ planned: true }),
      getAssetPlan: () => ({ planned: true }),
      writeAssetChunk: async () => ({
        id: "asset-1",
        offset: 0,
        state: "uploading",
      }),
      planSql: async () => ({ planned: true }),
      getSqlPlan: () => ({ planned: true }),
      writeSqlChunk: async () => ({ state: "uploading" }),
      validateSql: async () => ({ valid: true }),
      preflightFinalize: async () => ({ ok: true }),
      finalizeSync: async () => ({ success: true }),
      chunkSizeBytes: 1024,
    },
    asset: {
      limiter: async (_c: unknown, next: () => Promise<void>) => next(),
      requireAuth: async (_c: unknown, next: () => Promise<void>) => next(),
      getPublicConfig: () => ({ storageType: "fs" }),
      hasActiveImports: () => false,
      setConfig: async () => ({ storageType: "fs" }),
      getAzureConfig: () => ({}),
      getStoredConfig: () => ({}),
      getStats: async () => ({ files: 0 }),
      getActiveStorageType: () => "fs",
      getActiveAssetDetails: async () => ({
        assets: [],
        listSource: "storage",
      }),
      getAssetDetailsByTarget: async () => ({ assets: [] }),
      getCatalogedAssetDetails: async () => null,
      canUseAssetCatalog: () => false,
      isHexPath: () => true,
      deleteAssetKeysOperation: async () => ({ deleted: 0 }),
      removeAssetPaths: async () => undefined,
      listAssetKeys: async () => ({
        keys: ["assets/a.png"],
        source: "storage",
      }),
      resyncAssetCatalog: async () => ({ count: 0, source: "storage-sync" }),
      isRemoteAssetStorage: () => false,
      migrateFromLocal: async () => ({}),
      rollbackToLocal: async () => ({}),
      generateMissingThumbnails: async () => ({}),
      resyncCatalogAfterMigration: async () => undefined,
      getAssetStorageForTarget: () => null,
      writeAssetUpload: async () => ({ received: 0 }),
      cleanLocalAssets: async () => ({ removed: 0 }),
    },
    bulk: {
      limiter: async (_c: unknown, next: () => Promise<void>) => next(),
      requireAuth: async (_c: unknown, next: () => Promise<void>) => next(),
      getStorage: () => ({
        type: "fs",
        list: async () => ["assets/a.png"],
      }),
      resolveCatalogedAssetKeys: async () => ({
        keys: ["assets/a.png"],
        source: "storage",
      }),
      isHexPath: () => true,
      upsertAssetCatalogEntries: async () => undefined,
      writeContentType: "application/x-risu-bulk",
      readPrefetchConcurrency: 4,
      maxNameBytes: 64 * 1024,
      maxChunkBytes: 8 * 1024 * 1024,
      maxFiles: 100,
      maxOpenFiles: 8,
      s3BulkUploadConcurrency: 4,
      createProtocolError: (message: string) => {
        const error = new Error(message) as Error & { statusCode: number };
        error.statusCode = 400;
        return error;
      },
    },
    proxy: {
      limiter: async (_c: unknown, next: () => Promise<void>) => next(),
      checkProxyAuth: async () => true,
      reverseProxyGet: async () => undefined,
      reverseProxy: async () => undefined,
      hubProxy: async () => undefined,
      sanitizeTargetUrl: (url: string) => (url ? url : null),
      normalizeForwardHeaders: (input: unknown) =>
        input && typeof input === "object"
          ? (input as Record<string, string>)
          : {},
      normalizeHeartbeatSec: (value: number) =>
        Number.isFinite(value) ? value : 15,
      createStreamJob: (input: { heartbeatSec: number }) => ({
        id: "job-1",
        heartbeatSec: input.heartbeatSec,
      }),
      runStreamJob: () => undefined,
      abortStreamJob: () => undefined,
      getStreamJob: (jobId: string) =>
        jobId === "missing" ? undefined : { id: jobId },
      getStreamJobCount: () => 0,
      maxBodyBase64Bytes: 1024,
      maxActiveJobs: 5,
    },
  };
}

test("db-config chain serves hono routes through the bridge", async () => {
  const { stubConfig, dependencies } = createStubDbConfigDependencies();
  const { dependencies: authDependencies } = createStubAuthDependencies();
  const { dependencies: oauthDependencies } = createStubOAuthDependencies();
  const { dependencies: utilityDependencies } =
    createStubUtilityDependencies();
  const nodeServerApp = createNodeServerApp({
    dbConfig: dependencies,
    auth: authDependencies,
    oauth: oauthDependencies,
    utility: utilityDependencies,
    ...createStubBatchADependencies(),
  });
  const mount = express();
  mount.use(express.json());
  mount.use("/api/db-config", createHonoBridge(nodeServerApp));
  const server = await startServer(mount);
  try {
    const getResponse = await fetch(`${server.baseUrl}/api/db-config`);
    assert.equal(getResponse.status, 200);
    assert.deepEqual(await getResponse.json(), stubConfig);

    const postResponse = await fetch(`${server.baseUrl}/api/db-config`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        vendor: "postgres",
        params: { connectionString: "postgresql://user@localhost/db", poolMax: 10 },
      }),
    });
    assert.equal(postResponse.status, 200);
    assert.deepEqual(await postResponse.json(), {
      success: true,
      ...stubConfig,
    });

    const invalidResponse = await fetch(`${server.baseUrl}/api/db-config`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ vendor: "mysql", params: {} }),
    });
    assert.equal(invalidResponse.status, 400);
  } finally {
    await server.close();
  }
});

test("auth chain serves hono routes through the bridge", async () => {
  const { dependencies: dbConfigDependencies } =
    createStubDbConfigDependencies();
  // Sub-app middleware must not leak into sibling hono mounts: a leaked
  // db-config guard answers 500 here instead of the expected auth body.
  // 서브 앱 미들웨어는 형제 hono 마운트로 새어 나오면 안 된다: 새어 나온
  // db-config 가드가 여기에서 예상된 인증 본문 대신 500으로 응답한다.
  dbConfigDependencies.requireAuth = async () =>
    new Response(JSON.stringify({ error: "db-config middleware leaked" }), {
      status: 500,
      headers: { "content-type": "application/json" },
    });
  const { state, dependencies: authDependencies } =
    createStubAuthDependencies();
  const { dependencies: oauthDependencies } = createStubOAuthDependencies();
  const { dependencies: utilityDependencies } =
    createStubUtilityDependencies();
  const nodeServerApp = createNodeServerApp({
    dbConfig: dbConfigDependencies,
    auth: authDependencies,
    oauth: oauthDependencies,
    utility: utilityDependencies,
    ...createStubBatchADependencies(),
  });
  const mount = express();
  mount.use(express.json());
  mount.use("/api", createHonoBridge(nodeServerApp));
  const server = await startServer(mount);
  try {
    const post = (path: string, body: unknown) =>
      fetch(`${server.baseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const unsetCheck = await fetch(`${server.baseUrl}/api/test_auth`);
    assert.deepEqual(await unsetCheck.json(), { status: "unset" });

    const setPassword = await post("/api/set_password", {
      password: "digest-1",
    });
    assert.equal(setPassword.status, 200);
    assert.deepEqual(await setPassword.json(), { status: "success" });
    assert.equal(state.password, "digest-1");

    const duplicateSet = await post("/api/set_password", {
      password: "digest-2",
    });
    assert.equal(duplicateSet.status, 400);
    assert.equal(await duplicateSet.text(), "already set");

    const authorizedCheck = await fetch(`${server.baseUrl}/api/test_auth`);
    assert.deepEqual(await authorizedCheck.json(), { status: "success" });

    const wrongLogin = await post("/api/login", {
      password: "wrong",
      publicKey: { kty: "EC" },
    });
    assert.equal(wrongLogin.status, 400);
    assert.deepEqual(await wrongLogin.json(), {
      error: "Password incorrect",
    });

    const login = await post("/api/login", {
      password: "digest-1",
      publicKey: { kty: "EC" },
    });
    assert.equal(login.status, 200);
    assert.deepEqual(await login.json(), { status: "success" });
    assert.equal(state.remembered.length, 1);

    const digest = await post("/api/crypto", { data: "x" });
    assert.equal(digest.status, 200);
    assert.equal(
      await digest.text(),
      createHash("sha256").update("x", "utf-8").digest("hex"),
    );

    const invalidDigest = await post("/api/crypto", {});
    assert.equal(invalidDigest.status, 400);
  } finally {
    await server.close();
  }
});

test("thrown route errors take the express mapping through hono", async () => {
  const { dependencies: dbConfigDependencies } =
    createStubDbConfigDependencies();
  const { dependencies: authDependencies } = createStubAuthDependencies();
  const { dependencies: oauthDependencies } = createStubOAuthDependencies();
  const { dependencies: utilityDependencies } =
    createStubUtilityDependencies();
  // A throwing getRequestUrl fails oauth_login like the provider-side throws
  // it guards against, exercising the hono onError mapping end to end.
  // 예외를 던지는 getRequestUrl은 공급측 예외와 같은 경로로 oauth_login을
  // 실패시켜 hono onError 매핑을 끝까지 검증한다.
  oauthDependencies.getRequestUrl = () => {
    throw new Error("oauth test failure");
  };
  const nodeServerApp = createNodeServerApp({
    dbConfig: dbConfigDependencies,
    auth: authDependencies,
    oauth: oauthDependencies,
    utility: utilityDependencies,
    ...createStubBatchADependencies(),
  });
  const mount = express();
  mount.use(express.json());
  mount.use("/api", createHonoBridge(nodeServerApp));
  const server = await startServer(mount);
  try {
    const originalError = console.error;
    console.error = () => { };
    try {
      const response = await fetch(`${server.baseUrl}/api/oauth_login`);
      assert.equal(response.status, 500);
      assert.deepEqual(await response.json(), {
        error: "oauth test failure",
      });
    } finally {
      console.error = originalError;
    }
  } finally {
    await server.close();
  }
});

test("mapServerError keeps the express failure contract", () => {
  const originalError = console.error;
  console.error = () => { };
  try {
    const plain = mapServerError(new Error("boom"), { method: "GET", path: "/" });
    assert.deepEqual(plain, { status: 500, body: { error: "boom" } });

    const withStatus = Object.assign(new Error("conflict"), { status: 409 });
    assert.equal(mapServerError(withStatus, {}).status, 409);

    const friendly = Object.assign(new Error("missing"), { code: "ENOENT" });
    const mappedFriendly = mapServerError(friendly, {});
    assert.equal(mappedFriendly.body.code, "ENOENT");
    assert.match(mappedFriendly.body.error, /File or directory not found/);
  } finally {
    console.error = originalError;
  }
});

test("utility chain serves hono routes through the bridge", async () => {
  const { dependencies: dbConfigDependencies } =
    createStubDbConfigDependencies();
  const { dependencies: authDependencies } = createStubAuthDependencies();
  const { dependencies: oauthDependencies } = createStubOAuthDependencies();
  const { dependencies: utilityDependencies } =
    createStubUtilityDependencies();
  const nodeServerApp = createNodeServerApp({
    dbConfig: dbConfigDependencies,
    auth: authDependencies,
    oauth: oauthDependencies,
    utility: utilityDependencies,
    ...createStubBatchADependencies(),
  });
  const mount = express();
  mount.use(express.json());
  mount.use("/api", createHonoBridge(nodeServerApp));
  const server = await startServer(mount);
  try {
    const post = (path: string, body: unknown) =>
      fetch(`${server.baseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const loreEmpty = await post("/api/lore-match-batch", {
      messages: [],
      requests: [],
    });
    assert.equal(loreEmpty.status, 200);
    const loreEmptyBody = await loreEmpty.json();
    assert.ok(Array.isArray(loreEmptyBody.results));

    const loreOverflow = await post("/api/lore-match-batch", {
      messages: new Array(10001).fill({}),
      requests: [],
    });
    assert.equal(loreOverflow.status, 400);
    assert.deepEqual(await loreOverflow.json(), {
      error: "Too many lore scan messages",
    });

    // The resolver rejects non-array inputs with a TypeError, which the
    // guarded runner maps to 400 like the express route did.
    // 리졸버는 배열이 아닌 입력을 TypeError로 거부하고, 가드된 러너는 이를
    // express 라우트처럼 400으로 매핑한다.
    const loreBadShape = await post("/api/lore-resolve", {
      messages: "not-an-array",
      entries: [],
    });
    assert.equal(loreBadShape.status, 400);
    assert.deepEqual(await loreBadShape.json(), {
      error: "messages and entries must be arrays",
    });

    // An unsupported encoding throws before the tokenizer loads, so the
    // guard path runs without pulling the tokenizer into the test.
    // 지원하지 않는 인코딩은 토크나이저가 로드되기 전에 예외를 던지므로,
    // 가드 경로가 토크나이저를 테스트로 끌어오지 않고 실행된다.
    const badEncoding = await post("/api/tokenize-count", {
      texts: ["hi"],
      encoding: "not-a-real-encoding",
    });
    assert.equal(badEncoding.status, 400);
    assert.deepEqual(await badEncoding.json(), {
      error: "Unsupported tokenizer encoding: not-a-real-encoding",
    });

    const indexStatus = await post("/api/vector-index/status", {
      indexId: "idx1",
      revision: "rev-1",
    });
    assert.equal(indexStatus.status, 200);
    assert.deepEqual(await indexStatus.json(), {
      ready: false,
      missingIds: [],
      size: 0,
    });

    const missingSearch = await post("/api/vector-index/search", {
      indexId: "missing-index",
      queries: [[0.1, 0.2]],
    });
    assert.equal(missingSearch.status, 404);
    assert.deepEqual(await missingSearch.json(), {
      error: "Vector index not found",
      code: "vector_index_missing",
    });

    const cacheStats = await fetch(`${server.baseUrl}/api/vector-index/cache`);
    assert.equal(cacheStats.status, 200);
    const cacheBody = await cacheStats.json();
    assert.ok("vector" in cacheBody);
    assert.deepEqual(cacheBody.query, { hits: 0 });

    const cacheCleared = await fetch(`${server.baseUrl}/api/vector-index/cache`, {
      method: "DELETE",
    });
    assert.equal(cacheCleared.status, 200);
    // The vector cache return shape stays unasserted; the stubbed query
    // counter proves the route wiring.
    // vector 캐시의 반환 형태는 단언하지 않으며, 스텁된 쿼리 카운터가 라우트
    // 배선을 증명한다.
    const clearedBody = await cacheCleared.json();
    assert.equal(clearedBody.query, 0);
  } finally {
    await server.close();
  }
});
test("batch-A chain serves system, realtime, push, and postgres-config", async () => {
  const { dependencies: dbConfigDependencies } =
    createStubDbConfigDependencies();
  const { dependencies: authDependencies } = createStubAuthDependencies();
  const { dependencies: oauthDependencies } = createStubOAuthDependencies();
  const { dependencies: utilityDependencies } =
    createStubUtilityDependencies();
  const batchA = createStubBatchADependencies();
  // The realtime hub rejects invalid states with null; the route maps that
  // to the original 400 body.
  // 실시간 허브는 올바르지 않은 상태를 null로 거부하고, 라우트는 이를 원래
  // 400 본문으로 매핑한다.
  batchA.realtime.updateGenerationState = () => null;
  batchA.push.updateSubscription = () => ({
    error: "Invalid subscription payload",
  });
  const nodeServerApp = createNodeServerApp({
    dbConfig: dbConfigDependencies,
    auth: authDependencies,
    oauth: oauthDependencies,
    utility: utilityDependencies,
    ...batchA,
  });
  const mount = express();
  mount.use(express.json());
  mount.use("/api", createHonoBridge(nodeServerApp));
  const server = await startServer(mount);
  try {
    const post = (path: string, body: unknown) =>
      fetch(`${server.baseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const health = await fetch(`${server.baseUrl}/api/health`);
    assert.equal(health.status, 200);
    const healthBody = await health.json();
    assert.equal(healthBody.status, "ok");
    assert.equal(healthBody.storage.status, "unconfigured");

    const capabilities = await fetch(
      `${server.baseUrl}/api/client-capabilities`,
    );
    assert.equal(capabilities.status, 200);
    const capabilitiesBody = await capabilities.json();
    assert.equal(capabilitiesBody.apiVersion, 1);
    assert.equal(capabilitiesBody.features.storageSync, true);

    const emptyCancel = await post("/api/realtime/generation-cancel", {
      chatId: "",
    });
    assert.equal(emptyCancel.status, 400);
    assert.deepEqual(await emptyCancel.json(), { error: "Invalid chat id" });

    const cancel = await post("/api/realtime/generation-cancel", {
      chatId: "chat-1",
    });
    assert.equal(cancel.status, 200);
    assert.deepEqual(await cancel.json(), { success: true, cancelled: false });

    const badState = await post("/api/realtime/generation-state", {
      whatever: true,
    });
    assert.equal(badState.status, 400);
    assert.deepEqual(await badState.json(), {
      error: "Invalid generation state payload",
    });

    const vapid = await fetch(`${server.baseUrl}/api/push/vapid-public-key`);
    assert.equal(vapid.status, 200);
    assert.deepEqual(await vapid.json(), { publicKey: "test-vapid-key" });

    const badSubscription = await post("/api/push/subscriptions", {
      endpoint: "not-valid",
    });
    assert.equal(badSubscription.status, 400);
    assert.deepEqual(await badSubscription.json(), {
      error: "Invalid subscription payload",
    });

    const getConfig = await fetch(`${server.baseUrl}/api/postgres-config`);
    assert.equal(getConfig.status, 200);
    const getConfigBody = await getConfig.json();
    assert.equal(getConfigBody.vendor, "postgres");

    // The manual enabled check throws the payload error, which the route
    // maps to the original 400 body.
    // 수동 enabled 검사가 페이로드 에러를 던지고, 라우트가 이를 원래 400
    // 본문으로 매핑한다.
    const missingEnabled = await post("/api/postgres-config", {});
    assert.equal(missingEnabled.status, 400);
    assert.deepEqual(await missingEnabled.json(), {
      error: "enabled must be a boolean",
      code: "invalid_postgres_configuration",
    });
  } finally {
    await server.close();
  }
});

test("batch-B chain serves charx-export and local-backup jobs", async () => {
  const { dependencies: dbConfigDependencies } =
    createStubDbConfigDependencies();
  const { dependencies: authDependencies } = createStubAuthDependencies();
  const { dependencies: oauthDependencies } = createStubOAuthDependencies();
  const { dependencies: utilityDependencies } =
    createStubUtilityDependencies();
  const batchA = createStubBatchADependencies();
  const nodeServerApp = createNodeServerApp({
    dbConfig: dbConfigDependencies,
    auth: authDependencies,
    oauth: oauthDependencies,
    utility: utilityDependencies,
    ...batchA,
  });
  const mount = express();
  mount.use(express.json());
  mount.use("/api", createHonoBridge(nodeServerApp));
  const server = await startServer(mount);
  try {
    const post = (path: string, body?: unknown) =>
      fetch(`${server.baseUrl}${path}`, {
        method: "POST",
        headers: body === undefined ? {} : { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });

    const emptyManifest = await post("/api/charx-export/jobs", {});
    assert.equal(emptyManifest.status, 400);
    assert.deepEqual(await emptyManifest.json(), {
      error: "Invalid CharX export manifest",
    });

    // Fill the stub job map to the cap; the next creation is rejected.
    // 스텁 작업 맵을 상한까지 채우고, 다음 생성이 거부된다.
    for (let i = 0; i < batchA.charxExport.maxJobs; i++) {
      batchA.charxExport.jobs.set(`job-${i}`, {
        body: null,
        status: "pending",
        error: null,
        completion: Promise.resolve(),
        resolveCompletion: null,
        expiresAt: Date.now() + 60_000,
      });
    }
    const tooMany = await post("/api/charx-export/jobs", {
      entries: [{ name: "c.json", dataBase64: "aGk=" }],
    });
    assert.equal(tooMany.status, 429);
    assert.deepEqual(await tooMany.json(), {
      error: "Too many pending CharX exports",
    });
    batchA.charxExport.jobs.clear();

    const missingStatus = await fetch(
      `${server.baseUrl}/api/charx-export/jobs/missing`,
    );
    assert.equal(missingStatus.status, 404);
    const missingDownload = await fetch(
      `${server.baseUrl}/api/charx-export/missing`,
    );
    assert.equal(missingDownload.status, 404);

    const importJob = await post("/api/local-backup/import/jobs");
    assert.equal(importJob.status, 200);
    assert.deepEqual(await importJob.json(), { id: "import-job-1" });

    const importProgress = await fetch(
      `${server.baseUrl}/api/local-backup/import/jobs/job-1/progress`,
    );
    assert.equal(importProgress.status, 200);
    assert.deepEqual(await importProgress.json(), { status: "running" });

    const badContentType = await fetch(
      `${server.baseUrl}/api/local-backup/import/jobs/job-1/file`,
      {
        method: "PUT",
        headers: { "content-type": "text/plain" },
        body: "not-octet-stream",
      },
    );
    assert.equal(badContentType.status, 415);
    assert.deepEqual(await badContentType.json(), {
      error: "Content-Type must be application/octet-stream",
      code: "invalid_content_type",
    });

    const cancelled = await fetch(
      `${server.baseUrl}/api/local-backup/import/jobs/job-1`,
      { method: "DELETE" },
    );
    assert.equal(cancelled.status, 204);

    const exportJob = await post("/api/local-backup/export/jobs");
    assert.equal(exportJob.status, 200);
    assert.deepEqual(await exportJob.json(), { id: "export-job-1" });

    const exportProgress = await fetch(
      `${server.baseUrl}/api/local-backup/export/jobs/job-1/progress`,
    );
    assert.equal(exportProgress.status, 200);
    assert.deepEqual(await exportProgress.json(), { status: "running" });
  } finally {
    await server.close();
  }
});

test("storage-sync chain serves hono routes through the bridge", async () => {
  const { dependencies: dbConfigDependencies } =
    createStubDbConfigDependencies();
  const { dependencies: authDependencies } = createStubAuthDependencies();
  const { dependencies: oauthDependencies } = createStubOAuthDependencies();
  const { dependencies: utilityDependencies } =
    createStubUtilityDependencies();
  const batchA = createStubBatchADependencies();
  const nodeServerApp = createNodeServerApp({
    dbConfig: dbConfigDependencies,
    auth: authDependencies,
    oauth: oauthDependencies,
    utility: utilityDependencies,
    ...batchA,
  });
  const mount = express();
  mount.use(express.json());
  mount.use("/api", createHonoBridge(nodeServerApp));
  const server = await startServer(mount);
  try {
    const summary = await fetch(`${server.baseUrl}/api/storage-sync/summary`);
    assert.equal(summary.status, 200);
    assert.deepEqual(await summary.json(), { revision: 1 });

    const createSession = await fetch(`${server.baseUrl}/api/storage-sync/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ direction: "push", expectedRevision: 1 }),
    });
    assert.equal(createSession.status, 201);
    const sessionBody = await createSession.json();
    assert.equal(sessionBody.id, "session-1");
    assert.equal(sessionBody.direction, "push");

    const missingSession = await fetch(
      `${server.baseUrl}/api/storage-sync/sessions/missing`,
    );
    assert.equal(missingSession.status, 404);

    const getSession = await fetch(
      `${server.baseUrl}/api/storage-sync/sessions/session-1`,
    );
    assert.equal(getSession.status, 200);
    assert.deepEqual(await getSession.json(), {
      id: "session-1",
      status: "active",
    });

    const badContentType = await fetch(
      `${server.baseUrl}/api/storage-sync/sessions/session-1/assets/asset-1`,
      {
        method: "PUT",
        headers: { "content-type": "text/plain" },
        body: "not-octet-stream",
      },
    );
    assert.equal(badContentType.status, 415);

    // The raw chunk travels through the bridge untouched, like the express
    // chunk parser consumed it.
    // 원본 청크는 express 청크 파서가 소비하던 것과 동일하게 브리지를
    // 통과한다.
    const chunk = await fetch(
      `${server.baseUrl}/api/storage-sync/sessions/session-1/assets/asset-1?offset=0`,
      {
        method: "PUT",
        headers: { "content-type": "application/octet-stream" },
        body: Buffer.from([1, 2, 3, 4]),
      },
    );
    assert.equal(chunk.status, 200);
    assert.deepEqual(await chunk.json(), {
      id: "asset-1",
      offset: 0,
      state: "uploading",
      status: "active",
    });

    const deleted = await fetch(
      `${server.baseUrl}/api/storage-sync/sessions/session-1`,
      { method: "DELETE" },
    );
    assert.equal(deleted.status, 204);
  } finally {
    await server.close();
  }
});

test("database-stream chain serves hono routes through the bridge", async () => {
  const { dependencies: dbConfigDependencies } =
    createStubDbConfigDependencies();
  const { dependencies: authDependencies } = createStubAuthDependencies();
  const { dependencies: oauthDependencies } = createStubOAuthDependencies();
  const { dependencies: utilityDependencies } =
    createStubUtilityDependencies();
  const batchA = createStubBatchADependencies();
  const nodeServerApp = createNodeServerApp({
    dbConfig: dbConfigDependencies,
    auth: authDependencies,
    oauth: oauthDependencies,
    utility: utilityDependencies,
    ...batchA,
  });
  const mount = express();
  mount.use(express.json());
  mount.use("/api", createHonoBridge(nodeServerApp));
  const server = await startServer(mount);
  try {
    const created = await fetch(
      `${server.baseUrl}/api/local-backup/database-stream/sessions`,
      { method: "POST" },
    );
    assert.equal(created.status, 200);
    assert.deepEqual(await created.json(), { sessionId: "db-stream-1" });

    const records = await fetch(
      `${server.baseUrl}/api/local-backup/database-stream/sessions/db-stream-1/records`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ fragmentIndex: 0, records: [{ type: "row" }] }),
      },
    );
    assert.equal(records.status, 200);
    assert.deepEqual(await records.json(), { appended: 2 });

    const finalized = await fetch(
      `${server.baseUrl}/api/local-backup/database-stream/sessions/db-stream-1/finalize`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ manifest: { recordCount: 1 } }),
      },
    );
    assert.equal(finalized.status, 200);
    assert.deepEqual(await finalized.json(), {
      status: "completed",
      revision: 3,
    });

    const cleaned = await fetch(
      `${server.baseUrl}/api/local-backup/database-stream/sessions/db-stream-1`,
      { method: "DELETE" },
    );
    assert.equal(cleaned.status, 204);
  } finally {
    await server.close();
  }
});

test("asset chain serves hono routes through the bridge", async () => {
  const { dependencies: dbConfigDependencies } =
    createStubDbConfigDependencies();
  const { dependencies: authDependencies } = createStubAuthDependencies();
  const { dependencies: oauthDependencies } = createStubOAuthDependencies();
  const { dependencies: utilityDependencies } =
    createStubUtilityDependencies();
  const batchA = createStubBatchADependencies();
  // A migration while an import is active is rejected with 409.
  // 가져오기 활성 중 마이그레이션은 409로 거부된다.
  batchA.asset.hasActiveImports = () => true;
  const nodeServerApp = createNodeServerApp({
    dbConfig: dbConfigDependencies,
    auth: authDependencies,
    oauth: oauthDependencies,
    utility: utilityDependencies,
    ...batchA,
  });
  const mount = express();
  mount.use(express.json());
  mount.use("/api", createHonoBridge(nodeServerApp));
  const server = await startServer(mount);
  try {
    const config = await fetch(`${server.baseUrl}/api/s3-config`);
    assert.equal(config.status, 200);
    assert.deepEqual(await config.json(), { storageType: "fs" });

    const blockedConfig = await fetch(`${server.baseUrl}/api/s3-config`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(blockedConfig.status, 409);
    assert.deepEqual(await blockedConfig.json(), {
      error: "Asset storage cannot change during a local backup import",
      code: "local_backup_import_active",
    });

    const stats = await fetch(`${server.baseUrl}/api/s3-stats`);
    assert.equal(stats.status, 200);
    assert.deepEqual(await stats.json(), { files: 0 });

    const details = await fetch(
      `${server.baseUrl}/api/s3-asset-details?target=fs`,
    );
    assert.equal(details.status, 200);
    assert.deepEqual(await details.json(), {
      assets: [],
      listSource: "storage",
    });

    const list = await fetch(`${server.baseUrl}/api/list?prefix=assets/`);
    assert.equal(list.status, 200);
    assert.deepEqual(await list.json(), {
      success: true,
      content: ["assets/a.png"],
      source: "storage",
    });

    // The active storage is "fs", so the resync route rejects with 400.
    // 활성 저장소가 "fs"이므로 resync 라우트는 400으로 거부한다.
    const resync = await fetch(`${server.baseUrl}/api/asset-catalog/resync`, {
      method: "POST",
    });
    assert.equal(resync.status, 400);
    assert.deepEqual(await resync.json(), {
      error: "S3 storage is not active",
      code: "s3_not_active",
    });

    const migrate = await fetch(`${server.baseUrl}/api/s3-migrate`, {
      method: "POST",
    });
    assert.equal(migrate.status, 400);
    assert.deepEqual(await migrate.json(), {
      error: "Remote storage (S3 or Azure SQL) is not currently active.",
    });

    const writeNoPath = await fetch(`${server.baseUrl}/api/write`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: "data",
    });
    assert.equal(writeNoPath.status, 400);
    assert.deepEqual(await writeNoPath.json(), {
      error: "File path required",
    });
  } finally {
    await server.close();
  }
});

test("bulk chain serves hono routes through the bridge", async () => {
  const { dependencies: dbConfigDependencies } =
    createStubDbConfigDependencies();
  const { dependencies: authDependencies } = createStubAuthDependencies();
  const { dependencies: oauthDependencies } = createStubOAuthDependencies();
  const { dependencies: utilityDependencies } =
    createStubUtilityDependencies();
  const batchA = createStubBatchADependencies();
  batchA.bulk.getStorage = () => ({
    type: "fs",
    list: async () => ["assets/a.png"],
    read: async () => ({ exists: false }),
  });
  const nodeServerApp = createNodeServerApp({
    dbConfig: dbConfigDependencies,
    auth: authDependencies,
    oauth: oauthDependencies,
    utility: utilityDependencies,
    ...batchA,
  });
  const mount = express();
  mount.use(express.json());
  mount.use("/api", createHonoBridge(nodeServerApp));
  const server = await startServer(mount);
  try {
    // Neither filePaths nor prefix given: 400 with the original message.
    // filePaths도 prefix도 없으면: 원래 메시지로 400.
    const noPaths = await fetch(`${server.baseUrl}/api/read-bulk`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(noPaths.status, 400);
    assert.deepEqual(await noPaths.json(), {
      error: "filePaths isn't an array and prefix is missing.",
    });

    // The prefix path lists the stub storage and streams an empty packet
    // set because the stubbed asset does not exist.
    // prefix 경로는 스텁 저장소를 목록화하고, 스텁 자산이 존재하지 않아
    // 빈 패킷 세트를 스트리밍한다.
    const prefixRead = await fetch(`${server.baseUrl}/api/read-bulk`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prefix: "assets/" }),
    });
    assert.equal(prefixRead.status, 200);
    assert.equal(
      prefixRead.headers.get("x-risu-total-files"),
      "1",
    );
    assert.equal(
      prefixRead.headers.get("x-risu-asset-list-source"),
      "storage",
    );
    assert.equal((await prefixRead.arrayBuffer()).byteLength, 0);

    const badContentType = await fetch(`${server.baseUrl}/api/write-bulk`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(badContentType.status, 415);
    assert.deepEqual(await badContentType.json(), {
      error: "Content-Type must be application/x-risu-bulk",
    });

    // An empty body with the right content type is a valid zero-file
    // write, exactly like the express handler accepted it.
    // 올바른 content-type로 빈 본문은 express 핸들러가 받아들였던 것과
    // 동일하게 유효한 0개 파일 쓰기이다.
    const emptyWrite = await fetch(`${server.baseUrl}/api/write-bulk`, {
      method: "POST",
      headers: { "content-type": "application/x-risu-bulk" },
      body: "",
    });
    assert.equal(emptyWrite.status, 200);
    assert.deepEqual(await emptyWrite.json(), {
      success: true,
      written: 0,
    });

    // A truncated header packet leaves pending bytes at the end, which is
    // an incomplete packet with status 400.
    // 절단된 헤더 패킷은 끝에 대기 중인 바이트를 남기며, 이는 400 상태의
    // 미완성 패킷이다.
    const truncated = await fetch(`${server.baseUrl}/api/write-bulk`, {
      method: "POST",
      headers: { "content-type": "application/x-risu-bulk" },
      body: Buffer.from([0x01, 0x00, 0x00, 0x00, 0x01]),
    });
    assert.equal(truncated.status, 400);
    assert.deepEqual(await truncated.json(), {
      error: "Bulk write request ended with an incomplete packet",
    });
  } finally {
    await server.close();
  }
});

test("sse events and root index serve through the bridge", async () => {
  const { dependencies: dbConfigDependencies } =
    createStubDbConfigDependencies();
  const { dependencies: authDependencies } = createStubAuthDependencies();
  const { dependencies: oauthDependencies } = createStubOAuthDependencies();
  const { dependencies: utilityDependencies } =
    createStubUtilityDependencies();
  const batchA = createStubBatchADependencies();
  // The stub hub writes one event and ends, like a short-lived SSE stream.
  // 스텁 허브는 하나의 이벤트를 쓰고 종료하며, 짧은 수명 SSE 스트림과 같다.
  batchA.realtime.connectEvents = (_req, res) => {
    res.write("data: hello\n\n");
    res.end();
  };
  const nodeServerApp = createNodeServerApp({
    dbConfig: dbConfigDependencies,
    auth: authDependencies,
    oauth: oauthDependencies,
    utility: utilityDependencies,
    ...batchA,
  });
  const mount = express();
  mount.use(express.json());
  mount.use("/api", createHonoBridge(nodeServerApp));
  // The root index mounts exactly like the server restricts it: only the
  // bare root path goes to the Hono app.
  // 루트 인덱스는 서버가 제한하는 방식 그대로 마운트된다: 알맹이 루트 경로만
  // Hono 앱으로 간다.
  const rootBridge = createHonoBridge(nodeServerApp);
  mount.use((req, res, next) => {
    if (req.path !== "/" && req.path !== "") return next();
    return rootBridge(req, res, next);
  });
  const server = await startServer(mount);
  try {
    const events = await fetch(`${server.baseUrl}/api/realtime/events`);
    assert.equal(events.status, 200);
    assert.equal(
      events.headers.get("content-type")?.includes("text/plain") ?? true,
      true,
    );
    assert.equal(await events.text(), "data: hello\n\n");

    const index = await fetch(`${server.baseUrl}/`);
    assert.equal(index.status, 200);
    assert.match(index.headers.get("content-type") ?? "", /text\/html/);
    const html = await index.text();
    assert.ok(html.includes("__NODE__"));
  } finally {
    await server.close();
  }
});

test("proxy chain serves hono routes through the bridge", async () => {
  const { dependencies: dbConfigDependencies } =
    createStubDbConfigDependencies();
  const { dependencies: authDependencies } = createStubAuthDependencies();
  const { dependencies: oauthDependencies } = createStubOAuthDependencies();
  const { dependencies: utilityDependencies } =
    createStubUtilityDependencies();
  const batchA = createStubBatchADependencies();
  const nodeServerApp = createNodeServerApp({
    dbConfig: dbConfigDependencies,
    auth: authDependencies,
    oauth: oauthDependencies,
    utility: utilityDependencies,
    ...batchA,
  });
  const mount = express();
  mount.use(express.json());
  // The proxy paths live outside /api; the bridge mounts mirror the
  // server's express mounts. Express use() matching is segment-boundary
  // aware, so each path family mounts separately.
  // 프록시 경로는 /api 밖에 있다; 브리지 마운트는 서버의 express 마운트를
  // 미러링한다. express use() 매칭은 세그먼트 경계를 인정하므로 각 경로
  // 그룹을 따로 마운트한다.
  mount.use("/proxy", createHonoBridge(nodeServerApp));
  mount.use("/proxy-stream-jobs", createHonoBridge(nodeServerApp));
  mount.use("/hub-proxy", createHonoBridge(nodeServerApp));
  const server = await startServer(mount);
  try {
    const post = (path: string, body: unknown) =>
      fetch(`${server.baseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const badUrl = await post("/proxy-stream-jobs", { url: "" });
    assert.equal(badUrl.status, 400);
    assert.deepEqual(await badUrl.json(), {
      error:
        "Invalid target URL. Only local/private network http(s) endpoints are allowed.",
    });

    const badMethod = await post("/proxy-stream-jobs", {
      url: "http://127.0.0.1:9/",
      method: "FETCH",
    });
    assert.equal(badMethod.status, 400);
    assert.deepEqual(await badMethod.json(), { error: "Invalid method" });

    const job = await post("/proxy-stream-jobs", {
      url: "http://127.0.0.1:9/",
      method: "GET",
    });
    assert.equal(job.status, 200);
    assert.deepEqual(await job.json(), { jobId: "job-1", heartbeatSec: 15 });

    const missingDelete = await fetch(
      `${server.baseUrl}/proxy-stream-jobs/missing`,
      { method: "DELETE" },
    );
    assert.equal(missingDelete.status, 200);
    assert.deepEqual(await missingDelete.json(), { success: true });

    const deleteJob = await fetch(`${server.baseUrl}/proxy-stream-jobs/job-1`, {
      method: "DELETE",
    });
    assert.equal(deleteJob.status, 200);
    assert.deepEqual(await deleteJob.json(), { success: true });
  } finally {
    await server.close();
  }
});
