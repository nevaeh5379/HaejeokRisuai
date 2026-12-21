import type { StorageSyncDirection } from "@risuai/storage-remote/nodeApiClient";
import { objectProperty } from "@risuai/protocol/objectProperty.ts";

const STORAGE_SYNC_RESUME_KEY = "risuai.storageSync.resume.v1";

export interface StorageSyncResumeState {
  version: 1;
  serverOrigin: string;
  sessionId: string;
  direction: StorageSyncDirection;
  sourceRevision: number;
  createdAt: number;
}

export type StorageSyncResumeStorage = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem"
>;

function callStorageMethod(
  fn: unknown,
  receiver: object,
  args: string[],
): unknown {
  if (typeof fn !== "function") return undefined;
  return Reflect.apply(fn, receiver, args);
}

function readDefaultStorage(): StorageSyncResumeStorage | null {
  const candidate = objectProperty(globalThis, "localStorage");
  if (candidate === null || typeof candidate !== "object") return null;
  try {
    const getItem = objectProperty(candidate, "getItem");
    const setItem = objectProperty(candidate, "setItem");
    const removeItem = objectProperty(candidate, "removeItem");
    if (
      typeof getItem !== "function" ||
      typeof setItem !== "function" ||
      typeof removeItem !== "function"
    ) {
      return null;
    }
    return {
      getItem: (key) => {
        const value = callStorageMethod(getItem, candidate, [key]);
        return typeof value === "string" ? value : null;
      },
      setItem: (key, value) => {
        callStorageMethod(setItem, candidate, [key, value]);
      },
      removeItem: (key) => {
        callStorageMethod(removeItem, candidate, [key]);
      },
    };
  } catch {
    return null;
  }
}

function defaultStorage(): StorageSyncResumeStorage | null {
  return readDefaultStorage();
}

function parseResumeDirection(value: unknown): StorageSyncDirection | null {
  if (value === "local-to-remote") return "local-to-remote";
  if (value === "remote-to-local") return "remote-to-local";
  return null;
}

function parseSafeInteger(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) return null;
  return value;
}

function parseFiniteNumber(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return value;
}

function parseResumeState(value: unknown): StorageSyncResumeState | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const version = objectProperty(value, "version");
  if (version !== 1) return null;
  const serverOrigin = objectProperty(value, "serverOrigin");
  if (typeof serverOrigin !== "string") return null;
  const sessionId = objectProperty(value, "sessionId");
  if (typeof sessionId !== "string") return null;
  const direction = parseResumeDirection(objectProperty(value, "direction"));
  if (!direction) return null;
  const sourceRevision = parseSafeInteger(
    objectProperty(value, "sourceRevision"),
  );
  if (sourceRevision === null) return null;
  const createdAt = parseFiniteNumber(objectProperty(value, "createdAt"));
  if (createdAt === null) return null;
  return {
    version: 1,
    serverOrigin,
    sessionId,
    direction,
    sourceRevision,
    createdAt,
  };
}

function parseJsonValue(text: string): unknown {
  const value: unknown = JSON.parse(text);
  return value;
}

export function loadStorageSyncResumeState(
  storage: StorageSyncResumeStorage | null = defaultStorage(),
): StorageSyncResumeState | null {
  if (!storage) return null;
  try {
    const value = parseJsonValue(
      storage.getItem(STORAGE_SYNC_RESUME_KEY) ?? "null",
    );
    return parseResumeState(value);
  } catch {
    return null;
  }
}

export function saveStorageSyncResumeState(
  state: StorageSyncResumeState,
  storage: StorageSyncResumeStorage | null = defaultStorage(),
): void {
  if (!storage) return;
  storage.setItem(STORAGE_SYNC_RESUME_KEY, JSON.stringify(state));
}

export function clearStorageSyncResumeState(
  sessionId?: string,
  storage: StorageSyncResumeStorage | null = defaultStorage(),
): void {
  if (!storage) return;
  if (
    !sessionId ||
    loadStorageSyncResumeState(storage)?.sessionId === sessionId
  ) {
    storage.removeItem(STORAGE_SYNC_RESUME_KEY);
  }
}
