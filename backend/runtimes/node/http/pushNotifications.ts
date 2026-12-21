"use strict";

import * as fs from "fs";
import * as fsp from "fs/promises";
import * as path from "path";
import webpush from "web-push";
import { z } from "zod";
import type { JsonValue } from "../../../../shared/protocol/json.ts";
import {
  parseJsonObject,
  parseJsonValue,
} from "../../../../shared/protocol/jsonValue.ts";

const pushErrorSchema = z.object({
  code: z.unknown().optional(),
  statusCode: z.unknown().optional(),
});

const SUBSCRIPTIONS_FILE = "push-subscriptions.json";
// A subscription whose push endpoint keeps failing (expired/unsubscribed)
// gets dropped after this many consecutive failures.
const MAX_ENDPOINT_FAILURES = 3;
const TTL = 60 * 60 * 12; // 12h: a finished generation is not news after that

type VapidKeyPair = { publicKey: string; privateKey: string };

type PushSubscriptionKeys = { p256dh: string; auth: string };

type PushSubscriptionRecord = {
  endpoint: string;
  keys: PushSubscriptionKeys;
  failures: number;
  chatIds: Set<string>;
};

type PushSubscriptionResult = { success: true } | { error: string };

type PushLogger = {
  info?: (message: string, ...data: (JsonValue | object)[]) => void;
  warn?: (message: string, ...data: (JsonValue | object)[]) => void;
};

type PushManagerOptions = {
  saveDir?: string;
  logger?: PushLogger;
};

type NotifyChatResponseInput = {
  title?: unknown;
  body?: unknown;
  chatId?: unknown;
  characterId?: unknown;
  generationId?: unknown;
};

type ChatResponsePayload = {
  type: "chat-response";
  title: string;
  body: string;
  chatId: string | null;
  characterId: string | null;
  generationId: string | null;
  sentAt: number;
};

/** Mutable state shared by the manager helper functions. */
type PushManagerState = {
  filePath: string;
  vapidPrivateKeyPath: string;
  vapidPublicKeyPath: string;
  logger: PushLogger;
  subscriptions: Map<string, PushSubscriptionRecord>;
  vapidKeys: VapidKeyPair | null;
};

type PushNotificationManager = {
  updateSubscription(subscription: unknown): PushSubscriptionResult;
  removeSubscription(subscription: unknown): PushSubscriptionResult;
  notifyChatResponse(input: NotifyChatResponseInput): Promise<{ sent: number }>;
  ensureVapidKeys(): Promise<VapidKeyPair>;
  readonly vapidPublicKey: string | null;
  readonly size: number;
  close(): Promise<void>;
};

function normalizeTitle(value: unknown): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed || "RisuAI";
}

function normalizeBody(value: unknown, fallback?: string): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) return fallback || "Response ready";
  return trimmed.length > 320 ? `${trimmed.slice(0, 319)}…` : trimmed;
}

function generateVapidKeys(): VapidKeyPair {
  return webpush.generateVAPIDKeys();
}

/**
 * Extracts known error properties from an unknown thrown error object.
 * 알 수 없는 예외 객체에서 알려진 오류 속성을 추출한다.
 *
 * @param error - Unknown error value. 알 수 없는 예외 값.
 * @returns Parsed error fields, or null when not an object. 파싱된 오류 필드, 객체가 아니면 null.
 */
function parsePushError(error: unknown) {
  const parsed = pushErrorSchema.safeParse(error);
  return parsed.success ? parsed.data : null;
}

function toLoggable(value: unknown): JsonValue | object {
  if (value instanceof Error) return value;
  const parsed = parseJsonValue(value);
  return parsed === null ? String(value) : parsed;
}

function normalizeSubscription(
  value: unknown,
): PushSubscriptionRecord | null {
  const payload = parseJsonObject(value);
  if (!payload) return null;
  const endpoint = payload.endpoint;
  if (typeof endpoint !== "string" || !endpoint.startsWith("https://")) {
    return null;
  }
  const keys = parseJsonObject(payload.keys);
  if (!keys) return null;
  const p256dh = keys.p256dh;
  const auth = keys.auth;
  if (typeof p256dh !== "string" || typeof auth !== "string") return null;
  return {
    endpoint,
    keys: { p256dh, auth },
    failures: 0,
    chatIds: new Set(),
  };
}

