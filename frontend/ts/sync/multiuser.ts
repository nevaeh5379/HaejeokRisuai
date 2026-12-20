import {
  activeSelection,
  clearActiveSelection,
  selectCharacter,
} from "src/ts/storage/sql/activeSelection.svelte";
import { getSqlStorage } from "src/ts/storage/sql/sqlStorageFactory";
import {
  createCharacterFromLegacy,
  loadCharacterSnapshot,
  loadChatSnapshot,
  saveChatSnapshot,
} from "../plugins/legacyStorageBridge";
import { toLegacyChatSnapshot } from "../plugins/legacyObjects";
import { v4 } from "uuid";
import {
  alertError,
  alertInput,
  alertNormal,
  alertStore,
  alertWait,
} from "../gui/alert";
import { get } from "svelte/store";
import * as v from "valibot";
import type { Chat as LegacyChat } from "@risuai/protocol/domain/legacy/chat.ts";
import type { character } from "@risuai/protocol/domain/legacy/character.ts";
import { saveImage } from "../storage/files/assetPersistence";
import { selectedCharID } from "../core/stores.svelte";
import { sleep } from "../util/util";
import type { DataConnection, Peer } from "peerjs";
import { readImage } from "../core/globalApi.svelte";
import { doingChat } from "../process/chat/runtimeState";
import {
  ConnectionIsHost,
  ConnectionOpenStore,
  RoomIdStore,
} from "./multiuserState";

export {
  ConnectionIsHost,
  ConnectionOpenStore,
  RoomIdStore,
} from "./multiuserState";

async function importPeerJS() {
  return await import("peerjs");
}

interface RequestSync {
  type: "request-chat-sync";
  data: LegacyChat;
}
interface ReciveSync {
  type: "receive-chat";
  data: LegacyChat;
}
interface RequestChatSafe {
  type: "request-chat-safe";
  id: string;
}
interface ResponseChatSafe {
  type: "response-chat-safe";
  data: boolean;
  id: string;
}

/**
 * Runtime record check shared by the legacy payload schemas.
 * 레거시 페이로드 스키마가 공유하는 런타임 레코드 검사입니다.
 */
function isRecordLike(value: unknown): boolean {
  return typeof value === "object" && value !== null;
}

const legacyCharacterSchema = v.custom<character>(isRecordLike);
const legacyChatSchema = v.custom<LegacyChat>(isRecordLike);

/**
 * Wire schema for every message type a peer may receive. The host never
 * accepts `request-chat`, matching the historical type allowlist.
 * 피어가 수신할 수 있는 모든 메시지 타입에 대한 와이어 스키마. 호스트는
 * 과거 타입 허용 목록과 일치하게 `request-chat`를 수신하지 않는다.
 */
const reciveDataSchema = v.variant("type", [
  v.object({ type: v.literal("receive-char"), data: legacyCharacterSchema }),
  v.object({ type: v.literal("request-char") }),
  v.object({
    type: v.literal("receive-asset"),
    id: v.string(),
    data: v.instance(Uint8Array),
  }),
  v.object({
    type: v.literal("request-chat-sync"),
    data: legacyChatSchema,
  }),
  v.object({ type: v.literal("receive-chat"), data: legacyChatSchema }),
  v.object({ type: v.literal("request-chat-safe"), id: v.string() }),
  v.object({
    type: v.literal("response-chat-safe"),
    data: v.boolean(),
    id: v.string(),
  }),
]);

type ReciveData = v.InferOutput<typeof reciveDataSchema>;

type SafeResponseMessage = Extract<ReciveData, { type: "response-chat-safe" }>;

/**
 * Parses an unknown peer message into a validated {@link ReciveData}.
 * 알 수 없는 피어 메시지를 검증된 {@link ReciveData}로 파싱합니다.
 *
 * @param data - Raw message payload. 원시 메시지 페이로드입니다.
 * @returns Parsed message or `null` when invalid. 검증된 메시지이며
 *   유효하지 않으면 `null`입니다.
 */
function parseReciveData(data: unknown): ReciveData | null {
  const parsed = v.safeParse(reciveDataSchema, data);
  return parsed.success ? parsed.output : null;
}

let conn: DataConnection | null = null;
const connections: DataConnection[] = [];

/**
 * Builds the legacy chat payload (fields plus hydrated messages) for the
 * active chat, used for P2P multiuser sync.
 * P2P 멀티유저 동기화에 사용할 활성 채팅의 레거시 페이로드(필드와 메시지)를
 * SQL 저장소에서 생성합니다.
 *
 * @returns Legacy chat payload, or `null` when no chat is selected.
 *   레거시 채팅 페이로드이며 선택된 채팅이 없으면 `null`입니다.
 */
