// @vitest-environment node
import { expect, it } from "vitest";
import type { RestoreRecord } from "../../shared/protocol/domain/restoreRecord.ts";
import { describeSqlStorage, withSqlStorage } from "./helpers/storageDrivers.ts";

const DANGLING_GRAPH_RECORDS: RestoreRecord[] = [
  { type: "meta", formatVersion: 1, revision: 1 },
  {
    type: "character",
    position: 0,
    id: "char-1",
    data: { type: "character", name: "Alice" },
  },
  {
    type: "chat",
    characterId: "char-1",
    position: 0,
    id: "chat-1",
    data: { name: "Chat 1" },
  },
  {
    type: "message",
    chatId: "chat-1",
    id: "msg-1",
    position: 0,
    originBranchId: "root",
    data: { role: "user", data: "first" },
  },
  {
    type: "message",
    chatId: "chat-1",
    id: "msg-2",
    position: 1,
    parentMessageId: "missing-parent",
    originBranchId: "missing-branch",
    data: { role: "char", data: "second" },
  },
  {
    type: "branch",
    chatId: "chat-1",
    data: {
      id: "root",
      chatId: "chat-1",
      reason: "root",
      headMessageId: "missing-head",
      createdAt: 1,
    },
  },
  {
    type: "branch",
    chatId: "chat-1",
    data: {
      id: "fork-1",
      chatId: "chat-1",
      parentBranchId: "root",
      forkMessageId: "msg-1",
      headMessageId: "missing-fork-head",
      reason: "manual",
      createdAt: 2,
    },
  },
  {
    type: "branch",
    chatId: "chat-1",
    data: {
      id: "orphan-fork",
      chatId: "chat-1",
      parentBranchId: "missing-parent-branch",
      forkMessageId: "missing-fork-msg",
      headMessageId: "missing-head-2",
      reason: "reroll",
      createdAt: 3,
    },
  },
  {
    type: "active-branch",
    chatId: "chat-1",
    branchId: "missing-active-branch",
  },
];

const EMPTY_CHAT_GRAPH_RECORDS: RestoreRecord[] = [
  { type: "meta", formatVersion: 1, revision: 1 },
  {
    type: "character",
    position: 0,
    id: "char-empty",
    data: { type: "character", name: "Empty" },
  },
  {
    type: "chat",
    characterId: "char-empty",
    position: 0,
    id: "chat-empty",
    data: { name: "Cold Chat" },
  },
  {
    type: "branch",
    chatId: "chat-empty",
    data: {
      id: "root",
      chatId: "chat-empty",
      reason: "root",
      headMessageId: "archived-only-msg",
      createdAt: 1,
    },
  },
  { type: "active-branch", chatId: "chat-empty", branchId: "root" },
];

describeSqlStorage("restore branch graph referential integrity", (driver) => {
  it("repairs dangling head, fork, parent, and active branch references without FK violations", async () => {
    await withSqlStorage(driver, async (storage) => {
      await storage.restore.begin({
        sourceRevision: 1,
        recordCount: DANGLING_GRAPH_RECORDS.length,
      });
      await storage.restore.append(DANGLING_GRAPH_RECORDS);
      await storage.restore.apply();

      const graph = await storage.branch.graph("chat-1");
      expect(graph.activeBranchId).toBe("root");
      const byId = new Map(graph.branches.map((branch) => [branch.id, branch]));
      expect(byId.get("root")?.headMessageId).toBe("msg-2");
      expect(byId.get("fork-1")?.forkMessageId).toBe("msg-1");
      expect(byId.get("fork-1")?.headMessageId).toBe("msg-1");
      expect(byId.get("orphan-fork")?.parentBranchId).toBeUndefined();
      expect(byId.get("orphan-fork")?.forkMessageId).toBeUndefined();
      expect(byId.get("orphan-fork")?.headMessageId).toBe("msg-2");

      const linksById = new Map(graph.links.map((link) => [link.messageId, link]));
      expect(linksById.get("msg-2")?.parentMessageId).toBeUndefined();
      expect(linksById.get("msg-2")?.originBranchId).toBe("root");
    }, "restore-branch-integrity-");
  });

  it("clears dangling headMessageId to null when a chat has no persisted messages", async () => {
    await withSqlStorage(driver, async (storage) => {
      await storage.restore.begin({
        sourceRevision: 1,
        recordCount: EMPTY_CHAT_GRAPH_RECORDS.length,
      });
      await storage.restore.append(EMPTY_CHAT_GRAPH_RECORDS);
      await storage.restore.apply();

      const graph = await storage.branch.graph("chat-empty");
      expect(graph.branches).toHaveLength(1);
      expect(graph.branches[0]?.headMessageId).toBeUndefined();
      expect(graph.activeBranchId).toBe("root");
    }, "restore-empty-chat-branch-");
  });
});