function readChatIds(value: unknown): string[] {
  const payload = parseJsonObject(value);
  const chatIds = payload ? payload.chatIds : undefined;
  if (!Array.isArray(chatIds)) return [];
  return chatIds.flatMap((chatId) =>
    typeof chatId === "string" ? [chatId] : [],
  );
}

function loadVapidKeys(state: PushManagerState): VapidKeyPair | null {
  if (state.vapidKeys) return state.vapidKeys;
  try {
    state.vapidKeys = {
      publicKey: fs.readFileSync(state.vapidPublicKeyPath, "utf8").trim(),
      privateKey: fs.readFileSync(state.vapidPrivateKeyPath, "utf8").trim(),
    };
    return state.vapidKeys;
  } catch {
    return null;
  }
}

async function ensureVapidKeys(
  state: PushManagerState,
): Promise<VapidKeyPair> {
  const cached = loadVapidKeys(state);
  if (cached) return cached;
  const generated = webpush.generateVAPIDKeys();
  state.vapidKeys = generated;
  await Promise.all([
    fsp.writeFile(state.vapidPrivateKeyPath, generated.privateKey + "\n", {
      mode: 0o600,
    }),
    fsp.writeFile(state.vapidPublicKeyPath, generated.publicKey + "\n"),
  ]);
  state.logger.info?.("[push] generated new VAPID keys");
  return generated;
}

async function persistSubscriptions(state: PushManagerState): Promise<void> {
  const snapshot = JSON.stringify(
    Array.from(state.subscriptions.values(), (sub) => ({
      endpoint: sub.endpoint,
      keys: sub.keys,
      chatIds: [...sub.chatIds],
    })),
    null,
    2,
  );
  const tmp = `${state.filePath}.tmp`;
  await fsp.writeFile(tmp, snapshot, { mode: 0o600 });
  await fsp.rename(tmp, state.filePath);
}

function applySubscription(
  state: PushManagerState,
  record: PushSubscriptionRecord,
): void {
  const existing = state.subscriptions.get(record.endpoint);
  if (existing) {
    existing.keys = record.keys;
    existing.failures = 0;
    return;
  }
  state.subscriptions.set(record.endpoint, record);
}

function updateSubscription(
  state: PushManagerState,
  subscription: unknown,
): PushSubscriptionResult {
  const record = normalizeSubscription(subscription);
  if (!record) return { error: "Invalid subscription payload" };
  applySubscription(state, record);
  return { success: true };
}

function removeSubscription(
  state: PushManagerState,
  subscription: unknown,
): PushSubscriptionResult {
  const payload = parseJsonObject(subscription);
  const endpoint = payload ? payload.endpoint : undefined;
  if (typeof endpoint !== "string") {
    return { error: "Invalid subscription payload" };
  }

  state.subscriptions.delete(endpoint);
  return { success: true };
}

function loadPersistedSubscriptions(state: PushManagerState): void {
  let snapshot: JsonValue | null;
  try {
    snapshot = parseJsonValue(
      JSON.parse(fs.readFileSync(state.filePath, "utf8")),
    );
  } catch (error) {
    if (parsePushError(error)?.code !== "ENOENT") {
      state.logger.warn?.(
        "[push] failed to load subscriptions",
        toLoggable(error),
      );
    }

    return;
  }
  if (!Array.isArray(snapshot)) {
    state.logger.warn?.("[push] ignored invalid subscription snapshot");
    return;
  }
  for (const persisted of snapshot) {
    const record = normalizeSubscription(persisted);
    if (!record) continue;
    applySubscription(state, record);
    const subscription = state.subscriptions.get(record.endpoint);
    if (subscription) {
      subscription.chatIds = new Set(readChatIds(persisted));
    }
  }
}

