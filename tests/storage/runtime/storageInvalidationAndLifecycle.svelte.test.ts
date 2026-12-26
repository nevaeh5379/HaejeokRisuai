import { flushSync } from "svelte";
import { describe, expect, test } from "vitest";
import type { ChatFields } from "@risuai/protocol/domain/chat.ts";
import { parseRealtimeEvent } from "@risuai/protocol/src/realtimeEvents.ts";
import {
  createSqlCommitValidator,
  deriveSqlCommitImpact,
} from "@risuai/protocol/src/sqlCommit.ts";
import { StoragePayloadError } from "../../../drivers/common/storageErrors.ts";
import { createNodeSqliteExecutor } from "../../../drivers/sqlite/adapters/nodeAdapter.ts";
import { SqliteStorage } from "../../../drivers/sqlite/storage.ts";
import { describeStorageMutation } from "../../../backend/runtimes/node/storage/mutationEvents.ts";
import { openInMemorySqlStorage } from "../helpers/sqliteStorage.ts";
import { readActiveChat } from "src/lib/ChatScreens/defaultChatScreenHelpers";
import { mergeDatabaseChanges } from "src/ts/process/realtime/nodeRealtimeChangeQueue";
import {
  clearActiveSelection,
  selectCharacter,
} from "src/ts/storage/sql/activeSelection.svelte";
import {
  activeChatQueryCache,
  activeChatSqlCache,
  messagesQueryCache,
  messagesSqlCache,
} from "src/ts/storage/sql/chatScreenQueryCaches";
import { createEmptySqlCommit } from "src/ts/storage/sql/sqlCommit";
import { createSqlQuery, type SqlQuery } from "src/ts/storage/sql/sqlQuery.svelte";
import {
  getSqlStorage,
  resetSqlStorage,
  setSqlStorageForTesting,
} from "src/ts/storage/sql/sqlStorageFactory";
import {
  notifyStorageChanged,
  storageVersion,
} from "src/ts/storage/sql/storageEvents.svelte";

/**
 * Waits until a reactive `SqlQuery` finishes loading by yielding across macrotasks.
 * 매크로태스크를 양보하며 반응형 `SqlQuery` 로딩 완료를 기다린다.
 *
 * @param query - Active reactive SQL query handle. 활성 반응형 SQL 쿼리 핸들.
 */
async function waitForQuerySettled<T>(query: SqlQuery<T>): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt++) {
    flushSync();
    await new Promise((resolve) => setTimeout(resolve, 5));
    flushSync();
    if (query.error) throw query.error;
    if (!query.loading && query.data !== undefined) return;
  }
  throw new Error("Timed out waiting for reactive SQL query to settle");
}

/**
 * Real SQLite storage subclass exposing `invalidateReadCache` to verify
 * `wrapWithStorageEvents` bridge listener cleanup on reset.
 * `resetSqlStorage` 시 `wrapWithStorageEvents` 브리지 리스너 해제를 검증하기 위해
 * `invalidateReadCache`를 노출하는 실제 SQLite 저장소 하위 클래스.
 */
class ObservableSqliteStorage extends SqliteStorage {
  readonly invalidations: Array<{ domain: string; changedKey?: string }> = [];

  invalidateReadCache(domain: string, changedKey?: string): void {
    this.invalidations.push({ domain, changedKey });
  }
}

/**
 * Verifies that `root.commit` invalidates `messagesQueryCache`,
 * `StorageReadCacheContext`, and reactive `storageVersion` counters.
 * `root.commit`이 `messagesQueryCache`, `StorageReadCacheContext` 및
 * 반응형 `storageVersion` 카운터를 무효화하는지 검증한다.
 */
async function verifyRootCommitInvalidation(): Promise<void> {
  const handle = await openInMemorySqlStorage();
  try {
    setSqlStorageForTesting(handle.storage);
    const sql = await getSqlStorage();
    const character = await sql.character.create("Commit Hero");
    const chat = await sql.chat.create(character.id, "Initial Chat");
    await sql.message.save(chat.id, {
      chatId: "msg-1",
      role: "user",
      data: "before commit",
      position: 0,
    });

    selectCharacter(character.id, chat.id);
    const adapter = messagesSqlCache();
    const primedPage = await messagesQueryCache.get(adapter.key(), {
      tags: adapter.tags(),
      load: () => sql.message.page(chat.id, undefined, 20),
    });
    expect(primedPage.messages[0]?.data).toBe("before commit");
    expect((await sql.chat.read(chat.id, "name")).name).toBe("Initial Chat");

    const messageVersionBefore = storageVersion.message;
    const chatVersionBefore = storageVersion.chat;
    const personaVersionBefore = storageVersion.persona;
    const moduleVersionBefore = storageVersion.module;
    const commit = createEmptySqlCommit(sql.getRevision(), "illustration");
    commit.root.upserts.push({ key: "personas", value: [] });
    commit.root.deletes.push("enabledModules");
    commit.messages.push({
      id: "msg-1",
      chatId: chat.id,
      position: 0,
      data: { chatId: "msg-1", role: "user", data: "after commit" },
    });
    commit.chats.push({
      id: chat.id,
      characterId: character.id,
      position: 0,
      data: { id: chat.id, name: "Committed Chat" },
    });
    await sql.commit(commit);

    expect(storageVersion.message).toBeGreaterThan(messageVersionBefore);
    expect(storageVersion.chat).toBeGreaterThan(chatVersionBefore);
    expect(storageVersion.persona).toBeGreaterThan(personaVersionBefore);
    expect(storageVersion.module).toBeGreaterThan(moduleVersionBefore);
    const refreshedPage = await messagesQueryCache.get(adapter.key(), {
      tags: adapter.tags(),
      load: () => sql.message.page(chat.id, undefined, 20),
    });
    expect(refreshedPage.messages[0]?.data).toBe("after commit");
    expect((await sql.chat.read(chat.id, "name")).name).toBe("Committed Chat");
  } finally {
    clearActiveSelection();
    activeChatQueryCache.clear();
    messagesQueryCache.clear();
    setSqlStorageForTesting(null);
    await handle.close();
  }
}

