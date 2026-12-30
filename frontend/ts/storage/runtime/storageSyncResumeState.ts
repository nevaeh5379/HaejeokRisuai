import type { StorageSyncDirection } from "@risuai/storage-remote/nodeApiClient";
import { z } from "zod";

const storageSyncResumeStateSchema = z.strictObject({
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

function readDefaultStorage(): StorageSyncResumeStorage | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const store: Partial<StorageSyncResumeStorage> = localStorage;
    if (
      typeof store.getItem !== "function" ||
      typeof store.setItem !== "function" ||
      typeof store.removeItem !== "function"
    ) {
      return null;
    }
    return localStorage;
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



export function loadStorageSyncResumeState(
  storage: StorageSyncResumeStorage | null = defaultStorage(),
): StorageSyncResumeState | null {
  if (!storage) return null;
  try {
    const value: unknown = JSON.parse(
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
