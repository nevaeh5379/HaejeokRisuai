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

interface ReciveFirst {
  type: "receive-char";
  data: character;
}
interface RequestFirst {
  type: "request-char";
}
interface ReciveAsset {
  type: "receive-asset";
  id: string;
  data: Uint8Array;
}
interface RequestSync {
  type: "request-chat-sync";
  id: string;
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
interface RequestChat {
  type: "request-chat";
}

type ReciveData =
  | ReciveFirst
  | RequestFirst
  | ReciveAsset
  | RequestSync
  | ReciveSync
  | RequestChatSafe
  | ResponseChatSafe
  | RequestChat;

const RECIVE_DATA_TYPES = new Set<string>([
  "receive-char",
  "request-char",
  "receive-asset",
  "request-chat-sync",
  "receive-chat",
  "request-chat-safe",
  "response-chat-safe",
]);

function isReciveData(data: unknown): data is ReciveData {
  return (
    typeof data === "object" &&
    data !== null &&
    "type" in data &&
    typeof data.type === "string" &&
    RECIVE_DATA_TYPES.has(data.type)
  );
}

let conn: DataConnection;
let peer: Peer;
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
const requestChatSafeQueue = new Map<
  string,
  { remaining: number; safe: boolean; conn?: DataConnection }
>();

export async function createMultiuserRoom() {
  //create a room with webrtc
  ConnectionIsHost.set(true);
  alertWait("Loading...");

  const peerJS = await importPeerJS();
  let roomId = v4();
  peer = new peerJS.Peer(roomId + "-rmh");

  alertWait("Waiting for peerserver to connect...");
  let open = false;
  peer.on("open", function (id) {
    open = true;
    roomId = id;
  });
  peer.on("connection", function (conn) {
    connections.push(conn);
    console.log("new connection", conn);

    async function requestChar(excludeAssets: string[] | null = null) {
      const chaId = activeSelection.chaId;
      if (!chaId) return;
      const full = await loadCharacterSnapshot(chaId);
      if (!full || full.type === "group") return;

      const activeChatId = activeSelection.chatId;
      const chatIndex =
        full.chats?.findIndex((item) => item.id === activeChatId) ?? -1;
      if (chatIndex < 0) return;
      const char: character = { ...full, chats: [full.chats[chatIndex]] };

      conn.send({
        type: "receive-char",
        data: char,
      });
      if (excludeAssets !== null) {
        if (char.additionalAssets) {
          const ass = char.additionalAssets.filter((asset) => {
            return !excludeAssets.includes(asset[1]);
          });

          for (const a of ass) {
            conn.send({
              type: "receive-asset",
              id: a[1],
              data: await readImage(a[1]),
            });
          }
        }
        if (char.emotionImages) {
          const ass = char.emotionImages.filter((asset) => {
            return !excludeAssets.includes(asset[1]);
          });

          for (const a of ass) {
            conn.send({
              type: "receive-asset",
              id: a[1],
              data: await readImage(a[1]),
            });
          }
        }
      }
    }

    conn.on("data", async function (data: unknown) {
      if (!isReciveData(data)) return;
      if (data.type === "request-char") void requestChar();

      if (data.type === "receive-char") {
        const recivedChar = data.data;
        const incoming = recivedChar.chats?.[0];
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
      if (data.type === "request-chat-sync") {
        const incoming = data.data;
        latestSyncChat = incoming;
        const chaId = activeSelection.chaId;
        const chatId = activeSelection.chatId;
        if (incoming && chaId && chatId) {
          try {
            await saveChatSnapshot(chaId, chatId, { ...incoming, id: chatId });
          } catch (error) {
            console.warn("[Multiuser] Failed to apply chat sync", error);
          }
        }

        for (const connection of connections) {
          if (connection.connectionId === conn.connectionId) continue;

          const rs: ReciveSync = {
            type: "receive-chat",
            data: incoming,
          };
          connection.send(rs);
        }
      }
      if (data.type === "request-chat") {
        const chat = await buildActiveChatPayload();
        if (!chat) return;
        const rs: ReciveSync = {
          type: "receive-chat",
          data: chat,
        };
        conn.send(rs);
      }
      if (data.type === "request-chat-safe") {
        const queue = {
          remaining: connections.length,
          safe: true,
          conn: conn,
        };
        requestChatSafeQueue.set(data.id, queue);
        for (const connection of connections) {
          if (connection.connectionId === conn.connectionId) {
            queue.remaining--;
            requestChatSafeQueue.set(data.id, queue);
            continue;
          }
          const rs: RequestChatSafe = {
            type: "request-chat-safe",
            id: data.id,
          };
          connection.send(rs);
        }
        if (queue.remaining === 0) {
          if (waitingMultiuserId === data.id) {
            waitingMultiuserId = "";
            waitingMultiuserSafe = queue.safe;
          } else if (queue.conn) {
            const rs: ResponseChatSafe = {
              type: "response-chat-safe",
              data: queue.safe,
              id: data.id,
            };
            queue.conn.send(rs);
            requestChatSafeQueue.delete(data.id);
          }
        }
      }
      if (data.type === "response-chat-safe") {
        const queue = requestChatSafeQueue.get(data.id);
        if (queue) {
          queue.remaining--;
          if (!data.data) queue.safe = false;

          if (queue.remaining === 0) {
            if (waitingMultiuserId === data.id) {
              waitingMultiuserId = "";
              waitingMultiuserSafe = queue.safe;
            } else if (queue.conn) {
              const rs: ResponseChatSafe = {
                type: "response-chat-safe",
                data: queue.safe,
                id: data.id,
              };
              queue.conn.send(rs);
              requestChatSafeQueue.delete(data.id);
            }
          }
        }
      }
    });

    conn.on("close", function () {
      for (let i = 0; i < connections.length; i++) {
        if (connections[i].connectionId === conn.connectionId) {
          connections.splice(i, 1);
          break;
        }
      }
    });
  });
  while (!open) await sleep(100);

  connectionOpen = true;
  ConnectionOpenStore.set(true);
  RoomIdStore.set(roomId);
  alertStore.set({
    type: "none",
    msg: "",
  });
  return;
}

let waitingMultiuserId = "";
let waitingMultiuserSafe = false;
let latestSyncChat: LegacyChat | null = null;

export async function joinMultiuserRoom() {
  //join a room with webrtc
  ConnectionIsHost.set(false);
  alertWait("Loading...");
  const peerJS = await importPeerJS();
  peer = new peerJS.Peer(v4() + "-risuai-multiuser-join");

  peer.on("open", async (id) => {
    const roomId = await alertInput("Enter room id");
    alertWait("Waiting for peerserver to connect...");

    let open = false;
    conn = peer.connect(roomId);
    RoomIdStore.set(roomId);

    conn.on("open", function () {
      alertWait("Waiting for host to accept connection");
      open = true;
      conn.send({
        type: "request-char",
      });
    });

    conn.on("data", async function (data: unknown) {
      if (!isReciveData(data)) return;
      switch (data.type) {
        case "receive-char": {
          // Persist the host's snapshot as a local preview character and
          // activate it so the active-character pipeline can open it.
          const cha = data.data;
          cha.chatPage = 0;
          try {
            const chaId = await createCharacterFromLegacy(cha);
            const sql = await getSqlStorage();
            const [firstChat] = await sql.chat.list(chaId, {
              offset: 0,
              limit: 1,
            });
            selectCharacter(chaId, firstChat?.id ?? null);
          } catch (error) {
            console.warn(
              "[Multiuser] Failed to import host character",
              error,
            );
          }

          break;
        }
        case "receive-asset": {
          saveImage(data.data, data.id);
          break;
        }
        case "receive-chat": {
          const incoming = data.data;
          latestSyncChat = incoming;
          const chaId = activeSelection.chaId;
          const chatId = activeSelection.chatId;
          if (chaId && chatId && incoming) {
            try {
              await saveChatSnapshot(chaId, chatId, {
                ...incoming,
                id: chatId,
              });
            } catch (error) {
              console.warn(
                "[Multiuser] Failed to apply received chat",
                error,
              );
            }
          }
          break;
        }
        case "request-chat-safe": {
          const rs: ResponseChatSafe = {
            type: "response-chat-safe",
            data: !get(doingChat) || data.id === waitingMultiuserId,
            id: data.id,
          };
          conn.send(rs);
          break;
        }
        case "response-chat-safe": {
          if (data.id === waitingMultiuserId) {
            waitingMultiuserId = "";
            waitingMultiuserSafe = data.data;
          }
        }
      }
    });

    conn.on("close", function () {
      alertError("Connection closed");
      connectionOpen = false;
      ConnectionOpenStore.set(false);
      clearActiveSelection();
      selectedCharID.set(-1);
    });

    let waitTime = 0;
    while (!open) {
      await sleep(100);
      waitTime += 100;
      if (waitTime > 10000) {
        alertError("Connection timed out");
        return;
      }
    }
    connectionOpen = true;
    ConnectionOpenStore.set(true);
    alertNormal("Connected");
  });
}

export async function peerSync() {
  if (!connectionOpen) return;
  if (!activeSelection.chaId || !activeSelection.chatId) return;

  await sleep(1);
  const chat = await buildActiveChatPayload();
  if (!chat) return;
  latestSyncChat = chat;
  if (!conn)
  // host user
  {
    for (const connection of connections) {
      connection.send({
        type: "receive-chat",
        data: chat,
      });
    }
  } else {
    conn.send({
      type: "request-chat-sync",
      data: chat,
    } as RequestSync);
  }
}

export async function peerSafeCheck() {
  if (!connectionOpen) return true;

  await sleep(500);
  if (!conn) {
    waitingMultiuserId = v4();
    requestChatSafeQueue.set(waitingMultiuserId, {
      remaining: connections.length,
      safe: true,
    });
    for (const connection of connections) {
      const rs: RequestChatSafe = {
        type: "request-chat-safe",
        id: waitingMultiuserId,
      };
      connection.send(rs);
    }
    while (waitingMultiuserId !== "") await sleep(100);

    return waitingMultiuserSafe;
  } else {
    waitingMultiuserId = v4();
    const rs: RequestChatSafe = {
      type: "request-chat-safe",
      id: waitingMultiuserId,
    };
    conn.send(rs);
    while (waitingMultiuserId !== "") await sleep(100);

    return waitingMultiuserSafe;
  }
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
