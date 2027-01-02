// @vitest-environment happy-dom
// @vitest-environment-options { "url": "file:///index.html" }
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { flushSync, mount, unmount } from "svelte";
import { afterEach, describe, expect, test } from "vitest";
import type { ISqlStorage } from "@risuai/storage-core/sqlStorage";
import DefaultChatScreen from "src/lib/ChatScreens/DefaultChatScreen.svelte";
import ChatBody from "src/lib/ChatScreens/ChatBody.svelte";
import {
  clearActiveSelection,
  selectCharacter,
} from "src/ts/storage/sql/activeSelection.svelte";
import { setSqlStorageForTesting } from "src/ts/storage/sql/sqlStorageFactory";
import {
  activeCharacterQueryCache,
  activeChatQueryCache,
  messagesQueryCache,
  sharedChatSettingsQueryCache,
  userPersonaQueryCache,
} from "src/ts/storage/sql/chatScreenQueryCaches";
import { selectedCharID } from "src/ts/core/stores.svelte";
import { changeChatTo } from "src/ts/core/globalApi/chat/chatState.svelte";
import { resetScriptCache } from "src/ts/process/scripts/scripts";
import {
  ScriptingEngines,
  disposeScriptingEngineState,
} from "src/ts/process/lua/engine";
import { openSqliteFileStorage } from "../storage/helpers/sqliteStorage.ts";
import { syncActiveChatVarSnapshot } from "src/ts/parser/chatVar.svelte";
import { readCharacterParseFields } from "src/ts/character/characterParseFields";
import type { triggerscript } from "@risuai/protocol/domain/database.ts";

const JSON_LUA_SOURCE = readFileSync(
  resolve(process.cwd(), "public/lua/json.lua"),
  "utf-8",
);
const WASMOON_GLUE_WASM_BYTES = new Uint8Array(
  readFileSync(resolve(process.cwd(), "node_modules/wasmoon/dist/glue.wasm")),
);

/**
 * Extracts a string URL from a `fetch` input argument.
 * `fetch` 입력 인자에서 문자열 URL을 추출함.
 *
 * @param input - Fetch request input. fetch 요청 입력값.
 * @returns Normalized URL string. 정규화된 URL 문자열.
 */
function extractFetchUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

/**
 * Installs a fetch shim that serves the bundled `public/lua/json.lua` and
 * Wasmoon `glue.wasm` assets during Vitest runs under happy-dom.
 * happy-dom 환경의 Vitest 실행 중 번들된 `public/lua/json.lua`와 Wasmoon
 * `glue.wasm` 자산을 제공하는 fetch 래퍼를 설치함.
 *
 * @returns Cleanup callback restoring the previous `fetch`. 이전 `fetch`를 복원하는 정리 콜백.
 */
function installLocalLuaAssetFetch(): () => void {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = extractFetchUrl(input);
    if (url.endsWith("/lua/json.lua")) {
      return new Response(JSON_LUA_SOURCE, {
        status: 200,
        headers: { "content-type": "text/plain" },
      });
    }
    if (url.endsWith("glue.wasm")) {
      return new Response(WASMOON_GLUE_WASM_BYTES, {
        status: 200,
        headers: { "content-type": "application/wasm" },
      });
    }
    return originalFetch(input, init);
  };
  return () => {
    globalThis.fetch = originalFetch;
  };
}

/**
 * Clears cached chat-screen SQL queries and pooled Lua engines between tests.
 * 테스트 간에 채팅 화면 SQL 쿼리 캐시와 풀링된 Lua 엔진을 초기화함.
 */
function resetRuntimeState(): void {
  clearActiveSelection();
  selectedCharID.set(-1);
  activeCharacterQueryCache.clear();
  activeChatQueryCache.clear();
  messagesQueryCache.clear();
  userPersonaQueryCache.clear();
  sharedChatSettingsQueryCache.clear();
  resetScriptCache();
  for (const state of ScriptingEngines.values()) {
    disposeScriptingEngineState(state);
  }
  ScriptingEngines.clear();
}

/**
 * Builds a Lua `editDisplay` trigger that increments a per-message counter in
 * Lua memory and tags rendered output with `[LUA#<count>]`.
 * Lua 메모리에서 메시지별 실행 횟수를 증가시키고 렌더링 결과에
 * `[LUA#<count>]` 태그를 붙이는 Lua `editDisplay` 트리거를 생성함.
 *
 * @returns Lua trigger script definition. Lua 트리거 스크립트 정의.
 */
