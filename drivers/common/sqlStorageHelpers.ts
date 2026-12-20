import * as fs from "fs/promises";
import {
  createSqlCommitValidator,
  deriveSqlCommitImpact,
  readSqlCommitImpactSink,
} from "../../shared/protocol/src/sqlCommit.ts";
import type {
  NormalizedSqlCommit,
  SqlSettingUpsert,
} from "../../shared/protocol/src/sqlCommit.ts";
import type { JsonValue } from "../../shared/protocol/json.ts";
import {
  parseJsonObject,
  parseJsonValue,
} from "../../shared/protocol/jsonValue.ts";
import { objectProperty } from "../../shared/protocol/objectProperty.ts";
import protocolSettings from "../../shared/protocol/settings.ts";

const DEFAULT_MAX_COLD_STORAGE_KEYS = 250000;
const MAX_COLD_STORAGE_CHATS_PER_CHARACTER = 100000;
const MAX_COLD_STORAGE_MESSAGES_PER_CHAT = 1000000;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COMPAT_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{6,12}$/i;
const LEGACY_PERSONA_MIRROR_KEY_SET: ReadonlySet<string> = new Set(
  protocolSettings.LEGACY_PERSONA_MIRROR_KEYS,
);

/** A single row as returned by any of the supported SQL drivers. */
type SqlRow = { [key: string]: JsonValue };
/** Error constructor used to reject invalid payloads in the vendor dialect. */
type PayloadErrorConstructor = new (message: string) => Error;

export interface SqlStorageHelperOptions {
  PayloadError: PayloadErrorConstructor;
  maxIdLength?: number;
  maxColdStorageKeys?: number;
  allowShortColdStorageKeys?: boolean;
  suppressLegacyReadErrors?: boolean;
}

/** A cold-storage chat object kept inside a character archive. */
type ColdStorageChat = SqlRow & { message?: SqlRow[] };
/** A cold-storage character object kept inside a character archive. */
type ColdStorageCharacter = SqlRow & { chats?: ColdStorageChat[] };
/** Record form of a cold-storage value; exactly one member is populated. */
type ColdStorageRecordValue = SqlRow & {
  character?: ColdStorageCharacter;
  message?: SqlRow[];
};
type ColdStorageValue = SqlRow[] | ColdStorageRecordValue;

/** One chat row derived from a cold-storage archive. */
type SplitColdStorageChat = {
  position: number;
  data: SqlRow;
  fields: string[];
};
/** One message row derived from a cold-storage archive. */
type SplitColdStorageMessage = {
  chatPosition: number;
  position: number;
  data: SqlRow;
  fields: string[];
};
type SplitColdStorageArchive = {
  chats: SplitColdStorageChat[];
  messages: SplitColdStorageMessage[];
  characterFields: string[];
};
type SplitColdStorageValue = SplitColdStorageArchive &
  (
    | { kind: "legacy"; data: SqlRow[] }
    | { kind: "character"; data: SqlRow & { character: SqlRow } }
    | { kind: "chat"; data: SqlRow }
  );

/** File left behind by the pre-relational cold-storage layout. */
type LegacyColdStorageFile = { filename: string; key: string };

export interface SqlStorageHelpers {
  asArray(value: unknown, field?: string): JsonValue[];
  normalizeId(value: unknown, field?: string): string;
  normalizePosition(value: unknown, field?: string): number;
  normalizeData(value: unknown, field?: string): SqlRow & { data: SqlRow };
  normalizeColdStorageKey(value: unknown, field?: string): string;
  validateColdStorageValue(value: unknown): ColdStorageValue;
  splitColdStorageValue(value: unknown): SplitColdStorageValue;
  validateColdStorageKeys(value: unknown, field?: string): string[];
  findLegacyColdStorageFiles(
    savePath: string,
  ): Promise<LegacyColdStorageFile[]>;
  validateSyncPayload(rawPayload: unknown): NormalizedSqlCommit;
  captureSyncCommitImpact(options: unknown, payload: NormalizedSqlCommit): void;
  dedupeRootUpserts<TPayload extends { rootUpserts: SqlSettingUpsert[] }>(
    payload: TPayload,
  ): TPayload;
}

function parseJsonRecordArray(value: JsonValue[]): SqlRow[] | null {
  const result: SqlRow[] = [];
  for (const item of value) {
    const parsed = parseJsonObject(item);
    if (!parsed) return null;
    result.push(parsed);
  }
  return result;
}

