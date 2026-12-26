// @vitest-environment node

import { describe, expect, test } from "vitest";
import type { ISqliteExecutor } from "../../../drivers/sqlite/adapters/executor.ts";
import { createNodeSqliteExecutor } from "../../../drivers/sqlite/adapters/nodeAdapter.ts";
import { SqliteStorage } from "../../../drivers/sqlite/storage.ts";

interface ConcurrencyMetrics {
  activeQueries: number;
  maxConcurrentQueries: number;
  activeTransactions: number;
  maxConcurrentTransactions: number;
  rootReadsDuringTransaction: number;
}

/**
 * Wraps a real SQLite executor to observe query and transaction concurrency
 * without mocking any database behavior.
 * 데이터베이스 동작을 목으로 대체하지 않고 실제 SQLite 실행기의 쿼리·트랜잭션
 * 동시성을 관측하기 위해 감싼다.
 *
 * @param inner - Real SQLite executor. 실제 SQLite 실행기.
 * @param metrics - Mutable concurrency metrics. 기록할 동시성 지표.
 * @returns Instrumented executor delegating all SQL to `inner`. 모든 SQL을 `inner`에 위임하는 계측 실행기.
 */
function instrumentExecutor(
  inner: ISqliteExecutor,
  metrics: ConcurrencyMetrics,
): ISqliteExecutor {
  const wrapQuery = (
    target: ISqliteExecutor,
    isTransactionScope: boolean,
  ): ISqliteExecutor["query"] => async (sql, params) => {
    if (!isTransactionScope && metrics.activeTransactions > 0) {
      metrics.rootReadsDuringTransaction += 1;
    }
    metrics.activeQueries += 1;
    if (metrics.activeQueries > metrics.maxConcurrentQueries) {
      metrics.maxConcurrentQueries = metrics.activeQueries;
    }
    try {
      await Promise.resolve();
      return await target.query(sql, params);
    } finally {
      metrics.activeQueries -= 1;
    }
  };

  return {
    query: wrapQuery(inner, false),
    execute: (sql, params) => inner.execute(sql, params),
    execBatch: (sql) => inner.execBatch(sql),
    transaction: (fn) =>
      inner.transaction(async (tx) => {
        metrics.activeTransactions += 1;
        if (metrics.activeTransactions > metrics.maxConcurrentTransactions) {
          metrics.maxConcurrentTransactions = metrics.activeTransactions;
        }
        const wrappedTx: ISqliteExecutor = {
          ...tx,
          query: wrapQuery(tx, true),
        };
        try {
          return await fn(wrappedTx);
        } finally {
          metrics.activeTransactions -= 1;
        }
      }),
    close: () => inner.close(),
  };
}

describe("SqliteExecutorDriver connection mutex and sequential snapshot", () => {
  test("serializes concurrent transactions and reads without nested-transaction errors", async () => {
    const metrics: ConcurrencyMetrics = {
      activeQueries: 0,
      maxConcurrentQueries: 0,
      activeTransactions: 0,
      maxConcurrentTransactions: 0,
      rootReadsDuringTransaction: 0,
    };
    const storage = new SqliteStorage(
      instrumentExecutor(createNodeSqliteExecutor(":memory:"), metrics),
      "node-sqlite",
    );
    await storage.init();

    try {
      const char = await storage.character.create("Alice");
      await storage.plugin.upsert({
        id: "plugin-1",
        position: 0,
        name: "Alpha",
        displayName: "Alpha Plugin",
        version: "3.0",
        enabled: true,
        arguments: {},
        realArg: {},
        argMeta: {},
        customLink: [],
        versionOfPlugin: "1.0.0",
        updateURL: "",
        allowedIPC: [],
      });
      await storage.plugin.script.upsert({
        pluginId: "plugin-1",
        script: "Risuai.log('alpha');",
      });

      metrics.maxConcurrentQueries = 0;
      metrics.maxConcurrentTransactions = 0;
      metrics.rootReadsDuringTransaction = 0;

      const [snapshot, plugins, writeA, writeB] = await Promise.all([
        storage.exportSnapshot(),
        storage.plugin.loadAll(),
        storage.pluginCustomStorage.set("k1", "v1"),
        storage.pluginCustomStorage.set("k2", "v2"),
      ]);

      void writeA;
      void writeB;
      expect(snapshot?.database?.characters?.length).toBe(1);
      expect(snapshot?.database?.characters?.[0]?.chaId).toBe(char.id);
      expect(plugins.map((p) => p.name)).toEqual(["Alpha"]);
      expect(await storage.pluginCustomStorage.get("k1")).toBe("v1");
      expect(await storage.pluginCustomStorage.get("k2")).toBe("v2");
      expect(metrics.maxConcurrentTransactions).toBe(1);
      expect(metrics.maxConcurrentQueries).toBe(1);
      expect(metrics.rootReadsDuringTransaction).toBe(0);
    } finally {
      await storage.close();
    }
  });
});