/**
 * Verifies that `branch.activate` invalidates `activeChatQueryCache` and
 * refreshes reactive `activeChatQuery` state.
 * `branch.activate`가 `activeChatQueryCache`를 무효화하고 반응형
 * `activeChatQuery` 상태를 갱신하는지 검증한다.
 */
async function verifyBranchActivationInvalidation(): Promise<void> {
  const handle = await openInMemorySqlStorage();
  let disposeRoot = () => {};
  try {
    setSqlStorageForTesting(handle.storage);
    const sql = await getSqlStorage();
    const character = await sql.character.create("Branch Hero");
    const chat = await sql.chat.create(character.id, "Branch Chat");
    await sql.message.save(chat.id, {
      chatId: "msg-root",
      role: "char",
      data: "root greeting",
      position: 0,
    });
    const rootBranch = (await sql.branch.list(chat.id))[0];
    if (!rootBranch) throw new Error("Expected root branch");

    const altBranch = await sql.branch.create({
      id: "branch-alt",
      chatId: chat.id,
      parentBranchId: rootBranch.id,
      forkMessageId: "msg-root",
      reason: "manual",
    });

    selectCharacter(character.id, chat.id);
    let query: SqlQuery<ChatFields | null> | null = null;
    disposeRoot = $effect.root(() => {
      query = createSqlQuery({
        domains: ["chat"],
        cache: activeChatSqlCache(),
        query: readActiveChat,
      });
    });
    if (!query) throw new Error("Active chat query failed to initialize");
    const activeChatQuery: SqlQuery<ChatFields | null> = query;
    await waitForQuerySettled(activeChatQuery);
    expect(activeChatQuery.data?.activeBranchId).toBe(altBranch.id);

    const branchVersionBefore = storageVersion.branch;
    const chatVersionBefore = storageVersion.chat;
    await sql.branch.activate(chat.id, rootBranch.id);
    expect(storageVersion.branch).toBeGreaterThan(branchVersionBefore);
    expect(storageVersion.chat).toBeGreaterThan(chatVersionBefore);

    await waitForQuerySettled(activeChatQuery);
    expect(activeChatQuery.data?.activeBranchId).toBe(rootBranch.id);
  } finally {
    disposeRoot();
    clearActiveSelection();
    activeChatQueryCache.clear();
    messagesQueryCache.clear();
    setSqlStorageForTesting(null);
    await handle.close();
  }
}

/**
 * Verifies that realtime mutation events mark `chatsChanged` for `chat.create`
 * and `chat.folder.*` and preserve it across wire parsing and coalescing.
 * `chat.create` 및 `chat.folder.*` 실시간 변경 이벤트가 `chatsChanged`를
 * 설정하고 직렬화 파싱 및 병합 과정에서도 유지되는지 검증한다.
 */
function verifyRealtimeChatMutationEvents(): void {
  const createEvent = describeStorageMutation({
    domain: "chat",
    method: "create",
    args: ["char-1", "New Chat"],
    result: { id: "chat-99" },
    revision: 2,
  });
  expect(createEvent).toEqual({
    action: "chat-create",
    characterIds: ["char-1"],
    charactersChanged: true,
    chatsChanged: true,
    chatIds: ["chat-99"],
  });

  const folderDeleteEvent = describeStorageMutation({
    domain: "chat",
    method: "folder.delete",
    args: ["char-1", "folder-1"],
    result: undefined,
    revision: 3,
  });
  expect(folderDeleteEvent).toEqual({
    action: "chat-folder-delete",
    characterIds: ["char-1"],
    charactersChanged: true,
    chatsChanged: true,
  });

  const parsed = parseRealtimeEvent("database-change", folderDeleteEvent);
  expect(parsed?.event).toBe("database-change");
  if (parsed?.event === "database-change") {
    expect(parsed.data.chatsChanged).toBe(true);
  }

  const merged = mergeDatabaseChanges(folderDeleteEvent, {
    action: "character-update",
    characterIds: ["char-1"],
    charactersChanged: true,
  });
  expect(merged.chatsChanged).toBe(true);
  expect(merged.charactersChanged).toBe(true);
}