async function buildActiveChatPayload(): Promise<LegacyChat | null> {
  const chaId = activeSelection.chaId;
  const chatId = activeSelection.chatId;
  if (!chaId || !chatId) return null;
  const snapshot = await loadChatSnapshot(chaId, chatId);
  return snapshot ? toLegacyChatSnapshot(snapshot) : null;
}
export let connectionOpen = false;

interface SafeCheckQueue {
  remaining: number;
  safe: boolean;
  conn?: DataConnection;
}
const requestChatSafeQueue = new Map<string, SafeCheckQueue>();

let waitingMultiuserId = "";
let waitingMultiuserSafe = false;
let latestSyncChat: LegacyChat | null = null;

/**
 * Sends the character snapshot of the active selection to one peer,
 * optionally excluding already-shared asset paths.
 * 활성 선택의 캐릭터 스냅샷을 한 피어에게 보내며, 선택적으로 이미 공유된
 * 에셋 경로를 제외합니다.
 */
async function requestChar(
  connection: DataConnection,
  excludeAssets: string[] | null = null,
): Promise<void> {
  const chaId = activeSelection.chaId;
  if (!chaId) return;
  const full = await loadCharacterSnapshot(chaId);
  if (!full || full.type === "group") return;

  const activeChatId = activeSelection.chatId;
  const chatIndex = full.chats.findIndex((item) => item.id === activeChatId);
  if (chatIndex < 0) return;
  const char: character = { ...full, chats: [full.chats[chatIndex]] };

  void connection.send({
    type: "receive-char",
    data: char,
  });
  if (excludeAssets === null) return;

  const additionalAssets = char.additionalAssets ?? [];
  const assets = [...additionalAssets, ...char.emotionImages];
  for (const asset of assets) {
    if (excludeAssets.includes(asset[1])) continue;
    void connection.send({
      type: "receive-asset",
      id: asset[1],
      data: await readImage(asset[1]),
    });
  }
}

/**
 * Applies a character snapshot received from the host to the active chat.
 * 호스트로부터 받은 캐릭터 스냅샷을 활성 채팅에 적용합니다.
 */
async function applyReceivedChar(recivedChar: character): Promise<void> {
  const incoming =
    recivedChar.chats.length > 0 ? recivedChar.chats[0] : undefined;
  const chaId = activeSelection.chaId;
  const chatId = activeSelection.chatId;
  if (!incoming || !chaId || !chatId) return;
  try {
    const current = await loadCharacterSnapshot(chaId);
    if (!current || current.type === "group") return;
    await saveChatSnapshot(chaId, chatId, { ...incoming, id: chatId });
  } catch (error) {
    console.warn("[Multiuser] Failed to apply received chat", error);
  }
}

/**
 * Applies a chat-sync payload locally and relays it to every other peer.
 * 채팅 동기화 페이로드를 로컬에 적용하고 다른 모든 피어에게 중계합니다.
 */
async function relayChatSync(
  connection: DataConnection,
  incoming: LegacyChat,
): Promise<void> {
  latestSyncChat = incoming;
  const chaId = activeSelection.chaId;
  const chatId = activeSelection.chatId;
  if (chaId && chatId) {
    try {
      await saveChatSnapshot(chaId, chatId, { ...incoming, id: chatId });
    } catch (error) {
      console.warn("[Multiuser] Failed to apply chat sync", error);
    }
  }

  for (const peerConnection of connections) {
    if (peerConnection.connectionId === connection.connectionId) continue;

    const rs: ReciveSync = {
      type: "receive-chat",
      data: incoming,
    };
    void peerConnection.send(rs);
  }
}

/**
 * Finishes a safe-check queue entry once every peer answered, either
 * recording the result of the local wait or responding to the requester.
 * 모든 피어가 응답하면 안전 확인 큐 항목을 마무리하여, 로컬 대기 결과를
 * 기록하거나 요청자에게 응답합니다.
 */
function finishSafeQueue(queue: SafeCheckQueue, id: string): void {
  if (queue.remaining !== 0) return;
  if (waitingMultiuserId === id) {
    waitingMultiuserId = "";
    waitingMultiuserSafe = queue.safe;
  } else if (queue.conn) {
    const rs: ResponseChatSafe = {
      type: "response-chat-safe",
      data: queue.safe,
      id,
    };
    void queue.conn.send(rs);
    requestChatSafeQueue.delete(id);
  }
}

/**
 * Handles a `request-chat-safe` broadcast received on the host: polls every
 * other peer and completes once the answers are in.
 * 호스트에서 수신한 `request-chat-safe` 브로드캐스트를 처리: 다른 모든
 * 피어에게 묻고 응답이 모이면 마무리합니다.
 */
