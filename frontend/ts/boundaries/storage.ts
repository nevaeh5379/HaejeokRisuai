import { z } from "zod";

const UNSAFE_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const PLUGIN_STORAGE_ENCODING_KEY = "__risuai_plugin_storage_encoding__";
const PLUGIN_STORAGE_ENCODING = "base64-json-v1";

type EncodedPluginStorageValue = {
  [PLUGIN_STORAGE_ENCODING_KEY]: typeof PLUGIN_STORAGE_ENCODING;
  data: string;
};

const encodedPluginStorageValueSchema = z.strictObject({
  [PLUGIN_STORAGE_ENCODING_KEY]: z.literal(PLUGIN_STORAGE_ENCODING),
  data: z.string(),
});

const androidE2EEnvSchema = z.object({
  VITE_ANDROID_E2E: z.string().optional(),
  VITE_ANDROID_E2E_REMOTE_URL: z.string().optional(),
});

const rootComponentEnvelopeSchema = z.object({
  key: z.string(),
});

function isSafeObjectKey(key: string): boolean {
  return !UNSAFE_OBJECT_KEYS.has(key);
}

/**
 * Returns the value when it is a `Uint8Array`, otherwise `null`.
 * 값이 `Uint8Array`이면 그대로 반환하고, 아니면 `null`을 반환함.
 *
 * @param value - Boundary value read from localforage or similar storage. localforage 등 저장소에서 읽은 경계 값.
 * @returns Byte array or `null`. 바이트 배열 또는 `null`.
 */
export function toUint8ArrayOrNull(value: unknown): Uint8Array | null {
  return value instanceof Uint8Array ? value : null;
}

type RisuSaveDecodedFieldValue = string | number | boolean | null | object;

/**
 * Narrows a decoded boundary value to a JSON-compatible RisuSave entry value.
 * 디코딩된 경계 값을 JSON 호환 RisuSave 항목 값으로 좁힘.
 *
 * @param value - Decoded JSON or msgpack value. 디코딩된 JSON 또는 msgpack 값.
 * @returns Entry value, or `null` when undefined/non-data. 항목 값 또는 비데이터일 때 `null`.
 */
function toRisuSaveFieldValue(value: unknown): RisuSaveDecodedFieldValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "object"
  ) {
    return value;
  }
  return null;
}

/**
 * Decodes msgpack bytes with `decoder` and validates that the payload is a non-null object.
 * `decoder`로 msgpack 바이트를 디코딩하고 페이로드가 null이 아닌 객체인지 검증함.
 *
 * @param decoder - Msgpack decode function. msgpack 디코드 함수.
 * @param data - Encoded msgpack bytes. 인코딩된 msgpack 바이트.
 * @returns Decoded object payload. 디코딩된 객체 페이로드.
 */
export function unpackRisuSaveObject(
  decoder: (data: Uint8Array) => unknown,
  data: Uint8Array,
): object {
  const decoded: unknown = decoder(data);
  if (decoded === null || typeof decoded !== "object") {
    throw new TypeError("Decoded RisuSave payload must be an object");
  }
  return decoded;
}

/**
 * Parses a JSON byte buffer or text into a non-null object for RisuSave blocks.
 * RisuSave 블록용 JSON 바이트 버퍼나 텍스트를 null이 아닌 객체로 파싱함.
 *
 * @param text - Raw JSON text. 원시 JSON 텍스트.
 * @returns Parsed object payload. 파싱된 객체 페이로드.
 */
export function parseRisuSaveJsonObject(text: string): object {
  const decoded: unknown = JSON.parse(text);
  if (decoded === null || typeof decoded !== "object") {
    throw new TypeError("RisuSave JSON payload must be an object");
  }
  return decoded;
}

/**
 * Validates and extracts a string directory list from a RisuSave `__directory` value.
 * RisuSave `__directory` 값에서 문자열 디렉터리 목록을 검증해 추출함.
 *
 * @param value - Untrusted `__directory` entry value. 신뢰할 수 없는 `__directory` 항목 값.
 * @returns Array of directory block keys. 디렉터리 블록 키 배열.
 */
function parseDirectoryList(value: unknown): string[] {
  const parsed = z.array(z.string()).safeParse(value);
  if (!parsed.success) {
    throw new TypeError("Invalid RisuSave directory");
  }
  return parsed.data;
}

