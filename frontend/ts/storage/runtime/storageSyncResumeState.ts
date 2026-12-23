import type { StorageSyncDirection } from "@risuai/storage-remote/nodeApiClient";
import { z } from "zod";

const storageMethodsSchema = z.object({
  getItem: z.function(),
  setItem: z.function(),
  removeItem: z.function(),
});

const storageSyncResumeStateSchema = z.object({
  version: z.literal(1),
  serverOrigin: z.string(),
  sessionId: z.string(),
  direction: z.enum(["local-to-remote", "remote-to-local"]),
  sourceRevision: z.number().int().refine(Number.isSafeInteger),
  createdAt: z.number().finite(),
});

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
  if (typeof localStorage === "undefined") return null;
  const candidate: unknown = localStorage;
  if (candidate === null || typeof candidate !== "object") return null;
  try {
    const parsed = storageMethodsSchema.safeParse(candidate);
    if (!parsed.success) return null;
    const { getItem, setItem, removeItem } = parsed.data;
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

function parseResumeState(value: unknown): StorageSyncResumeState | null {
  const parsed = storageSyncResumeStateSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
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