async function sendNotification(
  state: PushManagerState,
  subscription: PushSubscriptionRecord,
  payload: ChatResponsePayload,
): Promise<boolean> {
  const keys = loadVapidKeys(state);
  if (!keys) return false;
  try {
    await webpush.sendNotification(
      { endpoint: subscription.endpoint, keys: subscription.keys },
      JSON.stringify(payload),
      {
        vapidDetails: {
          subject: "mailto:risuai@noreply.local",
          publicKey: keys.publicKey,
          privateKey: keys.privateKey,
        },
        TTL,
      },
    );
    subscription.failures = 0;
    return true;
  } catch (error) {
    const rawStatusCode = parsePushError(error)?.statusCode;
    const statusCode =
      typeof rawStatusCode === "number" ? rawStatusCode : undefined;
    if (statusCode === 404 || statusCode === 410) {
      state.subscriptions.delete(subscription.endpoint);
    } else {
      subscription.failures += 1;
      if (subscription.failures >= MAX_ENDPOINT_FAILURES) {
        state.subscriptions.delete(subscription.endpoint);
      }
    }
    state.logger.warn?.(
      "[push] send failed",
      statusCode ?? toLoggable(error),
    );
    return false;
  }
}

/**
 * Notifies every subscription about a finished generation. chatId lets the
 * client-side service worker skip duplicates the page already showed.
 */
function buildChatResponsePayload(
  input: NotifyChatResponseInput,
): ChatResponsePayload {
  return {
    type: "chat-response",
    title: normalizeTitle(input.title),
    body: normalizeBody(input.body),
    chatId: typeof input.chatId === "string" ? input.chatId : null,
    characterId:
      typeof input.characterId === "string" ? input.characterId : null,
    generationId:
      typeof input.generationId === "string" ? input.generationId : null,
    sentAt: Date.now(),
  };
}

async function notifyChatResponse(
  state: PushManagerState,
  input: NotifyChatResponseInput,
): Promise<{ sent: number }> {
  if (state.subscriptions.size === 0) return { sent: 0 };
  if (!loadVapidKeys(state)) return { sent: 0 };
  const payload = buildChatResponsePayload(input);
  let sent = 0;
  let hasFailures = false;
  for (const subscription of state.subscriptions.values()) {
    const delivered = await sendNotification(state, subscription, payload);
    if (delivered) sent += 1;

    if (
      subscription.failures > 0 &&
      state.subscriptions.has(subscription.endpoint)
    ) {
      hasFailures = true;
    }
  }
  if (hasFailures) void persistSubscriptions(state).catch(() => {});

  return { sent };
}

async function closeStore(state: PushManagerState): Promise<void> {
  await persistSubscriptions(state).catch(() => {});
}

/**
 * Server-side Web Push delivery for chat generation completions.
 *
 * The page cannot fire notifications while the browser has suspended it, so
 * the server sends the "response ready" push itself; the service worker
 * receives it and shows the OS notification.
 */
function createPushNotificationManager(
  options: PushManagerOptions = {},
): PushNotificationManager {
  const saveDir = options.saveDir || process.cwd();
  const state: PushManagerState = {
    filePath: path.join(saveDir, SUBSCRIPTIONS_FILE),
    vapidPrivateKeyPath: path.join(saveDir, "__vapid_private_key.pem"),
    vapidPublicKeyPath: path.join(saveDir, "__vapid_public_key.txt"),
    logger: options.logger ?? console,
    subscriptions: new Map(),
    vapidKeys: null,
  };

  loadPersistedSubscriptions(state);

  return {
    updateSubscription: (subscription) =>
      updateSubscription(state, subscription),
    removeSubscription: (subscription) =>
      removeSubscription(state, subscription),
    notifyChatResponse: (input) => notifyChatResponse(state, input),
    ensureVapidKeys: () => ensureVapidKeys(state),
    get vapidPublicKey() {
      return loadVapidKeys(state)?.publicKey ?? null;
    },
    get size() {
      return state.subscriptions.size;
    },
    close: () => closeStore(state),
  };
}

export {
  createPushNotificationManager,
  generateVapidKeys,
  type PushNotificationManager,
  type PushSubscriptionResult,
};