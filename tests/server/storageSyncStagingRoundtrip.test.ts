import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { preflightStorageSyncFinalize } from "../../backend/runtimes/node/sync/storageSyncFinalize.ts";
import { StorageSyncSqlStagingStore } from "../../backend/runtimes/node/sync/storageSyncSqlStaging.ts";
import {
  StorageSyncStagingStore,
  type AssetStagingSession,
} from "../../backend/runtimes/node/sync/storageSyncStaging.ts";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "risu-sync-staging-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("storage sync staging hydration and finalize preflight", () => {
  it("hydrates persisted asset and SQL staging plans without rejecting persisted metadata fields", async () => {
    const root = createTempDir();
    const assetStore = new StorageSyncStagingStore(root);
    const sqlStore = new StorageSyncSqlStagingStore(root);
    const sessionId = "sync-session-roundtrip-1";

    const emptyPayload = Buffer.alloc(0);
    const emptyDigest = crypto
      .createHash("sha256")
      .update(emptyPayload)
      .digest("hex");

    const initialAssetSession: AssetStagingSession = {
      id: sessionId,
      role: "target",
      status: "created",
    };
    const plannedAssets = await assetStore.planAssets(
      initialAssetSession,
      [{ key: "assets/empty.bin", size: 0, sha256: emptyDigest }],
      { read: () => Promise.resolve({ exists: false }) },
    );
    expect(plannedAssets.status).toBe("assets-ready");
    expect(plannedAssets.assets).toHaveLength(1);

    const resumedAssetSession: AssetStagingSession = {
      id: sessionId,
      role: "target",
      status: "created",
    };
    const hydratedAssets = await assetStore.hydrateSession(resumedAssetSession);
    expect(hydratedAssets).toBe(true);
    expect(resumedAssetSession.status).toBe("assets-ready");
    expect(Object.values(resumedAssetSession.assets ?? {})).toHaveLength(1);

    const sqlSession = {
      id: sessionId,
      role: "target" as const,
      status: "assets-ready",
      assets: resumedAssetSession.assets,
    };
    const plannedSql = await sqlStore.plan(sqlSession, {
      formatVersion: 1,
      size: 0,
      recordCount: 0,
      sha256: emptyDigest,
    });
    expect(plannedSql.state).toBe("ready");

    const resumedSqlSession = {
      id: sessionId,
      role: "target" as const,
      status: "assets-ready",
      assets: resumedAssetSession.assets,
    };
    const hydratedSql = await sqlStore.hydrateSession(resumedSqlSession);
    expect(hydratedSql).toBe(true);
    expect(resumedSqlSession.status).toBe("sql-ready");
  });

  it("accepts SerializedAssetPlan from StorageSyncStagingStore.getPlan during finalize preflight", async () => {
    const root = createTempDir();
    const assetStore = new StorageSyncStagingStore(root);
    const sessionId = "sync-session-preflight-1";
    const emptyDigest = crypto
      .createHash("sha256")
      .update(Buffer.alloc(0))
      .digest("hex");

    const stagingSession: AssetStagingSession = {
      id: sessionId,
      role: "target",
      status: "created",
    };
    await assetStore.planAssets(
      stagingSession,
      [{ key: "assets/empty.bin", size: 0, sha256: emptyDigest }],
      { read: () => Promise.resolve({ exists: false }) },
    );

    const summary = {
      protocolVersion: 1 as const,
      supportsPluginRecords: true,
      revision: 3,
      initialized: true,
      records: {
        settings: 0,
        characters: 0,
        chats: 0,
        messages: 0,
        total: 0,
      },
      assets: { count: 0, sizeBytes: 0 },
    };

    const preflight = await preflightStorageSyncFinalize({
      session: {
        id: sessionId,
        role: "target",
        direction: "local-to-remote",
        status: "sql-ready",
        serverRevision: 3,
        peerRevision: 7,
        summary,
      },
      assetStaging: {
        getPlan: () => assetStore.getPlan(stagingSession),
        verifySkippedAssets: () => Promise.resolve({ verifiedCount: 0 }),
        applyReadyAssets: () => Promise.resolve({ applied: 1 }),
      },
      sqlStaging: {
        validate: () =>
          Promise.resolve({
            recordCount: 0,
            sourceRevision: 7,
            counts: {},
          }),
      },
      sqlStorage: {
        getStorageSyncSummary: () =>
          Promise.resolve({
            revision: 3,
            initialized: true,
            records: summary.records,
          }),
      },
      assetStorage: {
        getStats: () =>
          Promise.resolve({ totalObjects: 0, totalSizeBytes: 0 }),
      },
    });

    expect(preflight.status).toBe("ready");
    expect(preflight.targetRevision).toBe(3);
    expect(preflight.sourceRevision).toBe(7);
  });
});