/**
 * Reads an entry value from an object by own key without prototype traversal.
 * 프로토타입 탐색 없이 고유 키로 객체의 항목 값을 읽음.
 *
 * @param obj - Source object. 원본 객체.
 * @param targetKey - Key to extract. 추출할 키.
 * @returns Entry value or `undefined`. 항목 값 또는 `undefined`.
 */
function readOwnObjectEntry(obj: object, targetKey: string): unknown {
  for (const [key, value] of Object.entries(obj)) {
    if (key === targetKey) return value;
  }
  return undefined;
}

/**
 * Boundary container holding decoded RisuSave root entries without leaking `unknown`.
 * `unknown`을 외부로 노출하지 않고 디코딩된 RisuSave 루트 항목을 보관하는 경계 컨테이너.
 */
export class RisuSaveDecodedEntries {
  private readonly entries = new Map<string, RisuSaveDecodedFieldValue>();

  /**
   * Parses a JSON block text and stores it under `key`.
   * JSON 블록 텍스트를 파싱해 `key`로 저장함.
   *
   * @param key - Target entry key. 대상 항목 키.
   * @param jsonText - Raw JSON block text. 원시 JSON 블록 텍스트.
   */
  setFromJsonText(key: string, jsonText: string): void {
    const parsed: unknown = JSON.parse(jsonText);
    this.entries.set(key, toRisuSaveFieldValue(parsed));
  }

  /**
   * Stores one parsed ROOT block entry and forwards `__directory` keys.
   * 파싱된 ROOT 블록 항목 하나를 저장하고 `__directory` 키를 전달함.
   *
   * @param rootKey - Entry key name. 항목 키 이름.
   * @param rootValue - Entry value. 항목 값.
   * @param onDirectory - Callback receiving each directory key. 각 디렉터리 키를 받는 콜백.
   */
  private applyRootEntry(
    rootKey: string,
    rootValue: unknown,
    onDirectory: (dirKey: string) => void,
  ): void {
    if (rootValue === undefined) return;
    if (!this.entries.get(rootKey) && !rootKey.startsWith("__")) {
      this.entries.set(rootKey, toRisuSaveFieldValue(rootValue));
    }
    if (rootKey !== "__directory") return;
    for (const dirKey of parseDirectoryList(rootValue)) {
      onDirectory(dirKey);
    }
  }