function handleSafeRequestFromRoom(
  connection: DataConnection,
  id: string,
): void {
  const queue: SafeCheckQueue = {
    remaining: connections.length,
    safe: true,
    conn: connection,
  };
  requestChatSafeQueue.set(id, queue);
  for (const peerConnection of connections) {
    if (peerConnection.connectionId === connection.connectionId) {
      queue.remaining--;
      requestChatSafeQueue.set(id, queue);
      continue;
    }
    const rs: RequestChatSafe = {
      type: "request-chat-safe",
      id,
    };
    void peerConnection.send(rs);
  }
  finishSafeQueue(queue, id);
}

/**
 * Handles one `response-chat-safe` answer on the host and completes the
 * matching queue entry when the last answer arrived.
 * 호스트에서 `response-chat-safe` 응답 하나를 처리하고 마지막 응답이
 * 도착하면 일치하는 큐 항목을 마무리합니다.
 */
function handleSafeResponseFromRoom(message: SafeResponseMessage): void {
  const queue = requestChatSafeQueue.get(message.id);
  if (!queue) return;
  queue.remaining--;
  if (!message.data) queue.safe = false;
  finishSafeQueue(queue, message.id);
}

/**
 * Dispatches one validated message received on a host-side connection.
 * 호스트 측 연결에서 수신한 검증된 메시지 하나를 디스패치합니다.
 */
async function handleRoomData(
  connection: DataConnection,
  data: unknown,
): Promise<void> {
  const message = parseReciveData(data);
  if (!message) return;
  switch (message.type) {
    case "request-char":
      await requestChar(connection);
      break;
    case "receive-char":
      await applyReceivedChar(message.data);
      break;
    case "request-chat-sync":
      await relayChatSync(connection, message.data);
      break;
    case "request-chat-safe":
      handleSafeRequestFromRoom(connection, message.id);
      break;
    case "response-chat-safe":
      handleSafeResponseFromRoom(message);
      break;
  }
}

/**
 * Installs the data/close listeners of a host-side peer connection.
 * 호스트 측 피어 연결의 data/close 리스너를 설치합니다.
 */
function installRoomConnectionHandlers(connection: DataConnection): void {
  connections.push(connection);
  console.log("new connection", connection);

  connection.on("data", (data: unknown) => {
    void handleRoomData(connection, data);
  });

  connection.on("close", function () {
    const index = connections.findIndex(
      (item) => item.connectionId === connection.connectionId,
    );
    if (index >= 0) connections.splice(index, 1);
  });
}

export async function createMultiuserRoom() {
  //create a room with webrtc
  ConnectionIsHost.set(true);
  alertWait("Loading...");

  const peerJS = await importPeerJS();
  let roomId = v4();
  const roomPeer = new peerJS.Peer(roomId + "-rmh");

  alertWait("Waiting for peerserver to connect...");
  const roomState = { open: false };
  roomPeer.on("open", function (id) {
    roomState.open = true;
    roomId = id;
  });
  roomPeer.on("connection", function (connection) {
    installRoomConnectionHandlers(connection);
  });
  while (!roomState.open) await sleep(100);

  connectionOpen = true;
  ConnectionOpenStore.set(true);
  RoomIdStore.set(roomId);
  alertStore.set({
    type: "none",
    msg: "",
  });
  return;
}

/**
 * Imports the host character snapshot as a local character and activates
 * its first chat.
 * 호스트 캐릭터 스냅샷을 로컬 캐릭터로 가져와 첫 채팅을 활성화합니다.
 */
async function importHostCharacter(cha: character): Promise<void> {
  // Persist the host's snapshot as a local preview character and
  // activate it so the active-character pipeline can open it.
  cha.chatPage = 0;
  try {
    const chaId = await createCharacterFromLegacy(cha);
    const sql = await getSqlStorage();
    const chats = await sql.chat.list(chaId, { offset: 0, limit: 1 });
    const firstChat = chats.length > 0 ? chats[0] : undefined;
    selectCharacter(chaId, firstChat?.id ?? null);
  } catch (error) {
    console.warn("[Multiuser] Failed to import host character", error);
  }
}

/**
 * Applies a `receive-chat` payload received on the join side.
 * 조인 측에서 수신한 `receive-chat` 페이로드를 적용합니다.
 */
async function applyReceivedChat(incoming: LegacyChat): Promise<void> {
  latestSyncChat = incoming;
  const chaId = activeSelection.chaId;
  const chatId = activeSelection.chatId;
  if (!chaId || !chatId) return;
  try {
    await saveChatSnapshot(chaId, chatId, {
      ...incoming,
      id: chatId,
    });
  } catch (error) {
    console.warn("[Multiuser] Failed to apply received chat", error);
  }
}

