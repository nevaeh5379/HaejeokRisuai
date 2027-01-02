// @vitest-environment node

import { expect, test } from "vitest";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import type { Message } from "../../shared/protocol/domain/database.ts";
import { fromLegacyChat } from "../../frontend/ts/plugins/legacyObjects.ts";
import {
  commitChatMessages,
  loadChatMessages,
} from "../../frontend/ts/storage/sql/messagePersistence.ts";
import { setSqlStorageForTesting } from "../../frontend/ts/storage/sql/sqlStorageFactory.ts";
import {
  describeSqlStorage,
  withSqlStorage,
} from "./helpers/storageDrivers.ts";

const FIRST_ID = "msg-1";
const SECOND_ID = "msg-2";
const THIRD_ID = "msg-3";

const FIRST_MESSAGE: Message = {
  illustrations: [],
  role: "user",
  data: "hello",
  saying: "",
  chatId: FIRST_ID,
  time: 1_700_000_000_000,
  generationInfo: {},
  promptInfo: {},
  name: "",
  otherUser: false,
  disabled: false,
  isComment: false,
};

const SECOND_MESSAGE: Message = {
  illustrations: [],
  role: "char",
  data: "world",
  saying: "",
  chatId: SECOND_ID,
  time: 1_700_000_001_000,
  generationInfo: {},
  promptInfo: {},
  name: "",
  otherUser: false,
  disabled: false,
  isComment: false,
};

/**
 * Seeds a chat with the two baseline messages used by commit tests.
 * 커밋 테스트에 사용하는 두 기본 메시지로 채팅을 초기화함.
 *
 * @param storage - Real SQL storage under test. 테스트 대상 실제 SQL 저장소.
 * @returns Chat identifier seeded with messages. 메시지가 저장된 채팅 식별자.
 */
async function seedChat(storage: ISqlStorage): Promise<string> {
  const character = await storage.character.create("Commit Bot");
  const chat = await storage.chat.create(character.id, "Commit Chat", 0);
  await storage.message.create(chat.id, FIRST_MESSAGE);
  await storage.message.create(chat.id, SECOND_MESSAGE);
  return chat.id;
}

/**
 * Runs a callback with the singleton SQL storage pointed at the test driver.
 * 테스트 드라이버를 싱글턴 SQL 저장소로 지정한 상태에서 콜백을 실행함.
 *
 * @param storage - Real SQL storage under test. 테스트 대상 실제 SQL 저장소.
 * @param run - Callback receiving the chat identifier. 채팅 식별자를 받는 콜백.
 */
async function withChatStorage(
  storage: ISqlStorage,
  run: (chatId: string) => Promise<void>,
): Promise<void> {
  const chatId = await seedChat(storage);
  setSqlStorageForTesting(storage);
  try {
    await run(chatId);
  } finally {
    setSqlStorageForTesting(null);
  }
}

/**
 * Verifies that unchanged messages do not advance the storage revision.
 * 변경되지 않은 메시지가 저장소 리비전을 증가시키지 않는지 검증함.
 *
 * @param storage - Real SQL storage under test. 테스트 대상 실제 SQL 저장소.
 * @param chatId - Seeded chat identifier. 초기화된 채팅 식별자.
 */
async function verifyUnchangedSkip(
  storage: ISqlStorage,
  chatId: string,
): Promise<void> {
  const beforeRevision = storage.getRevision();
  const persisted = await commitChatMessages(
    chatId,
    [FIRST_MESSAGE, SECOND_MESSAGE],
    [FIRST_ID, SECOND_ID],
  );

  expect(persisted).toBe(false);
  expect(storage.getRevision()).toBe(beforeRevision);
  const listed = await loadChatMessages(storage, chatId);
  expect(listed.map((message) => message.data)).toEqual(["hello", "world"]);
}

/**
 * Verifies that edits, appends, and removals each commit within one revision.
 * 수정, 추가, 삭제가 각각 하나의 리비전으로 커밋되는지 검증함.
 *
 * @param storage - Real SQL storage under test. 테스트 대상 실제 SQL 저장소.
 * @param chatId - Seeded chat identifier. 초기화된 채팅 식별자.
 */
