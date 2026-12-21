import type { ChatFields, ChatUpdate } from "@risuai/protocol/domain/chat.ts";
import type { JsonObject, JsonValue } from "@risuai/protocol/json.ts";
import isEqual from "lodash/isEqual";

const MUTABLE_CHAT_UPDATE_KEYS: readonly (keyof ChatFields)[] = [
  "note",
  "globalAuthorNoteId",
  "name",
  "localLore",
  "sdData",
  "supaMemoryData",
  "hypaV2Data",
  "lastMemory",
  "suggestMessages",
  "isStreaming",
  "activeStreamingDisplayOptimizationMode",
  "scriptstate",
  "modules",
  "bindedPersona",
  "fmIndex",
  "hypaV3Data",
  "folderId",
  "bookmarks",
  "useLocallySetGlobalVariables",
  "GLGlobalVariables",
  "onboardingDone",
  "btwSessions",
  "activeBtwSessionId",
];

function clonePlainValue(value: unknown): JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    typeof value === "number"
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    const result: JsonValue[] = [];
    for (const item of value) result.push(clonePlainValue(item));
    return result;
  }
  if (typeof value === "object") {
    const copy: JsonObject = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue;
      copy[k] = clonePlainValue(v);
    }
    return copy;
  }
  return null;
}

/**
 * Captures a plain-object snapshot of mutable chat fields safe to compare
 * across Svelte `$state` proxies and in-place trigger mutations.
 * Svelte `$state` 프록시와 트리거의 제자리 변경에도 안전하게 비교할 수 있도록
 * 가변 채팅 필드의 일반 객체 스냅샷을 생성합니다.
 *
 * @param chat - Current chat object to snapshot. 스냅샷을 생성할 현재 채팅 객체입니다.
 * @returns Plain snapshot of mutable chat fields. 가변 채팅 필드의 일반 스냅샷입니다.
 */
export function snapshotChatFields(
  chat: Partial<ChatFields> | null | undefined,
): Partial<ChatFields>;
export function snapshotChatFields(
  chat: Partial<ChatFields> | null | undefined,
): unknown {
  if (!chat) return {};
  const snapshot: JsonObject = {};
  for (const key of MUTABLE_CHAT_UPDATE_KEYS) {
    if (!Object.hasOwn(chat, key)) continue;
    const value = chat[key];
    if (value !== undefined) {
      snapshot[key] = clonePlainValue(value);
    }
  }
  return snapshot;
}

/**
 * Computes a minimal {@link ChatUpdate} containing only mutable chat fields
 * whose values changed between `before` and `after`. Returns `null` when no
 * persisted chat field changed.
 *
 * `before`와 `after` 사이에서 값이 실제로 변경된 가변 채팅 필드만 담은 최소
 * {@link ChatUpdate}를 계산합니다. 영속화 대상 필드에 변경이 없으면 `null`을
 * 반환합니다.
 *
 * @param before - Chat state snapshot captured before mutation. 변경 전 채팅 상태 스냅샷입니다.
 * @param after - Chat state produced after mutation. 변경 후 생성된 채팅 상태입니다.
 * @returns Minimal patch object, or `null` when nothing changed. 최소 패치 객체이며 변경이 없으면 `null`입니다.
 */
export function diffChatUpdate(
  before: Partial<ChatFields> | null | undefined,
  after: Partial<ChatFields> | null | undefined,
): ChatUpdate | null;
export function diffChatUpdate(
  before: Partial<ChatFields> | null | undefined,
  after: Partial<ChatFields> | null | undefined,
): unknown {
  if (!after) return null;
  const patch: JsonObject = {};
  let hasChange = false;

  for (const key of MUTABLE_CHAT_UPDATE_KEYS) {
    if (!Object.hasOwn(after, key)) continue;
    const nextValue = after[key];
    if (nextValue === undefined) continue;
    const prevValue = before?.[key];
    if (isEqual(prevValue, nextValue)) continue;
    patch[key] = clonePlainValue(nextValue);
    hasChange = true;
  }

  return hasChange ? patch : null;
}