function validateColdMessages(
  value: unknown,
  PayloadError: PayloadErrorConstructor,
): SqlRow[] {
  if (value === undefined) return [];
  const parsed = parseJsonValue(value);
  if (!Array.isArray(parsed)) {
    throw new PayloadError("Cold storage message data is invalid");
  }
  if (parsed.length > MAX_COLD_STORAGE_MESSAGES_PER_CHAT) {
    throw new PayloadError("Cold storage chat has too many messages");
  }
  const records = parseJsonRecordArray(parsed);
  if (!records) {
    throw new PayloadError("Cold storage message data is invalid");
  }
  return records;
}

function validateColdChat(
  value: JsonValue,
  PayloadError: PayloadErrorConstructor,
): SqlRow {
  const chat = parseJsonObject(value);
  if (!chat) throw new PayloadError("Cold storage character chat data is invalid");
  validateColdMessages(objectProperty(chat, "message"), PayloadError);
  return chat;
}

function validateColdCharacter(
  record: SqlRow,
  value: unknown,
  PayloadError: PayloadErrorConstructor,
): ColdStorageRecordValue {
  const character = parseJsonObject(value);
  if (!character) {
    throw new PayloadError("Cold storage character data is invalid");
  }
  const rawChats = objectProperty(character, "chats");
  const chats = rawChats === undefined ? [] : rawChats;
  if (!Array.isArray(chats)) {
    throw new PayloadError("Cold storage character data is invalid");
  }
  if (chats.length > MAX_COLD_STORAGE_CHATS_PER_CHARACTER) {
    throw new PayloadError("Cold storage character has too many chats");
  }
  const normalizedChats = chats.map((chat: JsonValue) =>
    validateColdChat(chat, PayloadError),
  );
  return {
    ...record,
    character: { ...character, chats: normalizedChats },
  };
}

function validateColdRecord(
  value: JsonValue,
  PayloadError: PayloadErrorConstructor,
): ColdStorageValue {
  const record = parseJsonObject(value);
  if (!record) {
    throw new PayloadError(
      "Cold storage data must be an array or an object containing character or message data",
    );
  }
  if (Object.hasOwn(record, "character")) {
    return validateColdCharacter(
      record,
      objectProperty(record, "character") ?? null,
      PayloadError,
    );
  }
  const message = objectProperty(record, "message");
  const messages = validateColdMessages(message, PayloadError);
  return { ...record, message: messages };
}

type SplitColdStorageLegacy = Extract<SplitColdStorageValue, { kind: "legacy" }>;

function splitLegacyColdStorage(value: SqlRow[]): SplitColdStorageLegacy {
  return {
    kind: "legacy",
    data: value,
    chats: [],
    messages: [],
    characterFields: [],
  };
}

function splitColdCharacter(
  value: ColdStorageRecordValue,
): SplitColdStorageValue {
  const character = value.character;
  if (!character) {
    throw new Error("Cold storage character data is missing");
  }
  const { chats = [], ...characterData } = character;
  const normalizedChats: SplitColdStorageChat[] = [];
  const normalizedMessages: SplitColdStorageMessage[] = [];
  const chatCount = Math.min(
    chats.length,
    MAX_COLD_STORAGE_CHATS_PER_CHARACTER,
  );
  for (let chatPosition = 0; chatPosition < chatCount; chatPosition++) {
    const chat = chats[chatPosition];
    const { message = [], ...chatData } = chat;
    normalizedChats.push({
      position: chatPosition,
      data: chatData,
      fields: Object.keys(chat),
    });
    const messageCount = Math.min(
      message.length,
      MAX_COLD_STORAGE_MESSAGES_PER_CHAT,
    );
    for (
      let messagePosition = 0;
      messagePosition < messageCount;
      messagePosition++
    ) {
      const messageRow = message[messagePosition];
      normalizedMessages.push({
        chatPosition,
        position: messagePosition,
        data: messageRow,
        fields: Object.keys(messageRow),
      });
    }
  }
  return {
    kind: "character",
    data: { ...value, character: characterData },
    chats: normalizedChats,
    messages: normalizedMessages,
    characterFields: Object.keys(character),
  };
}

function splitColdChat(
  value: ColdStorageRecordValue,
): SplitColdStorageValue {
  const { message = [], ...chatData } = value;
  return {
    kind: "chat",
    data: chatData,
    chats: [{ position: 0, data: {}, fields: Object.keys(value) }],
    messages: message.map((item, position) => ({
      chatPosition: 0,
      position,
      data: item,
      fields: Object.keys(item),
    })),
    characterFields: [],
  };
}