function createCountingLuaDisplayTrigger(): triggerscript {
  const code = [
    "local renderCounts = {}",
    "listenEdit('editDisplay', function(id, data, meta)",
    "  local key = tostring(meta.index or -1) .. ':' .. data",
    "  renderCounts[key] = (renderCounts[key] or 0) + 1",
    "  return data .. ' [LUA#' .. tostring(renderCounts[key]) .. ']'",
    "end)",
  ].join("\n");
  return {
    comment: "Count editDisplay invocations per message",
    type: "manual",
    conditions: [],
    effect: [{ type: "triggerlua", code }],
  };
}

/**
 * Polls DOM and Svelte reactive queues until a predicate becomes true.
 * 조건 함수가 참이 될 때까지 DOM과 Svelte 반응형 큐를 플러시하며 대기함.
 *
 * @param predicate - Completion condition. 완료 조건.
 * @param describeState - Optional diagnostic callback for timeout errors. 타임아웃 오류 시 상태를 설명하는 선택적 콜백.
 * @param timeoutMs - Maximum wait duration in milliseconds. 최대 대기 밀리초.
 */
async function waitUntil(
  predicate: () => boolean,
  describeState?: () => string,
  timeoutMs = 2500,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    flushSync();
    if (predicate()) return;
    await new Promise((resolveTimer) => setTimeout(resolveTimer, 15));
  }
  flushSync();
  if (!predicate()) {
    const detail = describeState ? `: ${describeState()}` : "";
    throw new Error(`Timed out waiting for chat render condition${detail}`);
  }
}

/**
 * Waits a brief settle period to catch any delayed duplicate renders.
 * 지연된 중복 렌더링을 포착하기 위해 짧은 안정화 시간을 대기함.
 *
 * @param ms - Delay duration in milliseconds. 대기 시간(밀리초).
 */
async function settle(ms = 120): Promise<void> {
  await new Promise((resolveTimer) => setTimeout(resolveTimer, ms));
  flushSync();
}

interface SeedMessageInput {
  chatId: string;
  role: "user" | "char";
  data: string;
  messageId: string;
}

/**
 * Creates a plain seeded message payload for the Lua chat render test.
 * Lua 채팅 렌더링 테스트용 기본 시드 메시지 페이로드를 생성함.
 *
 * @param storage - Real `ISqlStorage` instance. 실제 `ISqlStorage` 인스턴스.
 * @param input - Seed message fields. 시드 메시지 필드.
 */
async function createSeedMessage(
  storage: ISqlStorage,
  input: SeedMessageInput,
): Promise<void> {
  await storage.message.create(input.chatId, {
    chatId: input.messageId,
    illustrations: [],
    role: input.role,
    data: input.data,
    saying: "",
    time: 0,
    generationInfo: {},
    promptInfo: {},
    name: "",
    otherUser: false,
    disabled: false,
    isComment: false,
  });
}

/**
 * Seeds a real `ISqlStorage` database with a persona, a Lua-equipped character, and
 * two distinct chats for render-count verification.
 * 렌더링 횟수 검증을 위해 실제 `ISqlStorage` 데이터베이스에 페르소나, Lua가 장착된
 * 캐릭터, 서로 다른 두 채팅방을 시드함.
 *
 * @param storage - Real `ISqlStorage` instance. 실제 `ISqlStorage` 인스턴스.
 * @returns Seeded character and chat identifiers. 시드된 캐릭터 및 채팅 식별자.
 */
async function seedLuaChatWorkspace(storage: ISqlStorage): Promise<{
  characterId: string;
  chatAId: string;
  chatBId: string;
}> {
  const persona = await storage.persona.create("Lady Ojou", {
    largePortrait: true,
    icon: "",
    personaPrompt: "",
    note: "",
  });
  await storage.persona.active.set(persona.id);

  const character = await storage.character.create("Countess Lua");
  await character.update({
    firstMessage: "Welcome to the salon.",
    triggerscript: [createCountingLuaDisplayTrigger()],
  });

  const chatA = await storage.chat.create(character.id, "Salon A", 0);
  await createSeedMessage(storage, { chatId: chatA.id, role: "user", data: "Alpha user line", messageId: "chat-a-user-0" });
  await createSeedMessage(storage, { chatId: chatA.id, role: "char", data: "Alpha char line", messageId: "chat-a-char-1" });

  const chatB = await storage.chat.create(character.id, "Salon B", 1);
  await createSeedMessage(storage, { chatId: chatB.id, role: "user", data: "Beta user line", messageId: "chat-b-user-0" });
  await createSeedMessage(storage, { chatId: chatB.id, role: "char", data: "Beta char line", messageId: "chat-b-char-1" });

  return { characterId: character.id, chatAId: chatA.id, chatBId: chatB.id };
}

