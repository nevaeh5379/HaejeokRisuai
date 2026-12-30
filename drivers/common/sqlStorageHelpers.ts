import { z } from "zod";
import {
  createSqlCommitValidator,
  deriveSqlCommitImpact,
  readSqlCommitImpactSink,
} from "../../shared/protocol/src/sqlCommit.ts";
import type {
  NormalizedSqlCommit,
  SqlSettingUpsert,
} from "../../shared/protocol/src/sqlCommit.ts";
import protocolSettings from "../../shared/protocol/settings.ts";
import {
  characterDataSchema,
  chatDataSchema,
  messageDataSchema,
  type SqlCharacterData,
  type SqlChatData,
  type SqlMessageData,
} from "../../shared/protocol/src/sqlCommitPayloadSchemas.ts";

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

/** One cold-storage message row validated at the persistence boundary. 저장 경계에서 검증된 콜드 스토리지 메시지 행. */
const coldStorageMessageListSchema = z.array(messageDataSchema);

/** One chat row nested inside a cold-storage character record. */
const coldStorageChatSchema = z.strictObject({
  ...chatDataSchema.shape,
  message: coldStorageMessageListSchema.optional(),
});

/** One character row nested inside a cold-storage record. */
const coldStorageCharacterSchema = z.strictObject({
  ...characterDataSchema.shape,
  chats: z.array(coldStorageChatSchema).optional(),
});

/** Record form of a cold-storage value; exactly one member is populated. */
const coldStorageRecordSchema = z.strictObject({
  ...chatDataSchema.shape,
  character: coldStorageCharacterSchema.optional(),
  message: coldStorageMessageListSchema.optional(),
});

/** Validated object form of a cold-storage value. 콜드 스토리지 값의 검증된 객체 형태. */
type ColdStorageRecordValue = z.infer<typeof coldStorageRecordSchema>;
type ColdStorageValue = SqlMessageData[] | ColdStorageRecordValue;


/** Error constructor used to reject invalid payloads in the vendor dialect. */
type PayloadErrorConstructor = new (message: string) => Error;

export interface SqlStorageHelperOptions {
  PayloadError: PayloadErrorConstructor;
  maxIdLength?: number;
  maxColdStorageKeys?: number;
  allowShortColdStorageKeys?: boolean;
  suppressLegacyReadErrors?: boolean;
}

/** One chat row derived from a cold-storage archive. */
type SplitColdStorageChat = {
  position: number;
  data: SqlChatData;
  fields: string[];
};
/** One message row derived from a cold-storage archive. */
type SplitColdStorageMessage = {
  chatPosition: number;
  position: number;
  data: SqlMessageData;
  fields: string[];
};
type SplitColdStorageArchive = {
  chats: SplitColdStorageChat[];
  messages: SplitColdStorageMessage[];
  characterFields: string[];
};
type SplitColdStorageValue = SplitColdStorageArchive &
  (
    | { kind: "legacy"; data: SqlMessageData[] }
    | { kind: "character"; data: { character: SqlCharacterData } }
    | { kind: "chat"; data: SqlChatData }
  );

/** File left behind by the pre-relational cold-storage layout. */
type LegacyColdStorageFile = { filename: string; key: string };

export interface SqlStorageHelpers {
  normalizeId(value: unknown, field?: string): string;
  normalizePosition(value: unknown, field?: string): number;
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

/**
 * Validates a cold-storage message row array with the configured limit.
 * 설정된 한도로 콜드 스토리지 메시지 행 배열을 검증한다.
 *
 * @param value - Raw message row array. 원시 메시지 행 배열.
 * @param PayloadError - Payload error constructor. 페이로드 오류 생성자.
 * @returns Validated message rows. 검증된 메시지 행.
 */
function parseColdMessageRows(
  value: unknown,
  PayloadError: PayloadErrorConstructor,
): SqlMessageData[] {
  if (!Array.isArray(value)) {
    throw new PayloadError("Cold storage message data is invalid");
  }
  if (value.length > MAX_COLD_STORAGE_MESSAGES_PER_CHAT) {
    throw new PayloadError("Cold storage chat has too many messages");
  }
  return coldStorageMessageListSchema.parse(value);
}

/**
 * Validates the object form of a cold-storage value.
 * 콜드 스토리지 값의 객체 형태를 검증한다.
 *
 * @param value - Raw record candidate. 원시 레코드 후보.
 * @param PayloadError - Payload error constructor. 페이로드 오류 생성자.
 * @returns Validated cold-storage record. 검증된 콜드 스토리지 레코드.
 */
function validateColdRecord(
  value: unknown,
  PayloadError: PayloadErrorConstructor,
): ColdStorageValue {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new PayloadError(
      "Cold storage data must be an array or an object containing character or message data",
    );
  }
  const record = coldStorageRecordSchema.parse(value);
  if (record.character !== undefined) {
    return record;
  }
  const message = record.message ?? [];
  if (message.length > MAX_COLD_STORAGE_MESSAGES_PER_CHAT) {
    throw new PayloadError("Cold storage chat has too many messages");
  }
  return { ...record, message };
}

type SplitColdStorageLegacy = Extract<SplitColdStorageValue, { kind: "legacy" }>;

function splitLegacyColdStorage(value: SqlMessageData[]): SplitColdStorageLegacy {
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
    const parsed = z.array(z.string()).safeParse(value);
    if (!parsed.success) {
      throw new PayloadError(`${field} must be an array`);
    }
    if (parsed.data.length > maxColdStorageKeys) {
      throw new PayloadError(
        `${field} exceeds the ${maxColdStorageKeys} key limit`,
      );
    }
    return Array.from(
      new Set(
        parsed.data.map((key) =>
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
  if (Array.isArray(value)) return parseColdMessageRows(value, PayloadError);
  if (value === null) {
    throw new PayloadError(
      "Cold storage data must be an array or an object containing character or message data",
    );
  }
  return validateColdRecord(value, PayloadError);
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
    const fs = await import("node:fs/promises");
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
    normalizeId: (value: unknown, field?: string) =>
      normalizeId(value, field, PayloadError, maxIdLength),
    normalizePosition: (value: unknown, field?: string) =>
      normalizePosition(value, field, PayloadError),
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
