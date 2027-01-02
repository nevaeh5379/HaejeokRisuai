import { z } from "zod";
import {
  chatTabGroupListSchema,
  chatTabListSchema,
} from "./tauriChatTabParsing";

/**
 * Reads and parses JSON from localStorage with a concrete Zod schema,
 * returning null when absent, unreadable, or invalid.
 * localStorage에서 JSON을 읽어 구체적인 Zod 스키마로 파싱하고, 없거나
 * 읽을 수 없거나 유효하지 않으면 null을 반환함.
 */
export function readStoredJson<T>(
  key: string,
  schema: z.ZodType<T>,
): T | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const value = localStorage.getItem(key);
    if (!value) return null;
    const parsed = schema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Serializes a value into localStorage, warning on persistence failure.
 * 값을 직렬화해 localStorage에 저장하고 실패 시 경고를 출력함.
 */
export function writeStorage(key: string, value: object): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    console.warn(
      "[TauriChatWorkspace] Failed to persist workspace state",
      error,
    );
  }
}

/**
 * Removes a key from localStorage, ignoring failures.
 * localStorage에서 키를 제거하고 실패는 무시함.
 */
export function removeStorage(key: string): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

const workspaceBoundsSchema = z.strictObject({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});

export const tabsSnapshotSchema = z.strictObject({
  tabs: chatTabListSchema,
  groups: chatTabGroupListSchema,
  focusedGroupId: z.string(),
});

const workspaceWindowStateSchema = z.strictObject({
  id: z.string(),
  kind: z.enum(["main", "auxiliary"]),
  tabs: tabsSnapshotSchema,
  bounds: workspaceBoundsSchema.optional(),
});

export const workspaceSnapshotSchema = z.strictObject({
  version: z.literal(1),
  windows: z.array(workspaceWindowStateSchema),
});