interface MountedChatView {
  getMessageName?: () => string | undefined;
}

interface TestHarness {
  storage: ISqlStorage;
  host: HTMLDivElement;
  mounted: MountedChatView | null;
  characterId: string;
  chatAId: string;
  cleanup: () => Promise<void>;
}

/**
 * Opens an isolated real `ISqlStorage` workspace, installs the Lua fetch shim, and
 * prepares a host DOM container with a single cleanup callback.
 * 격리된 실제 `ISqlStorage` 작업 공간을 열고 Lua fetch 래퍼와 호스트 DOM 컨테이너,
 * 정리 콜백을 함께 준비함.
 *
 * @param prefix - Temporary directory prefix. 임시 디렉터리 접두사.
 * @returns Initialized test harness. 초기화된 테스트 하네스.
 */
async function createTestHarness(prefix: string): Promise<TestHarness> {
  const restoreFetch = installLocalLuaAssetFetch();
  const handle = await openSqliteFileStorage(prefix);
  const { storage } = handle;
  setSqlStorageForTesting(storage);
  const { characterId, chatAId } = await seedLuaChatWorkspace(storage);
  const host = document.createElement("div");
  document.body.appendChild(host);

  const harness: TestHarness = {
    storage,
    host,
    mounted: null,
    characterId,
    chatAId,
    async cleanup() {
      if (harness.mounted) await unmount(harness.mounted);
      host.remove();
      resetRuntimeState();
      setSqlStorageForTesting(null);
      restoreFetch();
      await handle.close();
    },
  };
  return harness;
}

/**
 * Waits until the chat screen DOM renders all expected substrings and no
 * forbidden substring remains visible.
 * 채팅 화면 DOM에 기대 문자열이 모두 표시되고 금지 문자열이 사라질 때까지 대기함.
 *
 * @param host - Mounted chat screen host element. 마운트된 채팅 화면 호스트 요소.
 * @param required - Substrings that must be present. 반드시 포함되어야 할 부분 문자열 목록.
 * @param absent - Optional substring that must not be present. 포함되지 않아야 할 선택적 부분 문자열.
 */
async function waitForChatText(
  host: HTMLElement,
  required: readonly string[],
  absent?: string,
): Promise<string> {
  await waitUntil(
    () => {
      const text = host.textContent ?? "";
      return (
        required.every((item) => text.includes(item)) &&
        (!absent || !text.includes(absent))
      );
    },
    () => JSON.stringify(host.textContent),
  );
  await settle();
  return host.textContent ?? "";
}

/**
 * Verifies round-trip chat switching (A to B to A) renders each message once
 * per entry without stale-rendering the previous chat.
 * 왕복 채팅 전환(A에서 B를 거쳐 A로) 시 이전 채팅의 오래된 렌더링 없이
 * 진입마다 각 메시지가 정확히 1회씩만 렌더링되는지 검증함.
 *
 * @param host - Mounted chat screen host element. 마운트된 채팅 화면 호스트 요소.
 */
async function verifyRoundTripChatSwitch(host: HTMLElement): Promise<void> {
  await changeChatTo(1);
  const chatBText = await waitForChatText(
    host,
    ["Beta user line [LUA#", "Beta char line [LUA#"],
    "Alpha user line",
  );
  expect(chatBText).toContain("Beta user line [LUA#1]");
  expect(chatBText).toContain("Beta char line [LUA#1]");
  expect(chatBText).toContain("Welcome to the salon. [LUA#2]");
  expect(chatBText).not.toContain("[LUA#3]");

  await changeChatTo(0);
  const chatAReturnText = await waitForChatText(
    host,
    ["Alpha user line [LUA#", "Alpha char line [LUA#"],
    "Beta user line",
  );
  expect(chatAReturnText).toContain("Alpha user line [LUA#2]");
  expect(chatAReturnText).toContain("Alpha char line [LUA#2]");
  expect(chatAReturnText).toContain("Welcome to the salon. [LUA#3]");
  expect(chatAReturnText).not.toContain("Alpha user line [LUA#3]");
  expect(chatAReturnText).not.toContain("Alpha char line [LUA#3]");
}