function createColdStorageKeyHelpers(
  PayloadError: PayloadErrorConstructor,
  maxColdStorageKeys: number,
  allowShortColdStorageKeys: boolean,
) {
  const pattern = allowShortColdStorageKeys
    ? COMPAT_UUID_PATTERN
    : UUID_PATTERN;

  function normalizeColdStorageKey(
    value: unknown,
    field = "coldStorageKey",
  ): string {
    if (typeof value !== "string" || !pattern.test(value)) {
      throw new PayloadError(`${field} must be a UUID`);
    }
    return value.toLowerCase();
  }

  function validateColdStorageKeys(value: unknown, field = "keys"): string[] {
    if (value === undefined) return [];
    const parsed = parseJsonValue(value);
    if (!Array.isArray(parsed)) {
      throw new PayloadError(`${field} must be an array`);
    }
    if (parsed.length > maxColdStorageKeys) {
      throw new PayloadError(
        `${field} exceeds the ${maxColdStorageKeys} key limit`,
      );
    }
    return Array.from(
      new Set(
        parsed.map((key: JsonValue) =>
          normalizeColdStorageKey(key, `${field}[]`),
        ),
      ),
    );
  }

  return { normalizeColdStorageKey, validateColdStorageKeys };
}

function validateColdStorageValue(
  value: unknown,
  PayloadError: PayloadErrorConstructor,
): ColdStorageValue {
  const parsed = parseJsonValue(value);
  if (parsed === null) {
    throw new PayloadError(
      "Cold storage data must be an array or an object containing character or message data",
    );
  }
  if (Array.isArray(parsed)) {
    const records = parseJsonRecordArray(parsed);
    if (!records) {
      throw new PayloadError(
        "Cold storage data must be an array or an object containing character or message data",
      );
    }
    return records;
  }
  return validateColdRecord(parsed, PayloadError);
}

function splitColdStorageValue(
  rawValue: unknown,
  PayloadError: PayloadErrorConstructor,
): SplitColdStorageValue {
  const value = validateColdStorageValue(rawValue, PayloadError);
  if (Array.isArray(value)) return splitLegacyColdStorage(value);
  return value.character ? splitColdCharacter(value) : splitColdChat(value);
}

async function findLegacyColdStorageFiles(
  savePath: string,
  pattern: RegExp,
  suppressLegacyReadErrors: boolean,
): Promise<LegacyColdStorageFile[]> {
  try {
    const entries = await fs.readdir(savePath, { withFileTypes: true });
    const candidates: LegacyColdStorageFile[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !/^(?:[0-9a-f]{2})+$/i.test(entry.name)) {
        continue;
      }
      const logicalPath = Buffer.from(entry.name, "hex").toString("utf8");
      if (
        Buffer.from(logicalPath, "utf8").toString("hex") !==
        entry.name.toLowerCase()
      ) {
        continue;
      }
      const match = logicalPath.match(pattern);
      if (match) {
        candidates.push({
          filename: entry.name,
          key: match[1].toLowerCase(),
        });
      }
    }
    return candidates;
  } catch (error: unknown) {
    if (suppressLegacyReadErrors) return [];
    throw error;
  }
}

function createColdStorageHelpers(options: {
  PayloadError: PayloadErrorConstructor;
  maxColdStorageKeys: number;
  allowShortColdStorageKeys: boolean;
  suppressLegacyReadErrors: boolean;
}) {
  const keyHelpers = createColdStorageKeyHelpers(
    options.PayloadError,
    options.maxColdStorageKeys,
    options.allowShortColdStorageKeys,
  );
  const patternSource = options.allowShortColdStorageKeys
    ? COMPAT_UUID_PATTERN
    : UUID_PATTERN;
  const pathPattern = new RegExp(
    `^coldstorage/(${patternSource.source.slice(1, -1)})$`,
    "i",
  );
  return {
    ...keyHelpers,
    validateColdStorageValue: (value: unknown) =>
      validateColdStorageValue(value, options.PayloadError),
    splitColdStorageValue: (value: unknown) =>
      splitColdStorageValue(value, options.PayloadError),
    findLegacyColdStorageFiles: (savePath: string) =>
      findLegacyColdStorageFiles(
        savePath,
        pathPattern,
        options.suppressLegacyReadErrors,
      ),
  };
}