/**
 * Dispatches one validated message received on the join-side connection.
 * 조인 측 연결에서 수신한 검증된 메시지 하나를 디스패치합니다.
 */
async function handleJoinData(data: unknown): Promise<void> {
  const message = parseReciveData(data);
  if (!message) return;
  switch (message.type) {
    case "receive-char":
      await importHostCharacter(message.data);
      break;
    case "receive-asset":
      void saveImage(message.data, message.id);
      break;
    case "receive-chat":
      await applyReceivedChat(message.data);
      break;
    case "request-chat-safe": {
      const rs: ResponseChatSafe = {
        type: "response-chat-safe",
        data: !get(doingChat) || message.id === waitingMultiuserId,
        id: message.id,
      };
      void conn?.send(rs);
      break;
    }
    case "response-chat-safe":
      if (message.id === waitingMultiuserId) {
        waitingMultiuserId = "";
        waitingMultiuserSafe = message.data;
      }
      break;
  }
}

/**
 * Waits for the join connection to open, then reports connectivity.
 * 조인 연결이 열리기를 기다린 후 연결 상태를 보고합니다.
 */
async function waitForJoinConnection(
  connection: DataConnection,
): Promise<void> {
  const connectionState = { open: false };
  connection.on("open", function () {
    alertWait("Waiting for host to accept connection");
    connectionState.open = true;
    void connection.send({
      type: "request-char",
    });
  });

  connection.on("data", (data: unknown) => {
    void handleJoinData(data);
  });

  connection.on("close", function () {
    void alertError("Connection closed");
    connectionOpen = false;
    ConnectionOpenStore.set(false);
    clearActiveSelection();
    selectedCharID.set(-1);
  });

  let waitTime = 0;
  while (!connectionState.open) {
    await sleep(100);
    waitTime += 100;
    if (waitTime > 10000) {
      void alertError("Connection timed out");
      return;
    }
  }
  connectionOpen = true;
  ConnectionOpenStore.set(true);
  alertNormal("Connected");
}

/**
 * Runs the join flow: asks for a room id, connects to the host peer and
 * wires the connection listeners.
 * 조인 흐름을 실행: 방 ID를 묻고 호스트 피어에 연결한 후 연결 리스너를
 * 구성합니다.
 */
async function runJoinFlow(joinPeer: Peer): Promise<void> {
  const roomId = await alertInput("Enter room id");
  alertWait("Waiting for peerserver to connect...");

  const connection = joinPeer.connect(roomId);
  conn = connection;
  RoomIdStore.set(roomId);

  await waitForJoinConnection(connection);
}

export async function joinMultiuserRoom() {
  //join a room with webrtc
  ConnectionIsHost.set(false);
  alertWait("Loading...");
  const peerJS = await importPeerJS();
  const joinPeer = new peerJS.Peer(v4() + "-risuai-multiuser-join");

  joinPeer.on("open", () => {
    void runJoinFlow(joinPeer);
  });
}

export async function peerSync() {
  if (!connectionOpen) return;
  if (!activeSelection.chaId || !activeSelection.chatId) return;

  await sleep(1);
  const chat = await buildActiveChatPayload();
  if (!chat) return;
  latestSyncChat = chat;
  if (!conn) {
    // host user
    for (const connection of connections) {
      const rs: ReciveSync = {
        type: "receive-chat",
        data: chat,
      };
      void connection.send(rs);
    }
  } else {
    const rs: RequestSync = {
      type: "request-chat-sync",
      data: chat,
    };
    void conn.send(rs);
  }
}

export async function peerSafeCheck(): Promise<boolean> {
  if (!connectionOpen) return true;

  await sleep(500);
  waitingMultiuserId = v4();
  const rs: RequestChatSafe = {
    type: "request-chat-safe",
    id: waitingMultiuserId,
  };
  if (!conn) {
    // host user
    requestChatSafeQueue.set(waitingMultiuserId, {
      remaining: connections.length,
      safe: true,
    });
    for (const connection of connections) {
      void connection.send(rs);
    }
  } else {
    void conn.send(rs);
  }
  while (waitingMultiuserId !== "") await sleep(100);

  return waitingMultiuserSafe;
}

export async function peerRevertChat() {
  if (!connectionOpen || !latestSyncChat) return;

  const chaId = activeSelection.chaId;
  const chatId = activeSelection.chatId;
  if (!chaId || !chatId) return;
  try {
    await saveChatSnapshot(chaId, chatId, {
      ...latestSyncChat,
      id: chatId,
    });
  } catch (error) {
    console.warn("[Multiuser] Failed to revert chat", error);
  }
}