  /**
   * Parses a RisuSave ROOT block and applies non-internal entries, forwarding
   * `__directory` entries to `onDirectory`.
   * RisuSave ROOT 블록을 파싱해 내부 키를 제외한 항목을 적용하고,
   * `__directory` 항목은 `onDirectory`로 전달함.
   *
   * @param jsonText - Raw ROOT block JSON text. 원시 ROOT 블록 JSON 텍스트.
   * @param schema - Root block Zod schema. 루트 블록 Zod 스키마.
   * @param onDirectory - Callback receiving each directory key. 각 디렉터리 키를 받는 콜백.
   */
  applyRootBlock(
    jsonText: string,
    schema: z.ZodType,
    onDirectory: (dirKey: string) => void,
  ): void {
    const raw: unknown = JSON.parse(jsonText);
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      throw new TypeError("RisuSave block must be an object", {
        cause: parsed.error,
      });
    }
    if (parsed.data === null || typeof parsed.data !== "object") {
      throw new TypeError("RisuSave block must be an object");
    }
    for (const [rootKey, rootValue] of Object.entries(parsed.data)) {
      this.applyRootEntry(rootKey, rootValue, onDirectory);
    }
  }

  /**
   * Parses a RisuSave ROOT_COMPONENT block and stores its `data` under `key`.
   * RisuSave ROOT_COMPONENT 블록을 파싱해 `data`를 `key`로 저장함.
   *
   * @param jsonText - Raw ROOT_COMPONENT JSON text. 원시 ROOT_COMPONENT JSON 텍스트.
   * @param schema - Root component Zod schema. 루트 컴포넌트 Zod 스키마.
   * @param onBeforeSet - Hook invoked with the component key before assignment. 할당 전 컴포넌트 키로 호출되는 훅.
   */
  applyRootComponentBlock(
    jsonText: string,
    schema: z.ZodType,
    onBeforeSet: (key: string) => void,
  ): void {
    const raw: unknown = JSON.parse(jsonText);
    const component = schema.parse(raw);
    const envelope = rootComponentEnvelopeSchema.parse(component);
    onBeforeSet(envelope.key);
    if (component !== null && typeof component === "object") {
      this.entries.set(
        envelope.key,
        toRisuSaveFieldValue(readOwnObjectEntry(component, "data")),
      );
    }
  }

  /**
   * Appends decoded character block objects to the `characters` entry.
   * 디코딩된 캐릭터 블록 객체를 `characters` 항목에 병합함.
   *
   * @param appended - Character block objects to append. 추가할 캐릭터 블록 객체 목록.
   */
  mergeCharacters(appended: readonly object[]): void {
    if (appended.length === 0) return;
    const existing = this.entries.get("characters");
    if (existing === undefined || existing === null) {
      this.entries.set("characters", [...appended]);
      return;
    }
    if (!Array.isArray(existing)) {
      throw new TypeError("RisuSave characters field is not a list");
    }
    this.entries.set("characters", existing.concat(appended));
  }

  /**
   * Merges decoded KV entries into the `upstreamSaveKV` entry while filtering unsafe keys.
   * 안전하지 않은 키를 제외하면서 디코딩된 KV 항목을 `upstreamSaveKV`에 병합함.
   *
   * @param kvEntries - Decoded KV map. 디코딩된 KV 맵.
   * @param schema - Schema validating existing `upstreamSaveKV` content. 기존 `upstreamSaveKV` 검증 스키마.
   */
  mergeKv(
    kvEntries: ReadonlyMap<string, string | Record<string, string>>,
    schema: z.ZodType<Record<string, string | Record<string, string>>>,
  ): void {
    if (kvEntries.size === 0) return;
    const merged = new Map<string, string | Record<string, string>>();
    const existingKv = this.entries.get("upstreamSaveKV");
    if (existingKv !== undefined && existingKv !== null) {
      const parsedKv = schema.parse(existingKv);
      for (const [key, value] of Object.entries(parsedKv)) {
        if (isSafeObjectKey(key)) merged.set(key, value);
      }
    }
    for (const [key, value] of kvEntries) {
      if (isSafeObjectKey(key)) merged.set(key, value);
    }
    this.entries.set("upstreamSaveKV", Object.fromEntries(merged));
  }

  /**
   * Restores the default preset template when decoded presets are missing or empty.
   * 디코딩된 프리셋이 없거나 비어 있을 때 기본 프리셋 템플릿을 복원함.
   *
   * @param defaultPreset - Default preset object to insert. 삽입할 기본 프리셋 객체.
   */
  ensureDefaultPreset(defaultPreset: object): void {
    const presets = this.entries.get("botPresets");
    if (Array.isArray(presets) && presets.length > 0) return;
    this.entries.set("botPresets", [defaultPreset]);
    this.entries.set("botPresetsId", 0);
  }

  /**
   * Materializes entries into a plain object while omitting prototype-polluting keys.
   * 프로토타입 오염 위험 키를 제외하고 항목을 일반 객체로 변환함.
   *
   * @returns Plain database payload object. 일반 데이터베이스 페이로드 객체.
   */
  toSafePlainObject(): object {
    const safe = new Map(this.entries);
    for (const unsafeKey of UNSAFE_OBJECT_KEYS) {
      safe.delete(unsafeKey);
    }
    return Object.fromEntries(safe);
  }
}

/**
 * Validates one preset alias field value against its concrete schema when defined.
 * 정의되어 있는 경우 프리셋 별칭 필드 값 하나를 구체적 스키마로 검증함.
 *
 * @param schema - Zod schema for the alias field. 별칭 필드의 Zod 스키마.
 * @param value - Value to validate. 검증할 값.
 * @returns Validated value, or `undefined` when absent. 검증된 값 또는 없을 때 `undefined`.
 */
export function parseDefinedWithSchema<T>(
  schema: z.ZodType<T>,
  value: unknown,
): T | undefined {
  if (value === undefined) return undefined;
  return schema.parse(value);
}

