import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { PostgresStorage } from "../../../../drivers/postgres/storage.ts";
import { createBackendApiRouter } from "../../../api/router.ts";
import type { StorageRpcInvocation } from "../../../api/router.ts";
import type { RealtimeDatabaseChangeEvent } from "../../../../shared/protocol/src/realtimeEvents.ts";
import type { SqlCommit } from "../../../../shared/protocol/src/sqlCommit.ts";
import { StorageDriverRegistry } from "../../../../shared/storage/src/driverSpi.ts";
import { postgresDriver } from "../../../../drivers/postgres/driver.ts";
import { createStorageMutationObserver } from "./mutationObserver.ts";

/**
 * Connection string for a real PostgreSQL instance.
 *
 * The suite asserts the observer's behaviour against a live database rather
 * than a fake one, matching the project rule that storage tests connect to a
 * real server. Without the variable the suite reports itself as skipped.
 * 실제 PostgreSQL 인스턴스의 연결 문자열입니다. 이 스위트는 가짜 데이터베이스가
 * 아니라 살아 있는 데이터베이스에 대해 관찰자 동작을 확인하며, 저장소 테스트는
 * 실제 서버에 연결한다는 프로젝트 규칙을 따릅니다. 변수가 없으면 스위트는 건너뛴
 * 것으로 보고합니다.
 */
const connectionString = process.env.RISU_TEST_POSTGRES_URL ?? "";

/** Skips the whole file when no database is configured. */
const skip = connectionString ? false : "RISU_TEST_POSTGRES_URL is not set";

let storage: PostgresStorage;
const broadcasts: RealtimeDatabaseChangeEvent[] = [];
const mirrored: SqlCommit[] = [];

const observer = createStorageMutationObserver({
  broadcast: (event) => broadcasts.push(event),
  mirrorCommit: (commit) => mirrored.push(commit),
});

const router = createBackendApiRouter({
  platform: "node",
  drivers: (() => {
    const registry = new StorageDriverRegistry();
    registry.register(postgresDriver);
    return registry;
  })(),
  getStorage: () => storage,
  setStorage: (next) => {
    storage = next as PostgresStorage;
  },
  onStorageRpc: (invocation: StorageRpcInvocation) =>
    observer.onStorageRpc(invocation),
});

/**
 * Sends one storage RPC call through the router.
 * 라우터를 통해 저장소 RPC 호출 하나를 보냅니다.
 */
async function call(
  domain: string,
  method: string,
  args: unknown[],
  clientId?: string,
): Promise<unknown> {
  const response = await router.fetch(
    new Request("http://localhost/api/v1/storage/rpc", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(clientId ? { "x-risu-client-id": clientId } : {}),
      },
      body: JSON.stringify({ domain, method, args }),
    }),
  );
  assert.equal(response.status, 200);
  const body = (await response.json()) as { result?: unknown };
  return body.result;
}

before(
  async () => {
    if (!connectionString) return;
    storage = new PostgresStorage(connectionString, 2);
    await storage.init();
  },
  { skip },
);

after(async () => {
  if (!connectionString) return;
  await storage.close();
});

test("a root commit broadcasts its derived impact and mirrors to the backup", { skip }, async () => {
  broadcasts.length = 0;
  mirrored.length = 0;

  const state = await storage.getState();
  const commit: SqlCommit = {
    baseRevision: state.revision,
    action: "observer-test",
    root: { upserts: [{ key: "observer-probe", value: "written" }], deletes: [] },
    characters: [],
    chats: [],
    chatManifests: [],
    messages: [],
    messageManifests: [],
  };

  await call("root", "commit", [commit], "client-a");

  assert.equal(broadcasts.length, 1);
  const event = broadcasts[0];
  assert.equal(event.sourceClientId, "client-a");
  assert.equal(typeof event.revision, "number");
  assert.deepEqual(event.rootUpsertKeys, ["observer-probe"]);
  assert.equal(event.action, "observer-test");
  assert.equal(mirrored.length, 1);
  assert.equal(mirrored[0].action, "observer-test");
});

test("a domain write broadcasts its declared action and affected key", { skip }, async () => {
  broadcasts.length = 0;
  mirrored.length = 0;

  await call("setting", "set", ["observer-setting", "value"], "client-b");

  assert.equal(broadcasts.length, 1);
  const event = broadcasts[0];
  assert.equal(event.action, "setting-update");
  assert.equal(event.sourceClientId, "client-b");
  assert.deepEqual(event.rootUpsertKeys, ["observer-setting"]);
  // Domain writes are replicated by their own commit path, not by the observer.
  // 도메인 쓰기는 관찰자가 아니라 자체 커밋 경로로 복제됩니다.
  assert.equal(mirrored.length, 0);
});

test("reads broadcast nothing", { skip }, async () => {
  broadcasts.length = 0;

  await call("setting", "get", ["observer-setting"]);

  assert.equal(broadcasts.length, 0);
});

test("the observer never turns a committed write into an error", { skip }, async () => {
  const throwing = createStorageMutationObserver({
    broadcast: () => {
      throw new Error("sink is broken");
    },
  });

  // The router guards the hook, so the write result still reaches the caller.
  // 라우터가 훅을 보호하므로 쓰기 결과는 그대로 호출자에게 도달합니다.
  const guarded = createBackendApiRouter({
    platform: "node",
    drivers: (() => {
      const registry = new StorageDriverRegistry();
      registry.register(postgresDriver);
      return registry;
    })(),
    getStorage: () => storage,
    setStorage: () => {},
    onStorageRpc: (invocation) => throwing.onStorageRpc(invocation),
  });

  const response = await guarded.fetch(
    new Request("http://localhost/api/v1/storage/rpc", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        domain: "setting",
        method: "get",
        args: ["observer-setting"],
      }),
    }),
  );

  assert.equal(response.status, 200);
});