async function verifyBatchedCommit(
  storage: ISqlStorage,
  chatId: string,
): Promise<void> {
  const beforeUpdate = storage.getRevision();
  const edited: Message = { ...SECOND_MESSAGE, data: "world edited" };
  const appended: Message = {
    illustrations: [],
    role: "char",
    data: "new message",
    saying: "",
    chatId: THIRD_ID,
    time: 1_700_000_002_000,
    generationInfo: {},
    promptInfo: {},
    name: "",
    otherUser: false,
    disabled: false,
    isComment: false,
  };

  const persisted = await commitChatMessages(
    chatId,
    [FIRST_MESSAGE, edited, appended],
    [FIRST_ID, SECOND_ID],
  );

  expect(persisted).toBe(true);
  expect(storage.getRevision()).toBe(beforeUpdate + 1);
  const listed = await loadChatMessages(storage, chatId);
  expect(listed.map((message) => message.chatId)).toEqual([
    FIRST_ID,
    SECOND_ID,
    THIRD_ID,
  ]);
  expect(listed.map((message) => message.data)).toEqual([
    "hello",
    "world edited",
    "new message",
  ]);

  const beforeDelete = storage.getRevision();
  const deleted = await commitChatMessages(
    chatId,
    [FIRST_MESSAGE, appended],
    [FIRST_ID, SECOND_ID, THIRD_ID],
  );

  expect(deleted).toBe(true);
  expect(storage.getRevision()).toBe(beforeDelete + 1);
  const remaining = await loadChatMessages(storage, chatId);
  expect(remaining.map((message) => message.chatId)).toEqual([
    FIRST_ID,
    THIRD_ID,
  ]);
}

/**
 * Verifies creating messages whose optional fields are omitted or explicitly `undefined`.
 * 선택 필드가 생략되었거나 명시적으로 `undefined`인 메시지 생성이 실패하지 않는지 검증함.
 *
 * @param storage - Real SQL storage under test. 테스트 대상 실제 SQL 저장소.
 */
async function verifyCreateWithUndefinedFields(
  storage: ISqlStorage,
): Promise<void> {
  const character = await storage.character.create("Legacy Bot");
  const chat = await storage.chat.create(character.id, "Legacy Chat", 0);
  const converted = fromLegacyChat({
    message: [
      {
        role: "char",
        data: "ANDROID_E2E_PROMPT_MODULE_MARKER",
        chatId: "legacy-msg-1",
      },
    ],
    note: "",
    name: "Legacy Chat",
    localLore: [],
  });
  await storage.message.create(chat.id, converted.message[0]);
  await storage.message.create(chat.id, {
    role: "user",
    data: "explicit undefined fields",
    chatId: "legacy-msg-2",
    generationInfo: undefined,
    promptInfo: undefined,
    illustrations: undefined,
    saying: undefined,
    time: undefined,
    name: undefined,
    otherUser: undefined,
    disabled: undefined,
    isComment: undefined,
  });

  const loaded = await loadChatMessages(storage, chat.id);
  expect(loaded.map((msg) => [msg.chatId, msg.data])).toEqual([
    ["legacy-msg-1", "ANDROID_E2E_PROMPT_MODULE_MARKER"],
    ["legacy-msg-2", "explicit undefined fields"],
  ]);
}

describeSqlStorage("commitChatMessages batching", (driver) => {
  test("skips commit when stored messages are unchanged", async () => {
    await withSqlStorage(
      driver,
      (storage) =>
        withChatStorage(storage, (chatId) =>
          verifyUnchangedSkip(storage, chatId),
        ),
      "risuai-message-commit-",
    );
  });

  test("commits changed, appended, and removed messages in one revision", async () => {
    await withSqlStorage(
      driver,
      (storage) =>
        withChatStorage(storage, (chatId) =>
          verifyBatchedCommit(storage, chatId),
        ),
      "risuai-message-commit-",
    );
  });

  test("creates messages with omitted or explicit-undefined optional fields", async () => {
    await withSqlStorage(
      driver,
      verifyCreateWithUndefinedFields,
      "risuai-message-create-undefined-",
    );
  });
});