/**
 * Verifies that message-only realtime mutations keep `chatsChanged: false`
 * while chat metadata mutations mark `chatsChanged: true` and win when merged.
 * 메시지 전용 실시간 변경은 `chatsChanged: false`를 유지하고, 채팅 메타데이터
 * 변경은 `chatsChanged: true`를 표시하며 병합 시 우선함을 검증함.
 */
function verifyRealtimeMessageOnlyMutationEvents(): void {
  const messageSave = describeStorageMutation({
    domain: "message",
    method: "save",
    args: ["chat-1", { data: "hello" }],
    result: { revision: 1 },
    revision: 1,
    sourceClientId: "client-a",
  });
  expect(messageSave).toEqual({
    action: "message-save",
    chatIds: ["chat-1"],
    charactersChanged: false,
    chatsChanged: false,
  });

  const messageDelete = describeStorageMutation({
    domain: "message",
    method: "delete",
    args: ["chat-1", "msg-1"],
    result: { revision: 2 },
    revision: 2,
    sourceClientId: "client-a",
  });
  expect(messageDelete).toEqual({
    action: "message-delete",
    chatIds: ["chat-1"],
    charactersChanged: false,
    chatsChanged: false,
  });

  const chatUpdate = describeStorageMutation({
    domain: "chat",
    method: "update",
    args: ["chat-1", { name: "Renamed" }],
    result: undefined,
    revision: null,
    sourceClientId: "client-a",
  });
  expect(chatUpdate).toEqual({
    action: "chat-update",
    chatIds: ["chat-1"],
    charactersChanged: false,
    chatsChanged: true,
  });

  if (messageSave && messageDelete && chatUpdate) {
    expect(mergeDatabaseChanges(messageSave, messageDelete).chatsChanged).toBe(false);
    expect(mergeDatabaseChanges(messageSave, chatUpdate).chatsChanged).toBe(true);
  }
}

/**
 * Verifies that commit impact includes chat manifests and character touches.
 * 커밋 영향도에 채팅 매니페스트와 캐릭터 터치를 반영하는지 검증함.
 */
function verifyCommitImpactIncludesAllChangedRecords(): void {
  const validateCommit = createSqlCommitValidator({
    PayloadError: StoragePayloadError,
  });
  const chatImpact = deriveSqlCommitImpact(
    validateCommit({
      ...createEmptySqlCommit(0),
      chatManifests: [{ characterId: "char-1", ids: [] }],
    }),
  );
  expect(chatImpact.chatsChanged).toBe(true);

  const touchImpact = deriveSqlCommitImpact(
    validateCommit({
      ...createEmptySqlCommit(0),
      characterTouches: [{ id: "char-1", lastInteraction: 123 }],
    }),
  );
  expect(touchImpact.charactersChanged).toBe(true);
  expect(touchImpact.characterIds).toEqual(["char-1"]);
}

/**
 * Verifies that `resetSqlStorage` unsubscribes `wrapWithStorageEvents` bridge
 * listeners so detached backends stop receiving invalidations.
 * `resetSqlStorage`가 `wrapWithStorageEvents` 브리지 리스너를 해제해
 * 분리된 백엔드가 더 이상 무효화 알림을 받지 않는지 검증한다.
 */
async function verifyResetUnsubscribesBridgeListeners(): Promise<void> {
  const storage = new ObservableSqliteStorage(
    createNodeSqliteExecutor(":memory:"),
  );
  try {
    await storage.init();
    setSqlStorageForTesting(storage);

    notifyStorageChanged("chat");
    expect(storage.invalidations).toEqual([
      { domain: "chat", changedKey: undefined },
    ]);

    resetSqlStorage();

    notifyStorageChanged("chat");
    expect(storage.invalidations).toHaveLength(1);
  } finally {
    resetSqlStorage();
    await storage.close();
  }
}

describe("SQL storage invalidation, branch activation, realtime chat events, and listener lifecycle (ISqlStorage)", () => {
  test("root.commit invalidates messagesQueryCache, StorageReadCacheContext, and storageVersion counters", verifyRootCommitInvalidation);
  test("branch.activate invalidates activeChatQueryCache and updates activeChatQuery", verifyBranchActivationInvalidation);
  test("realtime mutation events mark chatsChanged for chat.create and chat.folder.* and survive coalescing", verifyRealtimeChatMutationEvents);
  test("message-only realtime mutations keep chatsChanged false unless merged with chat changes", verifyRealtimeMessageOnlyMutationEvents);
  test("commit impact includes chat manifests and character touches", verifyCommitImpactIncludesAllChangedRecords);
  test("resetSqlStorage unsubscribes wrapWithStorageEvents bridge listeners", verifyResetUnsubscribesBridgeListeners);
});