function normalizeArray(
  value: unknown,
  field: string | undefined,
  PayloadError: PayloadErrorConstructor,
): JsonValue[] {
  if (value === undefined) return [];
  const parsed = parseJsonValue(value);
  if (!Array.isArray(parsed)) {
    throw new PayloadError(`${field ?? "value"} must be an array`);
  }
  return parsed;
}

function normalizeId(
  value: unknown,
  field: string | undefined,
  PayloadError: PayloadErrorConstructor,
  maxIdLength: number,
): string {
  const label = field ?? "id";
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > maxIdLength
  ) {
    throw new PayloadError(
      `${label} must be a non-empty string of at most ${maxIdLength} characters`,
    );
  }
  return value;
}

function normalizePosition(
  value: unknown,
  field: string | undefined,
  PayloadError: PayloadErrorConstructor,
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0
  ) {
    throw new PayloadError(
      `${field ?? "position"} must be a non-negative integer`,
    );
  }
  return value;
}

function normalizeData(
  value: unknown,
  field: string | undefined,
  PayloadError: PayloadErrorConstructor,
) {
  const row = parseJsonObject(value);
  const data = parseJsonObject(objectProperty(row ?? {}, "data"));
  if (!row || !data) {
    throw new PayloadError(`${field ?? "data"} must be a JSON object`);
  }
  return { ...row, data };
}

function createSyncHelpers(
  PayloadError: PayloadErrorConstructor,
  maxIdLength: number,
) {
  const validateProtocolSyncPayload = createSqlCommitValidator({
    PayloadError,
    maxIdLength,
  });
  const validateSyncPayload = (rawPayload: unknown): NormalizedSqlCommit => {
    const payload = validateProtocolSyncPayload(rawPayload);
    const legacyUpsert = payload.rootUpserts.find((upsert) =>
      LEGACY_PERSONA_MIRROR_KEY_SET.has(upsert.key),
    );
    if (legacyUpsert) {
      throw new PayloadError(
        `${legacyUpsert.key} is a legacy persona mirror and cannot be persisted`,
      );
    }
    return payload;
  };
  const captureSyncCommitImpact = (
    options: unknown,
    payload: NormalizedSqlCommit,
  ): void => {
    const sink = readSqlCommitImpactSink(options);
    if (!sink) return;
    sink(deriveSqlCommitImpact(payload));
  };
  return { validateSyncPayload, captureSyncCommitImpact };
}

function dedupeRootUpserts<
  TPayload extends { rootUpserts: SqlSettingUpsert[] },
>(payload: TPayload): TPayload {
  const seen = new Set<string>();
  for (let index = payload.rootUpserts.length - 1; index >= 0; index--) {
    const key = payload.rootUpserts[index].key;
    if (seen.has(key)) payload.rootUpserts.splice(index, 1);
    else seen.add(key);
  }
  return payload;
}

/** Creates SQL-dialect-independent payload validation helpers. */
export function createSqlStorageHelpers({
  PayloadError,
  maxIdLength = 4000,
  maxColdStorageKeys = DEFAULT_MAX_COLD_STORAGE_KEYS,
  allowShortColdStorageKeys = false,
  suppressLegacyReadErrors = false,
}: SqlStorageHelperOptions): SqlStorageHelpers {
  if (typeof PayloadError !== "function") {
    throw new TypeError("PayloadError must be an error constructor");
  }
  const cold = createColdStorageHelpers({
    PayloadError,
    maxColdStorageKeys,
    allowShortColdStorageKeys,
    suppressLegacyReadErrors,
  });
  const sync = createSyncHelpers(PayloadError, maxIdLength);

  return {
    asArray: (value: unknown, field?: string) =>
      normalizeArray(value, field, PayloadError),
    normalizeId: (value: unknown, field?: string) =>
      normalizeId(value, field, PayloadError, maxIdLength),
    normalizePosition: (value: unknown, field?: string) =>
      normalizePosition(value, field, PayloadError),
    normalizeData: (value: unknown, field?: string) =>
      normalizeData(value, field, PayloadError),
    normalizeColdStorageKey: cold.normalizeColdStorageKey,
    validateColdStorageValue: cold.validateColdStorageValue,
    splitColdStorageValue: cold.splitColdStorageValue,
    validateColdStorageKeys: cold.validateColdStorageKeys,
    findLegacyColdStorageFiles: cold.findLegacyColdStorageFiles,
    validateSyncPayload: sync.validateSyncPayload,
    captureSyncCommitImpact: sync.captureSyncCommitImpact,
    dedupeRootUpserts,
  };
}
