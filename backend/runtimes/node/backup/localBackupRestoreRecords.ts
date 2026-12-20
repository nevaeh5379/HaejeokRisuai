import { objectProperty } from "../../../../shared/protocol/objectProperty.ts";
import type { RestoreRecord } from "../../../../shared/storage/src/sqlStorage.ts";

/** Reads one required string property. 필수 문자열 속성 하나를 읽습니다. */
function readString(value: object, key: string): string | null {
  const property = objectProperty(value, key);
  return typeof property === "string" ? property : null;
}

/** Reads one optional string property. 선택 문자열 속성 하나를 읽습니다. */
function readOptionalString(value: object, key: string): string | undefined {
  const property = objectProperty(value, key);
  return typeof property === "string" ? property : undefined;
}

/** Reads one required number property. 필수 숫자 속성 하나를 읽습니다. */
function readNumber(value: object, key: string): number | null {
  const property = objectProperty(value, key);
  return typeof property === "number" ? property : null;
}

/** Parses one `author-note` record. `author-note` 레코드 하나를 파싱합니다. */
function parseAuthorNote(value: object): RestoreRecord | null {
  const data = objectProperty(value, "data");
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const id = readString(data, "id");
  const name = readString(data, "name");
  const content = readString(data, "content");
  const contentHash = readString(data, "contentHash");
  const updatedAt = readNumber(data, "updatedAt");
  if (
    id === null ||
    name === null ||
    content === null ||
    contentHash === null ||
    updatedAt === null
  ) {
    return null;
  }
  return {
    type: "author-note",
    data: { id, name, content, contentHash, updatedAt },
  };
}

/** Parses one `author-note-settings` record. `author-note-settings` 레코드 하나를 파싱합니다. */
function parseAuthorNoteSettings(value: object): RestoreRecord | null {
  const allowScriptWrite = objectProperty(value, "allowScriptWrite");
  if (typeof allowScriptWrite !== "boolean") return null;
  return { type: "author-note-settings", allowScriptWrite };
}

/** Parses one `meta` record. `meta` 레코드 하나를 파싱합니다. */
function parseMeta(value: object): RestoreRecord | null {
  if (objectProperty(value, "formatVersion") !== 1) return null;
  const revision = readNumber(value, "revision");
  if (revision === null) return null;
  return { type: "meta", formatVersion: 1, revision };
}

/** Parses one keyed record with an opaque value. 불투명 값을 가진 키 레코드 하나를 파싱합니다. */
function parseKeyed(
  value: object,
  type: "setting" | "plugin-storage",
): RestoreRecord | null {
  const key = readString(value, "key");
  if (key === null) return null;
  const data = objectProperty(value, "value");
  if (type === "setting") {
    return { type: "setting", key, value: data };
  }
  return { type: "plugin-storage", key, value: data };
}

/** Parses one positioned record with opaque data. 불투명 데이터를 가진 위치 기반 레코드 하나를 파싱합니다. */
function parsePositioned(
  value: object,
  type: "module" | "preset" | "character",
): RestoreRecord | null {
  const id = readString(value, "id");
  const position = readNumber(value, "position");
  if (id === null || position === null) return null;
  const data = objectProperty(value, "data");
  if (type === "module") {
    return { type: "module", position, id, data };
  }
  if (type === "preset") {
    return { type: "preset", position, id, data };
  }
  return { type: "character", position, id, data };
}

/** Parses one `plugin` record. `plugin` 레코드 하나를 파싱합니다. */
function parsePlugin(value: object): RestoreRecord | null {
  const id = readString(value, "id");
  const position = readNumber(value, "position");
  const script = readString(value, "script");
  if (id === null || position === null || script === null) return null;
  return {
    type: "plugin",
    position,
    id,
    data: objectProperty(value, "data"),
    script,
  };
}

/** Parses one `chat` record. `chat` 레코드 하나를 파싱합니다. */
function parseChat(value: object): RestoreRecord | null {
  const characterId = readString(value, "characterId");
  const id = readString(value, "id");
  const position = readNumber(value, "position");
  if (characterId === null || id === null || position === null) return null;
  return {
    type: "chat",
    characterId,
    position,
    id,
    data: objectProperty(value, "data"),
  };
}

/** Parses one `branch` record. `branch` 레코드 하나를 파싱합니다. */
function parseBranch(value: object): RestoreRecord | null {
  const chatId = readString(value, "chatId");
  if (chatId === null) return null;
  return { type: "branch", chatId, data: objectProperty(value, "data") };
}

/** Parses one `active-branch` record. `active-branch` 레코드 하나를 파싱합니다. */
function parseActiveBranch(value: object): RestoreRecord | null {
  const chatId = readString(value, "chatId");
  const branchId = readString(value, "branchId");
  if (chatId === null || branchId === null) return null;
  return { type: "active-branch", chatId, branchId };
}

/** Parses one `message` record. `message` 레코드 하나를 파싱합니다. */
function parseMessage(value: object): RestoreRecord | null {
  const chatId = readString(value, "chatId");
  const id = readString(value, "id");
  const position = readNumber(value, "position");
  const originBranchId = readString(value, "originBranchId");
  if (chatId === null || id === null || position === null) return null;
  if (originBranchId === null) return null;
  return {
    type: "message",
    chatId,
    id,
    position,
    parentMessageId: readOptionalString(value, "parentMessageId"),
    originBranchId,
    data: objectProperty(value, "data"),
  };
}

/** Parses one `cold-storage` record. `cold-storage` 레코드 하나를 파싱합니다. */
function parseColdStorage(value: object): RestoreRecord | null {
  const key = readString(value, "key");
  const stored = readString(value, "value");
  if (key === null || stored === null) return null;
  return { type: "cold-storage", key, value: stored };
}

/** Parses the remaining restore record types. 나머지 복원 레코드 종류를 파싱합니다. */
function parseRemainingRestoreRecord(
  value: object,
  type: string,
): RestoreRecord | null {
  if (type === "chat") return parseChat(value);
  if (type === "branch") return parseBranch(value);
  if (type === "active-branch") return parseActiveBranch(value);
  if (type === "message") return parseMessage(value);
  if (type === "cold-storage") return parseColdStorage(value);
  return null;
}

/** Dispatches one restore record by its declared type. 선언된 종류별로 복원 레코드 하나를 분배합니다. */
function parseRestoreRecordOfType(
  value: object,
  type: string,
): RestoreRecord | null {
  if (type === "author-note") return parseAuthorNote(value);
  if (type === "author-note-settings") return parseAuthorNoteSettings(value);
  if (type === "meta") return parseMeta(value);
  if (type === "setting" || type === "plugin-storage") {
    return parseKeyed(value, type);
  }
  if (type === "plugin") return parsePlugin(value);
  if (type === "module" || type === "preset" || type === "character") {
    return parsePositioned(value, type);
  }
  return parseRemainingRestoreRecord(value, type);
}

/**
 * Parses a streamed backup record into the restore contract.
 *
 * The stream parser yields self-describing records; this re-validates the
 * shape without type predicates and returns null for anything unrecognized.
 * 스트림 파서는 자기 서술적 레코드를 산출합니다; 여기서는 타입 술어 없이 형태를
 * 다시 검증하며, 알 수 없는 값에는 null을 반환합니다.
 *
 * @param value - Record from the stream parser. 스트림 파서가 만든 레코드입니다.
 * @returns The restore record, or null. 복원 레코드, 또는 null입니다.
 */
export function parseRestoreRecord(value: unknown): RestoreRecord | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const type = objectProperty(value, "type");
  if (typeof type !== "string") return null;
  return parseRestoreRecordOfType(value, type);
}