/**
 * Returns whether the Android E2E remote storage URL is configured.
 * Android E2E 원격 저장소 URL이 설정되어 있는지 반환함.
 *
 * @returns `true` when Android E2E remote URL mode is enabled. Android E2E 원격 URL 모드가 활성화된 경우 `true`.
 */
export function hasAndroidE2ERemoteUrl(): boolean {
  const parsed = androidE2EEnvSchema.safeParse(import.meta.env);
  if (!parsed.success) return false;
  return (
    parsed.data.VITE_ANDROID_E2E === "TRUE" &&
    typeof parsed.data.VITE_ANDROID_E2E_REMOTE_URL === "string" &&
    parsed.data.VITE_ANDROID_E2E_REMOTE_URL.trim().length > 0
  );
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function containsUnsupportedSqlUnicode(text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code === 0 || isLowSurrogate(code)) return true;
    if (!isHighSurrogate(code)) continue;
    const next = text.charCodeAt(index + 1);
    if (!isLowSurrogate(next)) return true;
    index++;
  }
  return false;
}

function requiresPluginStorageEncoding(
  value: unknown,
  visited = new WeakSet<object>(),
): boolean {
  if (typeof value === "string") return containsUnsupportedSqlUnicode(value);
  if (value === null || typeof value !== "object") return false;
  if (visited.has(value)) return false;
  visited.add(value);

  for (const [key, child] of Object.entries(value)) {
    if (
      containsUnsupportedSqlUnicode(key) ||
      requiresPluginStorageEncoding(child, visited)
    ) {
      return true;
    }
  }
  return false;
}

function parseEncodedPluginStorageValue(
  value: unknown,
): EncodedPluginStorageValue | null {
  const parsed = encodedPluginStorageValueSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function stringifyPluginStorageValue(value: unknown): string | undefined {
  const serialized: unknown = JSON.stringify(value);
  return typeof serialized === "string" ? serialized : undefined;
}

/**
 * Wraps plugin storage values containing NUL or unpaired UTF-16 surrogates in
 * a base64 JSON envelope so SQL JSONB backends can persist them safely.
 * SQL JSONB 백엔드가 안전하게 저장할 수 있도록 NUL 또는 짝 없는 UTF-16 서로게이트를
 * 포함한 플러그인 저장소 값만 base64 JSON 엔벨로프로 감쌈.
 *
 * @param value - Plugin storage value to encode. 인코딩할 플러그인 저장소 값.
 * @returns Original or encoded envelope value. 원본 또는 인코딩된 엔벨로프 값.
 */
export function encodePluginStorageValue(value: unknown): unknown {
  if (!requiresPluginStorageEncoding(value)) return value;
  const serialized = stringifyPluginStorageValue(value);
  if (serialized === undefined) return value;
  return {
    [PLUGIN_STORAGE_ENCODING_KEY]: PLUGIN_STORAGE_ENCODING,
    data: Buffer.from(serialized, "utf8").toString("base64"),
  } satisfies EncodedPluginStorageValue;
}

/**
 * Unwraps a base64 JSON plugin storage envelope back into its original value.
 * base64 JSON 플러그인 저장소 엔벨로프를 원래 값으로 복원함.
 *
 * @param value - Stored plugin value or envelope. 저장된 플러그인 값 또는 엔벨로프.
 * @returns Decoded value, or original value on mismatch/error. 복원된 값, 불일치/오류 시 원본 값.
 */
export function decodePluginStorageValue(value: unknown): unknown {
  const encoded = parseEncodedPluginStorageValue(value);
  if (!encoded) return value;
  try {
    return JSON.parse(Buffer.from(encoded.data, "base64").toString("utf8"));
  } catch {
    // A user-owned legacy object can coincidentally resemble the envelope.
    return value;
  }
}

/**
 * Decodes every entry in a plugin storage record object.
 * 플러그인 저장소 레코드 객체의 모든 항목을 디코딩함.
 *
 * @param record - Record object containing stored plugin values. 저장된 플러그인 값을 담은 레코드 객체.
 * @returns Record object with decoded values. 디코딩된 값을 담은 레코드 객체.
 */
export function decodePluginStorageRecord(record: object): object {
  return Object.fromEntries(
    Object.entries(record).map(
      ([key, value]) => [key, decodePluginStorageValue(value)] as const,
    ),
  );
}