/**
 * Verifies single-pass Lua `editDisplay` execution across initial mount,
 * unrelated metadata/setting writes, and round-trip chat switches.
 * 최초 마운트, 무관한 메타데이터/설정 변경, 왕복 채팅 전환 전반에서 Lua
 * `editDisplay`가 메시지당 정확히 1회씩만 실행되는지 검증함.
 *
 * @param harness - Active real-SQLite test harness. 활성 실제 SQLite 테스트 하네스.
 */
async function verifyDefaultChatScreenSinglePass(
  harness: TestHarness,
): Promise<void> {
  selectCharacter(harness.characterId, harness.chatAId);
  selectedCharID.set(0);
  await syncActiveChatVarSnapshot();

  harness.mounted = mount(DefaultChatScreen, {
    target: harness.host,
    props: { showTabBar: false },
  });

  const initialText = await waitForChatText(harness.host, [
    "Alpha user line [LUA#",
    "Alpha char line [LUA#",
    "Welcome to the salon. [LUA#",
  ]);
  expect(initialText).toContain("Alpha user line [LUA#1]");
  expect(initialText).toContain("Alpha char line [LUA#1]");
  expect(initialText).toContain("Welcome to the salon. [LUA#1]");
  expect(initialText).not.toContain("[LUA#2]");

  await harness.storage.setting.set("hideAllImages", true);
  await harness.storage.chat.update(harness.chatAId, {
    name: "Salon A Renamed",
    bookmarks: [{ messageId: "chat-a-char-1", name: "Marked" }],
  });
  await settle();
  expect(harness.host.textContent ?? "").not.toContain("[LUA#2]");

  await verifyRoundTripChatSwitch(harness.host);
}

/**
 * Verifies `ChatBody` skips Lua `editDisplay` during raw streaming and invokes
 * it exactly once when streaming finishes.
 * `ChatBody`가 원본 스트리밍 중에는 Lua `editDisplay`를 건너뛰고 스트리밍이
 * 종료될 때 정확히 1회만 실행하는지 검증함.
 *
 * @param harness - Active real-SQLite test harness. 활성 실제 SQLite 테스트 하네스.
 */
async function verifyRawStreamingSinglePass(
  harness: TestHarness,
): Promise<void> {
  selectCharacter(harness.characterId, harness.chatAId);
  await syncActiveChatVarSnapshot();

  const character = await readCharacterParseFields(
    harness.characterId,
    harness.storage,
  );
  expect(character).not.toBeNull();
  if (!character) return;

  const streamingProps = $state({
    renderRawStreaming: true,
    rawStreamingText: "Streaming draft...",
    msgDisplay: "Streaming draft...",
  });

  harness.mounted = mount(ChatBody, {
    target: harness.host,
    props: {
      character,
      idx: 1,
      role: "char",
      name: character.name,
      modelShortName: "",
      translated: false,
      translating: false,
      retranslate: false,
      get renderRawStreaming() {
        return streamingProps.renderRawStreaming;
      },
      get rawStreamingText() {
        return streamingProps.rawStreamingText;
      },
      get msgDisplay() {
        return streamingProps.msgDisplay;
      },
      chatTarget: { characterId: harness.characterId, chatId: harness.chatAId },
    },
  });

  await settle();
  expect(harness.host.textContent ?? "").toContain("Streaming draft...");
  expect(harness.host.textContent ?? "").not.toContain("[LUA#");

  streamingProps.rawStreamingText = "Streaming finished.";
  streamingProps.msgDisplay = "Streaming finished.";
  streamingProps.renderRawStreaming = false;

  await waitUntil(
    () => (harness.host.textContent ?? "").includes("Streaming finished. [LUA#"),
    () => JSON.stringify(harness.host.textContent),
  );
  await settle();

  expect(harness.host.textContent ?? "").toContain("Streaming finished. [LUA#1]");
  expect(harness.host.textContent ?? "").not.toContain("[LUA#2]");
}

describe("Chat rendering single-pass Lua editDisplay (real SQLite)", () => {
  let activeHarness: TestHarness | null = null;

  afterEach(async () => {
    if (!activeHarness) return;
    const target = activeHarness;
    activeHarness = null;
    await target.cleanup();
  });

  test("executes Lua editDisplay once per message on load, unrelated updates, and chat switches", async () => {
    activeHarness = await createTestHarness("risuai-chat-render-lua-");
    await verifyDefaultChatScreenSinglePass(activeHarness);
  });

  test("skips Lua editDisplay during raw streaming and runs once when streaming ends", async () => {
    activeHarness = await createTestHarness("risuai-chatbody-stream-lua-");
    await verifyRawStreamingSinglePass(activeHarness);
  });
});
